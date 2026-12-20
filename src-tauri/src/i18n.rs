//! UI language: the same locale JSON files the renderers use, compiled in.

use serde_json::{json, Map, Value};
use std::sync::OnceLock;

pub const SUPPORTED: [&str; 4] = ["ko", "en", "zh", "ja"];

fn dicts() -> &'static [(&'static str, Map<String, Value>)] {
    static D: OnceLock<Vec<(&'static str, Map<String, Value>)>> = OnceLock::new();
    D.get_or_init(|| {
        let raw = [
            ("ko", include_str!("../../src/shared/locales/ko.json")),
            ("en", include_str!("../../src/shared/locales/en.json")),
            ("zh", include_str!("../../src/shared/locales/zh.json")),
            ("ja", include_str!("../../src/shared/locales/ja.json")),
        ];
        raw.iter()
            .map(|(l, s)| (*l, serde_json::from_str::<Value>(s).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default()))
            .collect()
    })
}

fn dict(lang: &str) -> &'static Map<String, Value> {
    let d = dicts();
    &d.iter().find(|(l, _)| *l == lang).unwrap_or(&d[1]).1
}

/// First supported language in the Windows language preference list; English otherwise.
pub fn detect_system() -> String {
    for loc in sys_locale::get_locales() {
        let code = loc.to_lowercase();
        let code = code.split(['-', '_']).next().unwrap_or("");
        if SUPPORTED.contains(&code) {
            return code.to_string();
        }
    }
    "en".into()
}

pub struct I18n {
    pub current: String,
    pub system: String,
}

impl I18n {
    pub fn new(setting: &str) -> Self {
        let mut i = I18n { current: "en".into(), system: "en".into() };
        i.set(setting);
        i
    }

    pub fn set(&mut self, setting: &str) {
        self.system = detect_system();
        self.current = if SUPPORTED.contains(&setting) { setting.to_string() } else { self.system.clone() };
    }

    pub fn t(&self, key: &str) -> String {
        self.tv(key, &[])
    }

    pub fn tv(&self, key: &str, vars: &[(&str, String)]) -> String {
        let s = dict(&self.current)
            .get(key)
            .or_else(|| dict("en").get(key))
            .and_then(|v| v.as_str())
            .unwrap_or(key);
        let mut out = s.to_string();
        for (k, v) in vars {
            out = out.replace(&format!("{{{k}}}"), v);
        }
        out
    }

    pub fn payload(&self) -> Value {
        let mut merged = dict("en").clone();
        for (k, v) in dict(&self.current) {
            merged.insert(k.clone(), v.clone());
        }
        json!({
            "lang": self.current,
            "system": self.system,
            "names": { "ko": "한국어", "en": "English", "zh": "中文（简体）", "ja": "日本語" },
            "dict": merged,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translates_with_fallback_and_vars() {
        let i = I18n::new("ko");
        assert_eq!(i.t("library.title"), "팔레트 보관함");
        assert_eq!(i.tv("library.colorsCount", &[("n", "5".into())]), "5색");
        assert_eq!(i.t("no.such.key"), "no.such.key");
        assert_eq!(I18n::new("ja").t("tray.library"), "ライブラリ");
        assert_eq!(I18n::new("xx").current, detect_system());
    }
}
