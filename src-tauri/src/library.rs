//! Palette library: named palettes grouped into projects. Pure data logic; persistence is done by the caller.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const NAME_MAX: usize = 80;
const PALETTE_LIMIT: usize = 2000;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub created_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Swatch {
    pub hex: String,
    pub share: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Palette {
    pub id: String,
    pub name: String,
    pub project_id: Option<String>,
    pub colors: Vec<Swatch>,
    pub source: String,
    pub size: Option<Vec<i64>>,
    pub created_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Library {
    pub projects: Vec<Project>,
    pub palettes: Vec<Palette>,
}

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn base36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut s = Vec::new();
    loop {
        s.push(D[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    s.reverse();
    String::from_utf8(s).unwrap()
}

/// Time-ordered id with a per-process counter mixed into the random-ish suffix.
pub fn new_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos() as u64).unwrap_or(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let mix = (nanos ^ seq.wrapping_mul(0x9E37_79B9_7F4A_7C15)).wrapping_mul(0xBF58_476D_1CE4_E5B9) >> 20;
    format!("{}{}", base36(now_ms() as u64), &format!("{:0>6}", base36(mix))[..6])
}

fn clean_name(v: Option<&Value>, fallback: &str) -> String {
    let raw = match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    };
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = collapsed.chars().take(NAME_MAX).collect();
    if cut.is_empty() { fallback.to_string() } else { cut }
}

fn clean_colors_tracked(v: Option<&Value>) -> (Vec<Swatch>, bool) {
    let Some(Value::Array(a)) = v else { return (vec![], v.is_some()) };
    let mut dropped = a.len() > 32;
    let out = a
        .iter()
        .take(32)
        .filter_map(|c| {
            let Some(hex_raw) = c.get("hex").and_then(|x| x.as_str()) else {
                dropped = true;
                return None;
            };
            let hex = hex_raw.to_uppercase();
            let ok = hex.len() == 7 && hex.starts_with('#') && hex[1..].chars().all(|ch| ch.is_ascii_hexdigit());
            if !ok {
                dropped = true;
                return None;
            }
            let share = c.get("share").and_then(|s| s.as_f64()).unwrap_or(0.0).round().clamp(0.0, 100.0) as i64;
            Some(Swatch { hex, share })
        })
        .collect();
    (out, dropped)
}

fn clean_colors(v: Option<&Value>) -> Vec<Swatch> {
    clean_colors_tracked(v).0
}

fn clean_size(v: Option<&Value>) -> Option<Vec<i64>> {
    match v {
        Some(Value::Array(a)) if a.len() >= 2 => {
            let w = a[0].as_f64()?.round() as i64;
            let h = a[1].as_f64()?.round() as i64;
            if w > 0 && h > 0 { Some(vec![w, h]) } else { None }
        }
        _ => None,
    }
}

fn str_val(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn str_id(v: &Value) -> Option<String> {
    str_val(v.get("id")?)
}

impl Library {
    /// Tolerant load: drops entries without ids or colours, deduplicates ids, unlinks palettes from missing projects.
    pub fn normalize(data: &Value) -> Library {
        Self::normalize_with_loss(data).0
    }

    /// Same as `normalize`, plus a flag reporting whether any malformed or duplicate entries were dropped.
    pub fn normalize_with_loss(data: &Value) -> (Library, bool) {
        let mut lib = Library::default();
        let mut dropped = false;
        let mut seen_projects = std::collections::HashSet::new();
        if let Some(Value::Array(ps)) = data.get("projects") {
            for p in ps {
                if let Some(id) = str_id(p) {
                    if !seen_projects.insert(id.clone()) {
                        dropped = true;
                        continue;
                    }
                    let created_at = p.get("createdAt").and_then(|v| v.as_i64()).unwrap_or_else(now_ms);
                    lib.projects.push(Project { id, name: clean_name(p.get("name"), "Project"), created_at });
                } else {
                    dropped = true;
                }
            }
        } else if data.get("projects").is_some_and(|v| !v.is_null()) {
            dropped = true;
        }
        let mut seen_palettes = std::collections::HashSet::new();
        if let Some(Value::Array(ps)) = data.get("palettes") {
            for p in ps {
                let Some(id) = str_id(p) else {
                    dropped = true;
                    continue;
                };
                let (colors, colors_dropped) = clean_colors_tracked(p.get("colors"));
                if colors_dropped {
                    dropped = true;
                }
                if colors.is_empty() || !seen_palettes.insert(id.clone()) {
                    dropped = true;
                    continue;
                }
                let pid = p.get("projectId").and_then(str_val);
                let project_id = pid.filter(|x| lib.project_exists(x));
                lib.palettes.push(Palette {
                    id,
                    name: clean_name(p.get("name"), "Palette"),
                    project_id,
                    colors,
                    source: p.get("source").and_then(|v| v.as_str()).unwrap_or("drag").to_string(),
                    size: clean_size(p.get("size")),
                    created_at: p.get("createdAt").and_then(|v| v.as_i64()).unwrap_or_else(now_ms),
                });
            }
        } else if data.get("palettes").is_some_and(|v| !v.is_null()) {
            dropped = true;
        }
        (lib, dropped)
    }

    fn project_exists(&self, id: &str) -> bool {
        self.projects.iter().any(|p| p.id == id)
    }

    fn project_arg(&self, a: &Value) -> Option<String> {
        a.get("projectId").and_then(|v| v.as_str()).filter(|id| self.project_exists(id)).map(String::from)
    }

    pub fn run(&mut self, op: &str, a: &Value) -> Result<Value, String> {
        let id = a.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        match op {
            "addPalette" => {
                if self.palettes.len() >= PALETTE_LIMIT {
                    return Err("library.full".into());
                }
                let colors = clean_colors(a.get("colors"));
                if colors.is_empty() {
                    return Err("palette has no colors".into());
                }
                let p = Palette {
                    id: new_id(),
                    name: clean_name(a.get("name"), "Palette"),
                    project_id: self.project_arg(a),
                    colors,
                    source: a.get("source").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or("drag").to_string(),
                    size: clean_size(a.get("size")),
                    created_at: now_ms(),
                };
                self.palettes.insert(0, p.clone());
                Ok(json!(p))
            }
            "updatePalette" => {
                let has_project = a.get("projectId").is_some();
                let project = self.project_arg(a);
                let p = self.palettes.iter_mut().find(|x| x.id == id).ok_or("palette not found")?;
                if a.get("name").is_some() {
                    p.name = clean_name(a.get("name"), &p.name.clone());
                }
                if has_project {
                    p.project_id = project;
                }
                Ok(json!(p))
            }
            "deletePalette" => {
                let before = self.palettes.len();
                self.palettes.retain(|x| x.id != id);
                Ok(json!(self.palettes.len() != before))
            }
            "addProject" => {
                let p = Project { id: new_id(), name: clean_name(a.get("name"), "Project"), created_at: now_ms() };
                self.projects.push(p.clone());
                Ok(json!(p))
            }
            "renameProject" => {
                let p = self.projects.iter_mut().find(|x| x.id == id).ok_or("project not found")?;
                p.name = clean_name(a.get("name"), &p.name.clone());
                Ok(json!(p))
            }
            // Removes the project; its palettes move to "unsorted" rather than being deleted.
            "deleteProject" => {
                let before = self.projects.len();
                self.projects.retain(|x| x.id != id);
                if self.projects.len() == before {
                    return Ok(json!(false));
                }
                for p in self.palettes.iter_mut().filter(|p| p.project_id.as_deref() == Some(id.as_str())) {
                    p.project_id = None;
                }
                Ok(json!(true))
            }
            _ => Err(format!("unknown library op: {op}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn palettes_projects_moves_and_deletes() {
        let mut lib = Library::normalize(&json!({}));
        let pj = lib.run("addProject", &json!({ "name": "  Brand   site " })).unwrap();
        assert_eq!(pj["name"], "Brand site");
        let pj_id = pj["id"].as_str().unwrap().to_string();
        let p = lib
            .run("addPalette", &json!({ "name": "Hero", "projectId": pj_id, "colors": [{ "hex": "#1b2a4a", "share": 60.4 }, { "hex": "bad", "share": 1 }], "source": "drag", "size": [10, 20] }))
            .unwrap();
        assert_eq!(p["colors"], json!([{ "hex": "#1B2A4A", "share": 60 }]));
        assert_eq!(p["projectId"], json!(pj_id));
        let q = lib.run("addPalette", &json!({ "name": "", "projectId": "missing", "colors": [{ "hex": "#FFFFFF", "share": 100 }] })).unwrap();
        assert_eq!(q["projectId"], Value::Null);
        assert_eq!(q["name"], "Palette");
        assert_eq!(lib.palettes[0].id, q["id"].as_str().unwrap(), "newest first");
        assert_ne!(p["id"], q["id"]);
        let qid = q["id"].as_str().unwrap().to_string();
        lib.run("updatePalette", &json!({ "id": qid, "projectId": pj_id, "name": "Footer" })).unwrap();
        assert_eq!(lib.palettes[0].name, "Footer");
        assert_eq!(lib.run("deleteProject", &json!({ "id": pj_id })).unwrap(), json!(true));
        assert_eq!(lib.palettes.len(), 2, "palettes survive project deletion");
        assert!(lib.palettes.iter().all(|x| x.project_id.is_none()));
        assert_eq!(lib.run("deletePalette", &json!({ "id": p["id"] })).unwrap(), json!(true));
        assert_eq!(lib.palettes.len(), 1);
        assert!(lib.run("addPalette", &json!({ "colors": [] })).is_err());
        assert!(lib.run("constructor", &json!({})).is_err());
        assert!(lib.run("updatePalette", &json!({ "id": "x" })).is_err());
    }

    #[test]
    fn normalizes_corrupt_stored_data() {
        let lib = Library::normalize(&json!({
            "projects": [{ "id": "a", "name": "A" }, null, { "name": "no id" }],
            "palettes": [
                { "id": "1", "name": "ok", "projectId": "a", "colors": [{ "hex": "#000000", "share": 50 }] },
                { "id": "2", "name": "orphan", "projectId": "zzz", "colors": [{ "hex": "#ffffff", "share": 50 }] },
                { "id": "3", "name": "empty", "colors": [] },
                "junk"
            ]
        }));
        assert_eq!(lib.projects.len(), 1);
        let got: Vec<_> = lib.palettes.iter().map(|p| (p.id.as_str(), p.project_id.as_deref())).collect();
        assert_eq!(got, vec![("1", Some("a")), ("2", None)]);
        assert_eq!(Library::normalize(&Value::Null), Library::default());
        // round-trips through JSON with the field names the renderer expects
        let v = json!(lib);
        assert!(v["palettes"][0].get("projectId").is_some());
        assert!(v["palettes"][0].get("createdAt").is_some());
    }

    #[test]
    fn ids_are_unique() {
        let ids: std::collections::HashSet<_> = (0..500).map(|_| new_id()).collect();
        assert_eq!(ids.len(), 500);
    }

    #[test]
    fn saving_at_capacity_never_evicts_named_palettes() {
        let entries: Vec<_> = (0..=PALETTE_LIMIT).map(|i|
            json!({ "id": i.to_string(), "name": format!("Palette {i}"), "colors": [{ "hex": "#112233" }] })
        ).collect();
        let mut lib = Library::normalize(&json!({ "palettes": entries }));
        let new_palette = json!({ "colors": [{ "hex": "#AABBCC" }] });
        assert_eq!(lib.run("addPalette", &new_palette).unwrap_err(), "library.full");
        assert_eq!(lib.palettes.len(), PALETTE_LIMIT + 1);
        assert_eq!(lib.palettes.last().unwrap().name, format!("Palette {PALETTE_LIMIT}"));
        for id in ["0", "1"] { lib.run("deletePalette", &json!({ "id": id })).unwrap(); }
        assert!(lib.run("addPalette", &new_palette).is_ok());
        assert_eq!(lib.palettes.len(), PALETTE_LIMIT);
    }

    #[test]
    fn normalize_dedupes_ids_and_cleans_malformed_sizes() {
        let lib = Library::normalize(&json!({
            "projects": [
                { "id": 42, "name": "First" },
                { "id": "42", "name": "Duplicate" }
            ],
            "palettes": [
                { "id": "p1", "name": "A", "projectId": 42, "colors": [{ "hex": "#112233", "share": 100 }], "size": [100] },
                { "id": "p1", "name": "Dup", "colors": [{ "hex": "#445566", "share": 100 }] },
                { "id": "p2", "name": "B", "colors": [{ "hex": "#abcdef", "share": 50 }], "size": [0, 20] },
                { "id": "p3", "name": "C", "colors": [{ "hex": "#abcdef", "share": 50 }], "size": [320, 240] }
            ]
        }));
        assert_eq!(lib.projects.len(), 1);
        assert_eq!(lib.projects[0].name, "First");
        assert_eq!(lib.palettes.len(), 3);
        assert_eq!(lib.palettes[0].project_id.as_deref(), Some("42"));
        assert_eq!(lib.palettes[0].size, None);
        assert_eq!(lib.palettes[1].size, None);
        assert_eq!(lib.palettes[2].size, Some(vec![320, 240]));
    }
}
