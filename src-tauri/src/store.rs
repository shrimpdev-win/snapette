//! Settings / history / state / library persistence as JSON files in the data folder (atomic writes).

use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

pub const HISTORY_LIMIT: usize = 50;

pub fn default_hotkeys() -> Value {
    json!({
        "drag": "CommandOrControl+Shift+C",
        "box": "CommandOrControl+Shift+B",
        "reextract": "CommandOrControl+Shift+R",
    })
}

pub fn defaults() -> Value {
    json!({
        "language": "system",
        "launchAtStartup": false,
        "hotkeys": default_hotkeys(),
        "colorCount": 6,
        "algorithm": "kmeans",
        "mergeDelta": 10,
        "autoCopy": true,
        "copyFormat": "hex",
        "barPosition": "auto",
        "boxRefresh": "realtime",
        "lastMode": "drag",
    })
}

const ENUMS: &[(&str, &[&str])] = &[
    ("language", &["system", "ko", "en", "zh", "ja"]),
    ("algorithm", &["kmeans", "median", "dominant"]),
    ("copyFormat", &["hex", "rgb", "hsl", "css", "tailwind"]),
    ("barPosition", &["auto", "above"]),
    ("boxRefresh", &["realtime", "1s", "manual"]),
    ("lastMode", &["drag", "box", "screen"]),
];

/// Same rules as the old JS store: known keys only, enums validated, numbers clamped.
pub fn sanitize(input: &Value) -> Value {
    let d = defaults();
    let dm = d.as_object().unwrap();
    let inp = input.as_object().cloned().unwrap_or_default();
    let mut s = Map::new();
    for (k, v) in dm {
        s.insert(k.clone(), inp.get(k).cloned().unwrap_or_else(|| v.clone()));
    }
    // hotkeys
    let dh = default_hotkeys();
    let ih = inp.get("hotkeys").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    let mut hk = Map::new();
    for (k, v) in dh.as_object().unwrap() {
        let val = match ih.get(k) {
            Some(Value::String(x)) => Value::String(x.clone()),
            Some(_) => Value::String(String::new()),
            None => v.clone(),
        };
        hk.insert(k.clone(), val);
    }
    s.insert("hotkeys".into(), Value::Object(hk));
    for (k, allowed) in ENUMS {
        let ok = s.get(*k).and_then(|v| v.as_str()).map(|v| allowed.contains(&v)).unwrap_or(false);
        if !ok {
            s.insert((*k).into(), dm[*k].clone());
        }
    }
    let n = s.get("colorCount").and_then(|v| v.as_f64()).map(|v| v.round() as i64).filter(|v| *v != 0).unwrap_or(6);
    s.insert("colorCount".into(), json!(n.clamp(3, 12)));
    // Only known keys are copied into `s`, so read the old boolean from the input.
    let legacy = inp.get("mergeSimilar").map(truthy);
    let delta = match inp.get("mergeDelta").and_then(|v| v.as_f64()) {
        Some(v) => v.round() as i64,
        None => match legacy {
            Some(false) => 0,
            _ => 10,
        },
    };
    s.insert("mergeDelta".into(), json!(delta.clamp(0, 40)));
    for k in ["launchAtStartup", "autoCopy"] {
        let b = truthy(s.get(k).unwrap_or(&Value::Null));
        s.insert(k.into(), Value::Bool(b));
    }
    Value::Object(s)
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Bool(b) => *b,
        Value::Null => false,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn is_retryable_io(e: &io::Error) -> bool {
    matches!(e.kind(), io::ErrorKind::PermissionDenied) || matches!(e.raw_os_error(), Some(5) | Some(32))
}

fn is_valid_library_shape(v: &Value) -> bool {
    let Some(o) = v.as_object() else { return false };
    let palettes_ok = o.get("palettes").is_some_and(Value::is_array);
    let projects_ok = o.get("projects").is_none_or(Value::is_array);
    palettes_ok && projects_ok
}

#[derive(Debug)]
pub enum ReadOutcome {
    Missing,
    Ok(Value),
    Locked(String),
    Corrupt(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LibraryStatus {
    Ok,
    Recovered,
    Damaged,
}

#[derive(Debug)]
pub enum LibraryLoad {
    Ready { library: crate::library::Library, status: LibraryStatus },
    Unavailable(String),
}

pub struct Store {
    dir: PathBuf,
    blocked: Mutex<HashSet<String>>,
    last_library_good: Mutex<Option<Value>>,
    library_needs_orig_backup: AtomicBool,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Store {
            dir,
            blocked: Mutex::new(HashSet::new()),
            last_library_good: Mutex::new(None),
            library_needs_orig_backup: AtomicBool::new(false),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn is_blocked(&self, name: &str) -> bool {
        self.blocked.lock().unwrap_or_else(|e| e.into_inner()).contains(name)
    }

    fn block_writes(&self, name: &str) {
        self.blocked.lock().unwrap_or_else(|e| e.into_inner()).insert(name.to_string());
    }

    fn unblock_writes(&self, name: &str) {
        self.blocked.lock().unwrap_or_else(|e| e.into_inner()).remove(name);
    }

    pub fn read(&self, name: &str) -> Option<Value> {
        match self.read_outcome(name) {
            ReadOutcome::Ok(v) => Some(v),
            _ => None,
        }
    }

    pub fn read_outcome(&self, name: &str) -> ReadOutcome {
        let path = self.dir.join(name);
        let mut last_err = None;
        for attempt in 0..4 {
            match fs::read(&path) {
                Ok(bytes) => {
                    let text = match String::from_utf8(bytes) {
                        Ok(s) => s,
                        Err(e) => return ReadOutcome::Corrupt(format!("utf8 {name}: {e}")),
                    };
                    return match serde_json::from_str::<Value>(&text) {
                        Ok(v) => ReadOutcome::Ok(v),
                        Err(e) => ReadOutcome::Corrupt(format!("parse {name}: {e}")),
                    };
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => return ReadOutcome::Missing,
                Err(e) => {
                    let retryable = is_retryable_io(&e);
                    last_err = Some(e);
                    if !retryable || attempt == 3 {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20 * (attempt + 1)));
                }
            }
        }
        ReadOutcome::Locked(format!("read {name}: {}", last_err.unwrap()))
    }

    fn read_library_outcome(&self, name: &str) -> ReadOutcome {
        match self.read_outcome(name) {
            ReadOutcome::Ok(v) if is_valid_library_shape(&v) => ReadOutcome::Ok(v),
            ReadOutcome::Ok(_) => ReadOutcome::Corrupt(format!("invalid structure in {name}")),
            other => other,
        }
    }

    fn quarantine_corrupt(&self, name: &str) -> Result<PathBuf, String> {
        static CORRUPT_SEQ: AtomicU64 = AtomicU64::new(0);
        let src = self.dir.join(name);
        let seq = CORRUPT_SEQ.fetch_add(1, Ordering::Relaxed);
        let dest = self.dir.join(format!("{name}.corrupt-{}-{seq}", crate::library::now_ms()));
        let mut last_err = None;
        for attempt in 0..4 {
            match fs::rename(&src, &dest) {
                Ok(()) => return Ok(dest),
                Err(e) => {
                    let retryable = is_retryable_io(&e);
                    last_err = Some(e);
                    if !retryable || attempt == 3 {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20 * (attempt + 1)));
                }
            }
        }
        Err(format!("quarantine {name}: {}", last_err.unwrap()))
    }

    fn preserve_orig_copy(&self, name: &str) -> Result<PathBuf, String> {
        static ORIG_SEQ: AtomicU64 = AtomicU64::new(0);
        let src = self.dir.join(name);
        if !src.exists() {
            return Ok(src);
        }
        let seq = ORIG_SEQ.fetch_add(1, Ordering::Relaxed);
        let dest = self.dir.join(format!("{name}.orig-{}-{seq}", crate::library::now_ms()));
        let mut last_err = None;
        for attempt in 0..4 {
            match fs::copy(&src, &dest) {
                Ok(_) => return Ok(dest),
                Err(e) => {
                    let retryable = is_retryable_io(&e);
                    last_err = Some(e);
                    if !retryable || attempt == 3 {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20 * (attempt + 1)));
                }
            }
        }
        Err(format!("preserve original {name}: {}", last_err.unwrap()))
    }

    fn write_atomic_raw(&self, name: &str, data: &Value, sync: bool) -> Result<(), String> {
        static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
        let serialized = serde_json::to_string_pretty(data).map_err(|e| format!("serialize {name}: {e}"))?;
        fs::create_dir_all(&self.dir).map_err(|e| format!("create data dir for {name}: {e}"))?;
        let target = self.dir.join(name);
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = self.dir.join(format!("{name}.{}.{seq}.tmp", std::process::id()));
        let write_res = (|| -> io::Result<()> {
            let mut file = File::create(&tmp)?;
            file.write_all(serialized.as_bytes())?;
            if sync {
                file.sync_all()?;
            }
            Ok(())
        })();
        if let Err(e) = write_res {
            let _ = fs::remove_file(&tmp);
            return Err(format!("write {name}: {e}"));
        }
        let mut last_err = None;
        for attempt in 0..4 {
            match fs::rename(&tmp, &target) {
                Ok(()) => return Ok(()),
                Err(e) => {
                    let retryable = is_retryable_io(&e);
                    last_err = Some(e);
                    if !retryable || attempt == 3 {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20 * (attempt + 1)));
                }
            }
        }
        let _ = fs::remove_file(&tmp);
        Err(format!("rename {name}: {}", last_err.unwrap()))
    }

    /// Atomic JSON write returning any serialization, write-protection, or filesystem failure.
    pub fn try_write(&self, name: &str, data: &Value) -> Result<(), String> {
        if self.is_blocked(name) {
            return if name == "library.json" {
                Err("library.unavailable".into())
            } else {
                Err(format!("{name} is write-protected to preserve existing data"))
            };
        }
        let sync = name != "state.json";
        if name == "library.json" {
            if self.library_needs_orig_backup.load(Ordering::Acquire) {
                self.preserve_orig_copy("library.json")?;
                self.library_needs_orig_backup.store(false, Ordering::Release);
            }
            let prev_good = self.last_library_good.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if let Some(prev) = prev_good {
                if let Err(e) = self.write_atomic_raw("library.json.bak", &prev, true) {
                    eprintln!("[store] failed to update library.json.bak: {e}");
                }
            }
            self.write_atomic_raw(name, data, sync)?;
            *self.last_library_good.lock().unwrap_or_else(|e| e.into_inner()) = Some(data.clone());
            return Ok(());
        }
        self.write_atomic_raw(name, data, sync)
    }

    /// Load library.json safely: distinguishes Missing / Ok / Locked / Corrupt, recovers from .bak
    /// (checking .bak before quarantining so a locked .bak blocks writes instead of starting empty),
    /// and never overwrites a locked or un-quarantined file.
    pub fn load_library(&self) -> LibraryLoad {
        match self.read_library_outcome("library.json") {
            ReadOutcome::Ok(v) => {
                let (lib, dropped) = crate::library::Library::normalize_with_loss(&v);
                self.unblock_writes("library.json");
                self.library_needs_orig_backup.store(dropped, Ordering::Release);
                *self.last_library_good.lock().unwrap_or_else(|e| e.into_inner()) = Some(json!(&lib));
                LibraryLoad::Ready { library: lib, status: LibraryStatus::Ok }
            }
            ReadOutcome::Locked(err) => {
                self.block_writes("library.json");
                LibraryLoad::Unavailable(err)
            }
            orig @ (ReadOutcome::Missing | ReadOutcome::Corrupt(_)) => {
                let orig_corrupt = matches!(orig, ReadOutcome::Corrupt(_));
                match self.read_library_outcome("library.json.bak") {
                    ReadOutcome::Locked(bak_err) => {
                        self.block_writes("library.json");
                        LibraryLoad::Unavailable(bak_err)
                    }
                    ReadOutcome::Ok(bv) => {
                        if orig_corrupt {
                            if let Err(e) = self.quarantine_corrupt("library.json") {
                                self.block_writes("library.json");
                                return LibraryLoad::Unavailable(e);
                            }
                        }
                        let (lib, _) = crate::library::Library::normalize_with_loss(&bv);
                        let snap = json!(&lib);
                        if let Err(e) = self.write_atomic_raw("library.json", &snap, true) {
                            self.block_writes("library.json");
                            return LibraryLoad::Unavailable(e);
                        }
                        self.unblock_writes("library.json");
                        self.library_needs_orig_backup.store(false, Ordering::Release);
                        *self.last_library_good.lock().unwrap_or_else(|e| e.into_inner()) = Some(snap);
                        LibraryLoad::Ready { library: lib, status: LibraryStatus::Recovered }
                    }
                    ReadOutcome::Missing => {
                        if orig_corrupt {
                            if let Err(e) = self.quarantine_corrupt("library.json") {
                                self.block_writes("library.json");
                                return LibraryLoad::Unavailable(e);
                            }
                            self.unblock_writes("library.json");
                            self.library_needs_orig_backup.store(false, Ordering::Release);
                            *self.last_library_good.lock().unwrap_or_else(|e| e.into_inner()) = None;
                            LibraryLoad::Ready { library: crate::library::Library::default(), status: LibraryStatus::Damaged }
                        } else {
                            self.unblock_writes("library.json");
                            self.library_needs_orig_backup.store(false, Ordering::Release);
                            *self.last_library_good.lock().unwrap_or_else(|e| e.into_inner()) = None;
                            LibraryLoad::Ready { library: crate::library::Library::default(), status: LibraryStatus::Ok }
                        }
                    }
                    ReadOutcome::Corrupt(_) => {
                        if orig_corrupt {
                            if let Err(e) = self.quarantine_corrupt("library.json") {
                                self.block_writes("library.json");
                                return LibraryLoad::Unavailable(e);
                            }
                        }
                        if let Err(e) = self.quarantine_corrupt("library.json.bak") {
                            if !orig_corrupt {
                                self.block_writes("library.json");
                                return LibraryLoad::Unavailable(e);
                            }
                            eprintln!("[store] failed to quarantine library.json.bak: {e}");
                        }
                        self.unblock_writes("library.json");
                        self.library_needs_orig_backup.store(false, Ordering::Release);
                        *self.last_library_good.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        LibraryLoad::Ready { library: crate::library::Library::default(), status: LibraryStatus::Damaged }
                    }
                }
            }
        }
    }

    /// Load settings along with a trust flag (`false` when locked or corrupt so startup does not wipe OS autostart).
    pub fn load_settings_checked(&self) -> (Value, bool) {
        match self.read_outcome("settings.json") {
            ReadOutcome::Missing => (sanitize(&json!({})), true),
            ReadOutcome::Ok(v) if v.is_object() => (sanitize(&v), true),
            ReadOutcome::Ok(_) | ReadOutcome::Corrupt(_) => {
                if let Err(e) = self.quarantine_corrupt("settings.json") {
                    eprintln!("[store] failed to quarantine settings.json: {e}");
                    self.block_writes("settings.json");
                }
                (sanitize(&json!({})), false)
            }
            ReadOutcome::Locked(e) => {
                eprintln!("[store] settings.json unreadable, blocking writes: {e}");
                self.block_writes("settings.json");
                (sanitize(&json!({})), false)
            }
        }
    }

    pub fn load_settings(&self) -> Value {
        self.load_settings_checked().0
    }

    pub fn load_history(&self) -> Vec<Value> {
        match self.read_outcome("history.json") {
            ReadOutcome::Missing => vec![],
            ReadOutcome::Ok(Value::Array(a)) => a
                .into_iter()
                .filter(|item| {
                    item.as_object().is_some_and(|o| {
                        o.get("colors")
                            .and_then(|v| v.as_array())
                            .is_some_and(|cs| {
                                !cs.is_empty()
                                    && cs.iter().all(|c| {
                                        c.get("hex").and_then(|h| h.as_str()).is_some_and(|h| {
                                            h.len() == 7 && h.starts_with('#') && h[1..].chars().all(|ch| ch.is_ascii_hexdigit())
                                        })
                                    })
                            })
                    })
                })
                .take(HISTORY_LIMIT)
                .collect(),
            ReadOutcome::Ok(_) | ReadOutcome::Corrupt(_) => {
                if let Err(e) = self.quarantine_corrupt("history.json") {
                    eprintln!("[store] failed to quarantine history.json: {e}");
                    self.block_writes("history.json");
                }
                vec![]
            }
            ReadOutcome::Locked(e) => {
                eprintln!("[store] history.json unreadable, blocking writes: {e}");
                self.block_writes("history.json");
                vec![]
            }
        }
    }

    pub fn save_history(&self, h: &[Value]) -> Result<(), String> {
        self.try_write("history.json", &Value::Array(h.iter().take(HISTORY_LIMIT).cloned().collect()))
    }

    pub fn load_state(&self) -> Value {
        match self.read("state.json") {
            Some(v @ Value::Object(_)) => v,
            _ => json!({}),
        }
    }

    /// Merge `patch` into state.json.
    pub fn patch_state(&self, patch: Value) -> Result<(), String> {
        let mut s = self.load_state();
        if let (Some(o), Value::Object(p)) = (s.as_object_mut(), patch) {
            for (k, v) in p {
                o.insert(k, v);
            }
        }
        self.try_write("state.json", &s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("snapette-store-test-{tag}-{}", crate::library::new_id()))
    }

    fn valid_lib_json(name: &str) -> String {
        serde_json::to_string_pretty(&json!({
            "projects": [],
            "palettes": [{
                "id": format!("p-{name}"),
                "name": name,
                "projectId": null,
                "colors": [{ "hex": "#112233", "share": 100 }],
                "source": "drag",
                "size": [100, 100],
                "createdAt": 1
            }]
        }))
        .unwrap()
    }

    #[cfg(windows)]
    fn lock_exclusively(path: &Path) -> File {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new().read(true).write(true).share_mode(0).open(path).unwrap()
    }

    #[test]
    fn sanitize_fills_defaults_and_rejects_junk() {
        let s = sanitize(&json!({
            "colorCount": 40, "algorithm": "nope", "autoCopy": 0, "bogus": 1,
            "hotkeys": { "drag": "Alt+X", "box": 5, "extra": "F1" }
        }));
        assert_eq!(s["colorCount"], 12);
        assert_eq!(s["algorithm"], "kmeans");
        assert_eq!(s["mergeDelta"], 10);
        assert!(s.get("mergeSimilar").is_none());
        assert_eq!(sanitize(&json!({ "mergeSimilar": false }))["mergeDelta"], 0);
        assert_eq!(sanitize(&json!({ "mergeSimilar": true }))["mergeDelta"], 10);
        assert_eq!(sanitize(&json!({ "mergeDelta": 99 }))["mergeDelta"], 40);
        assert_eq!(s["autoCopy"], false);
        assert!(s.get("bogus").is_none());
        assert_eq!(s["hotkeys"]["drag"], "Alt+X");
        assert_eq!(s["hotkeys"]["box"], "");
        assert_eq!(s["hotkeys"]["reextract"], "CommandOrControl+Shift+R");
        assert!(s["hotkeys"].get("extra").is_none());
        assert_eq!(sanitize(&Value::Null), sanitize(&json!({})));
        assert_eq!(sanitize(&json!({"colorCount": 1}))["colorCount"], 3);
    }

    #[test]
    fn try_write_round_trips_and_propagates_errors_without_leaving_tmp() {
        let dir = temp_path("rw");
        let store = Store::new(dir.clone());
        store.try_write("settings.json", &json!({ "colorCount": 8 })).unwrap();
        assert_eq!(store.load_settings()["colorCount"], 8);
        // No stray .tmp files left behind.
        let tmps: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(tmps.is_empty());

        // Make target path unwritable by placing a directory at the target file name.
        fs::create_dir_all(dir.join("blocked.json")).unwrap();
        let err = store.try_write("blocked.json", &json!({ "a": 1 }));
        assert!(err.is_err());
        let tmps_after: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(tmps_after.is_empty(), "temp file must be cleaned up on rename failure");

        // Unwritable store root (file blocking directory creation) propagates errors for save_history & patch_state.
        let file_as_dir = temp_path("file");
        fs::write(&file_as_dir, b"not a directory").unwrap();
        let bad = Store::new(file_as_dir.clone());
        assert!(bad.save_history(&[]).is_err());
        assert!(bad.patch_state(json!({ "welcomed": true })).is_err());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_file(&file_as_dir);
    }

    #[test]
    fn load_history_drops_corrupt_entries() {
        let dir = temp_path("hist");
        let store = Store::new(dir.clone());
        store
            .try_write(
                "history.json",
                &json!([
                    { "id": "ok", "colors": [{ "hex": "#112233", "share": 100 }] },
                    null,
                    "junk",
                    { "id": "empty", "colors": [] },
                    { "id": "badhex", "colors": [{ "hex": "nope", "share": 10 }] }
                ]),
            )
            .unwrap();
        let loaded = store.load_history();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0]["id"], "ok");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn library_load_4x4_matrix_covers_missing_ok_locked_and_corrupt() {
        #[derive(Clone, Copy, Debug)]
        enum State {
            Missing,
            Ok,
            Locked,
            Corrupt,
        }
        let states = [State::Missing, State::Ok, State::Locked, State::Corrupt];

        for orig in states {
            for bak in states {
                let dir = temp_path(&format!("mat-{orig:?}-{bak:?}"));
                fs::create_dir_all(&dir).unwrap();
                let mut _locks: Vec<File> = Vec::new();

                let setup_file = |file_name: &str, state: State, tag: &str, locks: &mut Vec<File>| {
                    let p = dir.join(file_name);
                    match state {
                        State::Missing => {}
                        State::Ok => fs::write(&p, valid_lib_json(tag)).unwrap(),
                        State::Corrupt => fs::write(&p, "{broken").unwrap(),
                        State::Locked => {
                            fs::write(&p, valid_lib_json(tag)).unwrap();
                            #[cfg(windows)]
                            locks.push(lock_exclusively(&p));
                        }
                    }
                };
                setup_file("library.json", orig, "orig", &mut _locks);
                setup_file("library.json.bak", bak, "bak", &mut _locks);

                let store = Store::new(dir.clone());
                let res = store.load_library();

                match (orig, bak) {
                    (State::Ok, _) => {
                        let LibraryLoad::Ready { library, status } = res else { panic!("({orig:?},{bak:?}) expected Ready") };
                        assert_eq!(status, LibraryStatus::Ok);
                        assert_eq!(library.palettes[0].name, "orig");
                        assert!(!store.is_blocked("library.json"));
                    }
                    (State::Locked, _) => {
                        assert!(matches!(res, LibraryLoad::Unavailable(_)), "({orig:?},{bak:?}) expected Unavailable");
                        assert!(store.is_blocked("library.json"));
                        assert_eq!(store.try_write("library.json", &json!({"projects":[],"palettes":[]})).unwrap_err(), "library.unavailable");
                    }
                    (State::Missing, State::Missing) => {
                        let LibraryLoad::Ready { library, status } = res else { panic!("({orig:?},{bak:?}) expected Ready") };
                        assert_eq!(status, LibraryStatus::Ok);
                        assert!(library.palettes.is_empty());
                    }
                    (State::Missing, State::Ok) => {
                        let LibraryLoad::Ready { library, status } = res else { panic!("({orig:?},{bak:?}) expected Ready") };
                        assert_eq!(status, LibraryStatus::Recovered);
                        assert_eq!(library.palettes[0].name, "bak");
                        // Recovery must immediately re-write library.json.
                        assert!(dir.join("library.json").exists());
                        let reloaded = store.read("library.json").unwrap();
                        assert_eq!(reloaded["palettes"][0]["name"], "bak");
                    }
                    (State::Missing, State::Locked) => {
                        assert!(matches!(res, LibraryLoad::Unavailable(_)), "({orig:?},{bak:?}) expected Unavailable");
                        assert!(store.is_blocked("library.json"));
                    }
                    (State::Missing, State::Corrupt) => {
                        let LibraryLoad::Ready { library, status } = res else { panic!("({orig:?},{bak:?}) expected Ready") };
                        assert_eq!(status, LibraryStatus::Damaged);
                        assert!(library.palettes.is_empty());
                        assert!(!dir.join("library.json.bak").exists());
                        assert!(fs::read_dir(&dir).unwrap().filter_map(Result::ok).any(|e| e.file_name().to_string_lossy().starts_with("library.json.bak.corrupt-")));
                    }
                    (State::Corrupt, State::Missing) => {
                        let LibraryLoad::Ready { library, status } = res else { panic!("({orig:?},{bak:?}) expected Ready") };
                        assert_eq!(status, LibraryStatus::Damaged);
                        assert!(library.palettes.is_empty());
                        assert!(!dir.join("library.json").exists());
                        assert!(fs::read_dir(&dir).unwrap().filter_map(Result::ok).any(|e| e.file_name().to_string_lossy().starts_with("library.json.corrupt-")));
                    }
                    (State::Corrupt, State::Ok) => {
                        let LibraryLoad::Ready { library, status } = res else { panic!("({orig:?},{bak:?}) expected Ready") };
                        assert_eq!(status, LibraryStatus::Recovered);
                        assert_eq!(library.palettes[0].name, "bak");
                        assert!(dir.join("library.json").exists());
                        assert!(fs::read_dir(&dir).unwrap().filter_map(Result::ok).any(|e| e.file_name().to_string_lossy().starts_with("library.json.corrupt-")));
                    }
                    (State::Corrupt, State::Locked) => {
                        assert!(matches!(res, LibraryLoad::Unavailable(_)), "({orig:?},{bak:?}) expected Unavailable");
                        assert!(store.is_blocked("library.json"));
                        // Original corrupt file must NOT be quarantined before .bak is readable.
                        assert!(dir.join("library.json").exists());
                    }
                    (State::Corrupt, State::Corrupt) => {
                        let LibraryLoad::Ready { library, status } = res else { panic!("({orig:?},{bak:?}) expected Ready") };
                        assert_eq!(status, LibraryStatus::Damaged);
                        assert!(library.palettes.is_empty());
                        let names: Vec<String> = fs::read_dir(&dir).unwrap().filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().to_string()).collect();
                        assert!(names.iter().any(|n| n.starts_with("library.json.corrupt-")));
                        assert!(names.iter().any(|n| n.starts_with("library.json.bak.corrupt-")));
                    }
                }

                drop(_locks);
                let _ = fs::remove_dir_all(&dir);
            }
        }
    }

    #[test]
    fn library_structural_corruption_and_lossy_normalize_preserve_originals() {
        // Structurally invalid JSON values (null, [], missing palettes) must be treated as corrupt.
        for bad in ["null", "[]", "{}", r#"{"palettes": 123}"#] {
            let dir = temp_path("shape");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("library.json"), bad).unwrap();
            let store = Store::new(dir.clone());
            let LibraryLoad::Ready { status, .. } = store.load_library() else { panic!("expected Ready Damaged for {bad}") };
            assert_eq!(status, LibraryStatus::Damaged, "shape {bad} should be Damaged");
            assert!(fs::read_dir(&dir).unwrap().filter_map(Result::ok).any(|e| e.file_name().to_string_lossy().starts_with("library.json.corrupt-")));
            let _ = fs::remove_dir_all(&dir);
        }

        // Lossy normalization preserves a raw .orig copy before first write, and .bak tracks previous in-memory good snapshot.
        let dir = temp_path("lossy");
        fs::create_dir_all(&dir).unwrap();
        let raw = r##"{"projects":[],"palettes":[{"id":"ok","name":"Keep","colors":[{"hex":"#112233","share":100}]},{"id":"bad","name":"Drop","colors":[]}]}"##;
        fs::write(dir.join("library.json"), raw).unwrap();
        let store = Store::new(dir.clone());
        let LibraryLoad::Ready { mut library, status } = store.load_library() else { panic!("expected Ready") };
        assert_eq!(status, LibraryStatus::Ok);
        assert_eq!(library.palettes.len(), 1);

        library.run("addPalette", &json!({ "name": "Second", "colors": [{ "hex": "#AABBCC", "share": 100 }] })).unwrap();
        store.try_write("library.json", &json!(&library)).unwrap();

        let names: Vec<String> = fs::read_dir(&dir).unwrap().filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().to_string()).collect();
        let orig_name = names.iter().find(|n| n.starts_with("library.json.orig-")).expect("expected raw .orig copy");
        assert_eq!(fs::read_to_string(dir.join(orig_name)).unwrap(), raw);
        let bak = store.read("library.json.bak").expect("expected .bak");
        assert_eq!(bak["palettes"].as_array().unwrap().len(), 1);
        assert_eq!(bak["palettes"][0]["name"], "Keep");

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn library_lock_blocks_writes_preserves_bytes_and_recovers_after_unlock() {
        let dir = temp_path("unlock");
        fs::create_dir_all(&dir).unwrap();
        let orig_bytes = valid_lib_json("Precious");
        let path = dir.join("library.json");
        fs::write(&path, &orig_bytes).unwrap();

        let lock = lock_exclusively(&path);
        let store = Store::new(dir.clone());
        assert!(matches!(store.load_library(), LibraryLoad::Unavailable(_)));
        assert_eq!(store.try_write("library.json", &json!({ "projects": [], "palettes": [] })).unwrap_err(), "library.unavailable");
        drop(lock);

        // Original bytes must remain intact, and subsequent reload + write must succeed.
        assert_eq!(fs::read_to_string(&path).unwrap(), orig_bytes);
        let LibraryLoad::Ready { mut library, status } = store.load_library() else { panic!("expected recovery after unlock") };
        assert_eq!(status, LibraryStatus::Ok);
        assert_eq!(library.palettes[0].name, "Precious");
        library.run("addPalette", &json!({ "name": "New", "colors": [{ "hex": "#445566", "share": 100 }] })).unwrap();
        store.try_write("library.json", &json!(&library)).unwrap();
        assert_eq!(store.read("library.json").unwrap()["palettes"].as_array().unwrap().len(), 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_and_history_block_on_lock_and_quarantine_on_corrupt() {
        let dir = temp_path("sh");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("settings.json"), "not json").unwrap();
        fs::write(dir.join("history.json"), r#"{"not":"an array"}"#).unwrap();
        let store = Store::new(dir.clone());
        let s = store.load_settings();
        assert_eq!(s["colorCount"], 6);
        let h = store.load_history();
        assert!(h.is_empty());
        let names: Vec<String> = fs::read_dir(&dir).unwrap().filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().to_string()).collect();
        assert!(names.iter().any(|n| n.starts_with("settings.json.corrupt-")));
        assert!(names.iter().any(|n| n.starts_with("history.json.corrupt-")));

        #[cfg(windows)]
        {
            let dir2 = temp_path("sh-lock");
            fs::create_dir_all(&dir2).unwrap();
            let sp = dir2.join("settings.json");
            let hp = dir2.join("history.json");
            fs::write(&sp, r#"{"colorCount":9}"#).unwrap();
            fs::write(&hp, r##"[{"id":"1","colors":[{"hex":"#112233","share":100}]}]"##).unwrap();
            let l1 = lock_exclusively(&sp);
            let l2 = lock_exclusively(&hp);
            let store2 = Store::new(dir2.clone());
            let _ = store2.load_settings();
            let _ = store2.load_history();
            assert!(store2.is_blocked("settings.json"));
            assert!(store2.is_blocked("history.json"));
            assert!(store2.try_write("settings.json", &json!({"colorCount": 4})).is_err());
            assert!(store2.save_history(&[]).is_err());
            drop(l1);
            drop(l2);
            assert_eq!(fs::read_to_string(&sp).unwrap(), r#"{"colorCount":9}"#);
            assert_eq!(fs::read_to_string(&hp).unwrap(), r##"[{"id":"1","colors":[{"hex":"#112233","share":100}]}]"##);
            let _ = fs::remove_dir_all(&dir2);
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_load_marks_locked_and_corrupt_untrusted_so_autostart_is_not_disabled() {
        let dir = temp_path("settings-trust");
        fs::create_dir_all(&dir).unwrap();
        let store = Store::new(dir.clone());
        // Missing -> trusted
        let (s, trusted) = store.load_settings_checked();
        assert!(trusted);
        assert_eq!(s["launchAtStartup"], false);

        // Valid -> trusted
        fs::write(dir.join("settings.json"), r#"{"launchAtStartup":true}"#).unwrap();
        let (s, trusted) = store.load_settings_checked();
        assert!(trusted);
        assert_eq!(s["launchAtStartup"], true);

        // Corrupt -> quarantined, untrusted (even though not write-blocked)
        fs::write(dir.join("settings.json"), "{broken").unwrap();
        let (s, trusted) = store.load_settings_checked();
        assert!(!trusted, "corrupt settings must not trigger apply_login_item");
        assert!(!store.is_blocked("settings.json"));
        assert_eq!(s["launchAtStartup"], false);

        // Locked -> write-blocked and untrusted
        #[cfg(windows)]
        {
            let sp = dir.join("settings.json");
            fs::write(&sp, r#"{"launchAtStartup":true}"#).unwrap();
            let lock = lock_exclusively(&sp);
            let (_, trusted) = store.load_settings_checked();
            assert!(!trusted, "locked settings must not trigger apply_login_item");
            assert!(store.is_blocked("settings.json"));
            drop(lock);
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn bak_locked_does_not_block_normal_library_save() {
        let dir = temp_path("bak-locked");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("library.json"), valid_lib_json("Primary")).unwrap();
        let bak_path = dir.join("library.json.bak");
        fs::write(&bak_path, valid_lib_json("OldBak")).unwrap();

        let bak_lock = lock_exclusively(&bak_path);
        let store = Store::new(dir.clone());
        let LibraryLoad::Ready { mut library, status } = store.load_library() else { panic!("expected Ready") };
        assert_eq!(status, LibraryStatus::Ok);

        library.run("addPalette", &json!({ "name": "Added", "colors": [{ "hex": "#123456", "share": 100 }] })).unwrap();
        // Backup update fails because .bak is locked, but primary library.json save must still succeed.
        store.try_write("library.json", &json!(&library)).unwrap();
        assert_eq!(store.read("library.json").unwrap()["palettes"].as_array().unwrap().len(), 2);

        drop(bak_lock);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recovery_write_failure_blocks_then_succeeds_on_retry() {
        let dir = temp_path("rec-retry");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("library.json.bak"), valid_lib_json("FromBak")).unwrap();
        // Simulate a directory blocking library.json so the recovery rewrite fails.
        fs::create_dir_all(dir.join("library.json")).unwrap();

        let store = Store::new(dir.clone());
        assert!(matches!(store.load_library(), LibraryLoad::Unavailable(_)));
        assert!(store.is_blocked("library.json"));

        // Clear the obstacle -> next load_library() recovers cleanly and unblocks writes.
        fs::remove_dir(dir.join("library.json")).unwrap();
        let LibraryLoad::Ready { library, status } = store.load_library() else { panic!("expected recovery on retry") };
        assert_eq!(status, LibraryStatus::Recovered);
        assert_eq!(library.palettes[0].name, "FromBak");
        assert!(!store.is_blocked("library.json"));

        let _ = fs::remove_dir_all(&dir);
    }
}
