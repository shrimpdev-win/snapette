#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Snapette — tray app that extracts colour palettes from screen regions.
//! Rust owns windows, capture, hotkeys and persistence; the renderers (src/renderer) own all colour logic.

mod capture;
mod i18n;
mod library;
mod smoke;
mod store;

use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::Color;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, RunEvent, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

// ------------------------------------------------------------------ state

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct R {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl R {
    fn json(&self) -> Value {
        json!({ "x": self.x, "y": self.y, "w": self.w, "h": self.h })
    }
    fn from_json(v: &Value) -> Option<R> {
        let n = |k: &str| v.get(k).and_then(|x| x.as_f64()).map(|f| f.round() as i32);
        let r = R { x: n("x")?, y: n("y")?, w: n("w")?, h: n("h")? };
        (r.w > 0 && r.h > 0).then_some(r)
    }
    fn norm(self) -> R {
        R { w: self.w.max(16), h: self.h.max(16), ..self }
    }
    fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && x < self.x.saturating_add(self.w) && y >= self.y && y < self.y.saturating_add(self.h)
    }
}

#[derive(Default)]
struct ClickThroughCtl {
    active: bool,
    shutdown: bool,
}

#[derive(Default)]
struct ClickThroughSignal {
    state: Mutex<ClickThroughCtl>,
    changed: Condvar,
}

impl ClickThroughSignal {
    fn set_active(&self, active: bool) {
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if g.active != active {
            g.active = active;
            if active {
                self.changed.notify_one();
            }
        }
    }

    fn shutdown(&self) {
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        g.shutdown = true;
        self.changed.notify_one();
    }

    fn wait_active(&self) -> bool {
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        while !g.active && !g.shutdown {
            g = self.changed.wait(g).unwrap_or_else(|e| e.into_inner());
        }
        !g.shutdown
    }

    fn wait_tick(&self, dur: Duration) -> bool {
        let g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if g.shutdown {
            return false;
        }
        let (g, _) = self.changed.wait_timeout(g, dur).unwrap_or_else(|e| e.into_inner());
        !g.shutdown
    }
}

#[derive(Clone, Debug)]
pub struct Mon {
    pub name: String,
    pub rect: R,
    pub work: R,
    pub scale: f64,
}

struct AutoCopyRecord {
    colors: Value,
    size: Value,
}

struct Session {
    token: u64,
    labels: Vec<String>,
    mode: String,
    pending_auto: Option<AutoCopyRecord>,
}

struct BoxW {
    no: u32,
    label: String,
    rect: R,
    bar: (f64, f64),
    scale: f64,
    origin: (i32, i32),
    monitor: Option<String>,
    paused: bool,
    colors: Vec<Value>,
    hits: Vec<[f64; 4]>,
    drag: bool,
    ignoring: bool,
}

pub struct St {
    pub store: store::Store,
    pub i18n: i18n::I18n,
    pub settings: Value,
    pub history: Vec<Value>,
    pub last_region: Option<R>,
    hotkey_status: Value,
    hotkey_map: Vec<(u32, String)>,
    pub library: library::Library,
    library_unavailable: Option<String>,
    ready: HashSet<String>,
    queue: HashMap<String, Vec<(String, Value)>>,
    session_seq: u64,
    session: Option<Session>,
    overlay_ready: HashSet<String>,
    images: HashMap<String, (u64, Vec<u8>)>,
    overlays: HashMap<String, String>,
    seq: u32,
    boxes: BTreeMap<u32, BoxW>,
    click_through: Arc<ClickThroughSignal>,
    tray_anchor: Option<(i32, i32)>,
    tray_hidden_at: Option<Instant>,
    pub smoke: Option<PathBuf>,
    smoke_monitor_idx: Option<usize>,
    pub smoke_vals: HashMap<String, Value>,
}

pub struct Shared(pub Mutex<St>);

/// Run `f` with the state locked. Never call into window APIs that wait on the main thread inside `f`.
pub fn with<T>(app: &AppHandle, f: impl FnOnce(&mut St) -> T) -> T {
    let s = app.state::<Shared>();
    let mut g = s.0.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut g)
}

pub fn t(app: &AppHandle, key: &str) -> String {
    with(app, |s| s.i18n.t(key))
}

pub fn tv(app: &AppHandle, key: &str, vars: &[(&str, String)]) -> String {
    with(app, |s| s.i18n.tv(key, vars))
}

fn is_smoke(app: &AppHandle) -> bool {
    with(app, |s| s.smoke.is_some())
}

fn accel_label(acc: &str) -> String {
    acc.replace("CommandOrControl", "Ctrl").replace("CmdOrCtrl", "Ctrl").replace("Super", "Win")
}

// ------------------------------------------------------------------ messaging
// Rust -> renderer goes through eval(window.__snapette(...)); messages wait in a queue until the page says it is ready.

fn script(ch: &str, p: &Value) -> String {
    format!("window.__snapette&&window.__snapette({},{})", Value::String(ch.into()), p)
}

pub fn send(app: &AppHandle, label: &str, ch: &str, p: Value) {
    let Some(w) = app.get_webview_window(label) else {
        return;
    };
    let js = with(app, |s| {
        if s.ready.contains(label) {
            Some(script(ch, &p))
        } else {
            s.queue.entry(label.to_string()).or_default().push((ch.to_string(), p));
            None
        }
    });
    if let Some(js) = js {
        let _ = w.eval(js);
    }
}

fn broadcast(app: &AppHandle, ch: &str, p: Value) {
    for label in app.webview_windows().into_keys() {
        send(app, &label, ch, p.clone());
    }
}

fn on_ready(app: &AppHandle, w: &WebviewWindow) {
    let label = w.label().to_string();
    let scripts: Vec<String> = with(app, |s| {
        s.ready.insert(label.clone());
        s.queue
            .remove(&label)
            .unwrap_or_default()
            .into_iter()
            .map(|(ch, p)| script(&ch, &p))
            .collect()
    });
    for js in scripts {
        let _ = w.eval(js);
    }
}

pub fn notify(app: &AppHandle, body: String) {
    if is_smoke(app) {
        return;
    }
    let _ = app.notification().builder().title("Snapette").body(body).show();
}

// ------------------------------------------------------------------ monitors

pub fn monitors(app: &AppHandle) -> Vec<Mon> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let wa = m.work_area();
            Mon {
                name: m.name().cloned().unwrap_or_else(|| format!("display{i}")),
                rect: R { x: m.position().x, y: m.position().y, w: m.size().width as i32, h: m.size().height as i32 },
                work: R { x: wa.position.x, y: wa.position.y, w: wa.size.width as i32, h: wa.size.height as i32 },
                scale: m.scale_factor(),
            }
        })
        .collect()
}

/// Preferred monitor for `--smoke` runs: avoids covering the user's primary display when a secondary monitor exists.
pub fn smoke_monitor(app: &AppHandle) -> Option<Mon> {
    let mons = monitors(app);
    if mons.is_empty() {
        return None;
    }
    if let Some(idx) = with(app, |s| s.smoke_monitor_idx) {
        if let Some(m) = mons.get(idx) {
            return Some(m.clone());
        }
    }
    let primary_pos = app.primary_monitor().ok().flatten().map(|m| (m.position().x, m.position().y));
    mons.iter()
        .rev()
        .find(|m| primary_pos.map(|p| (m.rect.x, m.rect.y) != p).unwrap_or(m.rect.x != 0 || m.rect.y != 0))
        .or_else(|| mons.first())
        .cloned()
}

fn session_monitors(app: &AppHandle) -> Vec<Mon> {
    if is_smoke(app) {
        smoke_monitor(app).into_iter().collect()
    } else {
        monitors(app)
    }
}

/// Monitor containing the point, else the nearest one.
fn monitor_at(mons: &[Mon], x: i32, y: i32) -> Option<Mon> {
    if let Some(m) = mons.iter().find(|m| m.rect.contains(x, y)) {
        return Some(m.clone());
    }
    mons.iter()
        .min_by_key(|m| {
            let dx = (m.rect.x - x).max(0).max(x - (m.rect.x + m.rect.w));
            let dy = (m.rect.y - y).max(0).max(y - (m.rect.y + m.rect.h));
            dx as i64 * dx as i64 + dy as i64 * dy as i64
        })
        .cloned()
}

// ------------------------------------------------------------------ history

fn hex_of(c: &Value) -> Option<String> {
    if let Some(h) = c.get("hex").and_then(|v| v.as_str()) {
        let up = h.to_uppercase();
        if up.len() == 7 && up.starts_with('#') && up[1..].chars().all(|ch| ch.is_ascii_hexdigit()) {
            return Some(up);
        }
        return None;
    }
    let n = |k: &str| c.get(k).and_then(|v| v.as_f64()).map(|f| f.round().clamp(0.0, 255.0) as u8);
    Some(format!("#{:02X}{:02X}{:02X}", n("r")?, n("g")?, n("b")?))
}

fn apply_history_add(
    store: &store::Store,
    history: &mut Vec<Value>,
    source: &str,
    colors: &Value,
    size: Value,
) -> Result<bool, String> {
    let slim: Vec<Value> = colors
        .as_array()
        .map(|a| {
            a.iter()
                .take(32)
                .filter_map(|c| {
                    let share = c.get("share").and_then(|v| v.as_f64()).unwrap_or(0.0).round().clamp(0.0, 100.0) as i64;
                    Some(json!({ "hex": hex_of(c)?, "share": share }))
                })
                .collect()
        })
        .unwrap_or_default();
    if slim.is_empty() {
        return Ok(false);
    }
    let key = |cs: &Value| cs.as_array().map(|a| a.iter().map(|c| c["hex"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>().join(","));
    let now = library::now_ms();
    let mut next = history.clone();
    let new_key = key(&Value::Array(slim.clone()));
    match next.first_mut() {
        Some(top) if key(&top["colors"]) == new_key => top["createdAt"] = json!(now),
        _ => {
            next.insert(0, json!({ "id": library::new_id(), "createdAt": now, "source": source, "size": size, "colors": slim }));
            next.truncate(store::HISTORY_LIMIT);
        }
    }
    store.save_history(&next)?;
    *history = next;
    Ok(true)
}

fn apply_history_clear(store: &store::Store, history: &mut Vec<Value>) -> Result<(), String> {
    store.save_history(&[])?;
    history.clear();
    Ok(())
}

fn apply_last_region(store: &store::Store, last_region: &mut Option<R>, r: R) -> Result<(), String> {
    store.patch_state(json!({ "lastRegion": r.json() }))?;
    *last_region = Some(r);
    Ok(())
}

fn ensure_library_in_state(
    store: &store::Store,
    library: &mut library::Library,
    library_unavailable: &mut Option<String>,
) -> Result<Option<store::LibraryStatus>, String> {
    if library_unavailable.is_none() {
        return Ok(None);
    }
    match store.load_library() {
        store::LibraryLoad::Ready { library: loaded, status } => {
            *library = loaded;
            *library_unavailable = None;
            Ok(Some(status))
        }
        store::LibraryLoad::Unavailable(err) => {
            *library_unavailable = Some(err);
            Err("library.unavailable".into())
        }
    }
}

fn ensure_library(app: &AppHandle) -> Result<(), String> {
    let outcome = with(app, |s| {
        let status = ensure_library_in_state(&s.store, &mut s.library, &mut s.library_unavailable)?;
        Ok::<_, String>(status.map(|st| (st, json!(&s.library))))
    })?;
    if let Some((status, snapshot)) = outcome {
        broadcast(app, "library:changed", snapshot);
        match status {
            store::LibraryStatus::Recovered => notify(app, t(app, "library.recovered")),
            store::LibraryStatus::Damaged => notify(app, t(app, "library.damaged")),
            store::LibraryStatus::Ok => {}
        }
    }
    Ok(())
}

fn apply_library_op(
    store: &store::Store,
    library: &mut library::Library,
    op: &str,
    arg: &Value,
) -> Result<(Value, Value), String> {
    let mut next = library.clone();
    let r = next.run(op, arg)?;
    let snapshot = json!(&next);
    store.try_write("library.json", &snapshot)?;
    *library = next;
    Ok((r, snapshot))
}

fn merge_settings_patch(prev: &Value, patch: &Value) -> Value {
    let mut merged = prev.clone();
    if let (Some(m), Some(p)) = (merged.as_object_mut(), patch.as_object()) {
        for (k, v) in p {
            if k == "hotkeys" {
                if let (Some(h), Some(ph)) = (m.get_mut("hotkeys").and_then(|h| h.as_object_mut()), v.as_object()) {
                    for (hk, hv) in ph {
                        h.insert(hk.clone(), hv.clone());
                    }
                }
            } else {
                m.insert(k.clone(), v.clone());
            }
        }
    }
    store::sanitize(&merged)
}

fn apply_settings_patch(store: &store::Store, settings: &mut Value, patch: &Value) -> Result<(Value, Value), String> {
    let prev = settings.clone();
    let next = merge_settings_patch(&prev, patch);
    store.try_write("settings.json", &next)?;
    *settings = next.clone();
    Ok((prev, next))
}

fn record_auto_copy_in_session(
    session: &mut Option<Session>,
    token: u64,
    colors: Value,
    size: Value,
) -> Option<AutoCopyRecord> {
    if token == 0 {
        return None;
    }
    let rec = AutoCopyRecord { colors, size };
    if let Some(sess) = session.as_mut().filter(|x| x.token == token) {
        sess.pending_auto = Some(rec);
        None
    } else {
        Some(rec)
    }
}

fn clear_pending_auto(session: &mut Option<Session>) {
    if let Some(sess) = session.as_mut() {
        sess.pending_auto = None;
    }
}

fn add_history(app: &AppHandle, source: &str, colors: &Value, size: Value) -> Result<(), String> {
    let changed = with(app, |s| apply_history_add(&s.store, &mut s.history, source, colors, size))?;
    if changed {
        push_tray_state(app);
    }
    Ok(())
}

fn record_result(app: &AppHandle, source: &str, result: &Value) -> Result<(), String> {
    if result.is_null() {
        return Ok(());
    }
    if result["kind"] != "point" {
        if let Some(r) = R::from_json(&result["rect"]) {
            with(app, |s| apply_last_region(&s.store, &mut s.last_region, r))?;
            refresh_tray_menu(app);
        }
    }
    // History is written when the user copies (history:add), not when a capture closes.
    let _ = source;
    Ok(())
}

// ------------------------------------------------------------------ overlay

fn ensure_overlay(app: &AppHandle, m: &Mon) -> Option<String> {
    if let Some(l) = with(app, |s| s.overlays.get(&m.name).cloned()) {
        if app.get_webview_window(&l).is_some() {
            return Some(l);
        }
    }
    let label = with(app, |s| {
        s.seq += 1;
        format!("overlay-{}", s.seq)
    });
    let w = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("renderer/overlay.html".into()))
        .title("Snapette")
        .visible(false)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .shadow(false)
        .focused(false)
        .background_color(Color(0, 0, 0, 255))
        .build()
        .ok()?;
    let _ = w.set_position(PhysicalPosition::new(m.rect.x, m.rect.y));
    let _ = w.set_size(PhysicalSize::new(m.rect.w as u32, m.rect.h as u32));
    with(app, |s| s.overlays.insert(m.name.clone(), label.clone()));
    Some(label)
}

pub async fn start_session(app: AppHandle, mode: Option<String>) {
    let start = with(&app, |s| {
        if let Some(session) = &mut s.session {
            if let Some(mode) = &mode { session.mode.clone_from(mode); }
            return Err(session.labels.clone());
        }
        let initial_mode = mode.clone().unwrap_or_else(|| s.settings["lastMode"].as_str().unwrap_or("drag").to_string());
        s.session_seq = s.session_seq.wrapping_add(1).max(1);
        let token = s.session_seq;
        s.session = Some(Session { token, labels: vec![], mode: initial_mode.clone(), pending_auto: None });
        Ok((token, s.settings.clone(), s.smoke.is_some(), initial_mode))
    });
    let (token, settings, smoke, mode) = match start {
        Ok(start) => start,
        Err(labels) => {
            if let Some(mode) = mode {
                for label in labels { send(&app, &label, "overlay:mode", json!(mode)); }
            }
            return;
        }
    };
    hide_tray(&app);

    let mons = session_monitors(&app);
    let cursor = capture::cursor();
    let mut caps = vec![];
    for m in &mons {
        if m.rect.w <= 0 || m.rect.h <= 0 {
            continue;
        }
        let rect = m.rect;
        let shot = if smoke {
            Ok(capture::synthetic(rect.w as u32, rect.h as u32))
        } else {
            match tauri::async_runtime::spawn_blocking(move || capture::capture(rect.x, rect.y, rect.w, rect.h, 0)).await {
                Ok(res) => res,
                Err(e) => Err(format!("capture task failed: {e}")),
            }
        };
        match shot {
            Ok(s) => caps.push((m.clone(), s)),
            Err(e) => eprintln!("[capture] {}: {e}", m.name),
        }
    }
    let still_active = with(&app, |s| s.session.as_ref().is_some_and(|x| x.token == token));
    if !still_active {
        return;
    }
    if caps.is_empty() {
        with(&app, |s| {
            if s.session.as_ref().is_some_and(|x| x.token == token) {
                s.session = None;
            }
        });
        notify(&app, t(&app, "notify.captureFailed"));
        return;
    }

    let mut shown: Vec<(String, Mon)> = vec![];
    for (m, shot) in caps {
        if !with(&app, |s| s.session.as_ref().is_some_and(|x| x.token == token)) {
            break;
        }
        let Some(label) = ensure_overlay(&app, &m) else { continue };
        let scale = if m.scale.is_finite() && m.scale > 0.0 { m.scale } else { 1.0 };
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.set_position(PhysicalPosition::new(m.rect.x, m.rect.y));
            let _ = w.set_size(PhysicalSize::new(m.rect.w as u32, m.rect.h as u32));
        }
        let (iw, ih) = (shot.width, shot.height);
        with(&app, |s| {
            s.images.insert(label.clone(), (token, shot.rgba));
            s.overlay_ready.remove(&label);
        });
        send(
            &app,
            &label,
            "overlay:init",
            json!({
                "token": token,
                "mode": mode,
                "display": { "id": m.name, "bounds": { "x": m.rect.x, "y": m.rect.y, "width": m.rect.w as f64 / scale, "height": m.rect.h as f64 / scale } },
                "image": { "width": iw, "height": ih },
                "settings": settings,
                "cursor": { "x": cursor.0, "y": cursor.1 },
            }),
        );
        shown.push((label, m));
    }
    if shown.is_empty() {
        with(&app, |s| {
            if s.session.as_ref().is_some_and(|x| x.token == token) {
                s.session = None;
            }
            s.images.retain(|_, (tk, _)| *tk != token);
        });
        notify(&app, t(&app, "notify.captureFailed"));
        return;
    }
    let attached = with(&app, |s| {
        if let Some(sess) = s.session.as_mut().filter(|x| x.token == token) {
            sess.labels = shown.iter().map(|(l, _)| l.clone()).collect();
            true
        } else {
            s.images.retain(|_, (tk, _)| *tk != token);
            false
        }
    });
    if !attached {
        for (l, _) in &shown {
            send(&app, l, "overlay:reset", json!(token));
        }
        return;
    }

    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        let (active, all) = with(&app, |s| {
            let active = s.session.as_ref().is_some_and(|x| x.token == token);
            let all = shown.iter().all(|(l, _)| s.overlay_ready.contains(l));
            (active, all)
        });
        if !active {
            with(&app, |s| s.images.retain(|_, (tk, _)| *tk != token));
            return;
        }
        if all || Instant::now() > deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    let ready = with(&app, |s| {
        let session = s.session.as_ref().filter(|x| x.token == token)?;
        Some((s.overlay_ready.clone(), session.mode.clone()))
    });
    let Some((ready_labels, current_mode)) = ready else { return };
    shown.retain(|(label, _)| ready_labels.contains(label));
    if shown.is_empty() {
        end_session_if(&app, Some(token));
        notify(&app, t(&app, "notify.captureFailed"));
        return;
    }
    for (l, m) in &shown {
        if current_mode != mode { send(&app, l, "overlay:mode", json!(current_mode)); }
        if let Some(w) = app.get_webview_window(l) {
            let _ = w.show();
            // re-apply after show: mixed-DPI setups can shift a hidden window
            let _ = w.set_position(PhysicalPosition::new(m.rect.x, m.rect.y));
            let _ = w.set_size(PhysicalSize::new(m.rect.w as u32, m.rect.h as u32));
        }
    }
    let active = shown.iter().find(|(_, m)| m.rect.contains(cursor.0, cursor.1)).or(shown.first());
    if let Some(w) = active.and_then(|(l, _)| app.get_webview_window(l)) {
        let _ = w.set_focus();
    }
}

pub fn end_session(app: &AppHandle) {
    end_session_if(app, None);
}

fn end_session_if(app: &AppHandle, token: Option<u64>) {
    let Some(sess) = with(app, |s| {
        if token.is_some_and(|id| !s.session.as_ref().is_some_and(|x| x.token == id)) { return None; }
        s.images.clear();
        s.overlay_ready.clear();
        s.session.take()
    }) else {
        return;
    };
    for l in sess.labels {
        if let Some(w) = app.get_webview_window(&l) {
            let _ = w.hide();
        }
        send(app, &l, "overlay:reset", json!(sess.token));
    }
    if let Some(rec) = sess.pending_auto {
        if let Err(e) = add_history(app, "drag", &rec.colors, rec.size) {
            eprintln!("[history] auto-copy flush failed: {e}");
        }
    }
}

// ------------------------------------------------------------------ fixed boxes

pub fn create_box(app: &AppHandle, rect: R) -> Option<String> {
    let (id, label, init) = with(app, |s| {
        s.seq += 1;
        let id = s.seq;
        let used: HashSet<u32> = s.boxes.values().map(|b| b.no).collect();
        let no = (1..).find(|n| !used.contains(n)).unwrap();
        let label = format!("box-{id}");
        s.boxes.insert(
            id,
            BoxW {
                no,
                label: label.clone(),
                rect: rect.norm(),
                bar: (420.0, 76.0),
                scale: 1.0,
                origin: (0, 0),
                monitor: None,
                paused: false,
                colors: vec![],
                hits: vec![],
                drag: false,
                ignoring: true,
            },
        );
        (id, label, json!({ "id": id, "no": no, "settings": s.settings }))
    });
    // Built visible but unfocused so it never steals focus; the page is transparent until it loads.
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("renderer/box.html".into()))
        .title("Snapette")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .visible(false)
        .build();
    let Ok(w) = built else {
        with(app, |s| {
            s.boxes.remove(&id);
            s.ready.remove(&label);
            s.queue.remove(&label);
            if s.boxes.is_empty() {
                s.click_through.set_active(false);
            }
        });
        return None;
    };
    with(app, |s| s.click_through.set_active(true));
    let _ = w.set_ignore_cursor_events(true);
    send(app, &label, "box:init", init);
    layout_box(app, &label);
    let _ = w.show();
    push_tray_state(app);
    Some(label)
}

fn box_id(s: &St, label: &str) -> Option<u32> {
    s.boxes.iter().find(|(_, b)| b.label == label).map(|(id, _)| *id)
}

fn layout_box(app: &AppHandle, label: &str) {
    let Some((r, bar, prev_mon, bar_above)) = with(app, |s| {
        let id = box_id(s, label)?;
        let b = &s.boxes[&id];
        Some((b.rect, b.bar, b.monitor.clone(), s.settings["barPosition"] == "above"))
    }) else {
        return;
    };
    let mons = monitors(app);
    let Some(m) = monitor_at(&mons, r.x.saturating_add(r.w / 2), r.y.saturating_add(r.h / 2)) else { return };
    let s = if m.scale.is_finite() && m.scale > 0.0 { m.scale } else { 1.0 };
    let (pad, tab_h, tab_gap, bar_gap, min_w) = (10.0 * s, 28.0 * s, 4.0 * s, 8.0 * s, 240.0 * s);
    let (bar_w, bar_h) = (bar.0 * s, bar.1 * s);
    let (rx, ry, rw, rh) = (r.x as f64, r.y as f64, r.w as f64, r.h as f64);
    let wa = m.work;
    let below_fits = ry + rh + bar_gap + bar_h + pad <= (wa.y + wa.h) as f64;
    let above_fits = ry - tab_h - tab_gap - bar_gap - bar_h >= wa.y as f64;
    let bar_top = if bar_above { above_fits || !below_fits } else { !below_fits && above_fits };
    let (tab_in, rect_in, bar_in, height);
    if !bar_top {
        tab_in = (pad, 0.0);
        rect_in = (pad, tab_h + tab_gap);
        bar_in = (pad, rect_in.1 + rh + bar_gap);
        height = bar_in.1 + bar_h + pad;
    } else {
        bar_in = (pad, 0.0);
        tab_in = (pad, bar_h + bar_gap);
        rect_in = (pad, tab_in.1 + tab_h + tab_gap);
        height = rect_in.1 + rh + pad;
    }
    let width = pad * 2.0 + rw.max(bar_w).max(min_w);
    let origin = ((rx - rect_in.0).round() as i32, (ry - rect_in.1).round() as i32);
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.set_position(PhysicalPosition::new(origin.0, origin.1));
        let _ = w.set_size(PhysicalSize::new(width.ceil() as u32, height.ceil() as u32));
    }
    with(app, |st| {
        if let Some(id) = box_id(st, label) {
            let b = st.boxes.get_mut(&id).unwrap();
            b.scale = s;
            b.origin = origin;
            b.monitor = Some(m.name.clone());
        }
    });
    let pt = |p: (f64, f64)| json!({ "x": p.0 / s, "y": p.1 / s });
    send(
        app,
        label,
        "box:layout",
        json!({
            "rect": { "x": rx / s, "y": ry / s, "w": rw / s, "h": rh / s },
            "px": [r.w, r.h],
            "rectIn": pt(rect_in), "tabIn": pt(tab_in), "barIn": pt(bar_in),
            "barTop": bar_top,
            "display": { "id": m.name },
        }),
    );
    if prev_mon.is_some() && prev_mon.as_deref() != Some(m.name.as_str()) {
        send(app, label, "box:restart", Value::Null);
    }
}

/// Boxes ignore the mouse except over their interactive parts. WebView2 can't forward mouse
/// moves while ignoring, so poll the cursor against the hit rects the page reports — sleeping
/// parked on a condvar whenever no boxes are open and exiting cleanly on app shutdown.
fn spawn_click_through(app: AppHandle, signal: Arc<ClickThroughSignal>) {
    std::thread::spawn(move || {
        while signal.wait_active() {
            if !signal.wait_tick(Duration::from_millis(35)) {
                break;
            }
            let (cx, cy) = capture::cursor();
            let changes = with(&app, |s| {
                let mut out = vec![];
                for (&id, b) in s.boxes.iter_mut() {
                    let scale = if b.scale.is_finite() && b.scale > 0.0 { b.scale } else { 1.0 };
                    let (lx, ly) = ((cx - b.origin.0) as f64 / scale, (cy - b.origin.1) as f64 / scale);
                    let over = b.hits.iter().any(|r| lx >= r[0] && lx < r[0] + r[2] && ly >= r[1] && ly < r[1] + r[3]);
                    let ignore = !(over || b.drag);
                    if ignore != b.ignoring {
                        b.ignoring = ignore;
                        out.push((id, b.label.clone(), ignore));
                    }
                }
                out
            });
            let mut failed = vec![];
            for (id, label, ignore) in changes {
                if let Some(w) = app.get_webview_window(&label) {
                    if w.set_ignore_cursor_events(ignore).is_err() {
                        failed.push((id, !ignore));
                    }
                }
            }
            if !failed.is_empty() {
                with(&app, |s| {
                    for (id, prev) in failed {
                        if let Some(b) = s.boxes.get_mut(&id) {
                            b.ignoring = prev;
                        }
                    }
                });
            }
        }
    });
}

// ------------------------------------------------------------------ floating palettes

/// A small always-on-top window showing just a palette (from a result, the library, ...).
fn open_float(app: &AppHandle, a: Value) {
    let n = a["colors"].as_array().map(|c| c.len()).unwrap_or(0).max(1);
    let (label, settings) = with(app, |s| {
        s.seq += 1;
        (format!("float-{}", s.seq), s.settings.clone())
    });
    let width = (n as f64 * 52.0 + 20.0).clamp(240.0, 760.0);
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("renderer/float.html".into()))
        .title(a["name"].as_str().filter(|x| !x.is_empty()).unwrap_or("Snapette"))
        .inner_size(width, 104.0)
        .min_inner_size(120.0, 64.0)
        .visible(false)
        .decorations(false)
        .shadow(true)
        .resizable(true)
        .skip_taskbar(true)
        .always_on_top(true)
        .build();
    if let Ok(w) = built {
        // Near the cursor, so it appears where the user was working (or on the secondary monitor in --smoke).
        let (cx, cy) = if is_smoke(app) {
            smoke_monitor(app)
                .map(|m| (m.work.x + m.work.w / 2, m.work.y + m.work.h / 2))
                .unwrap_or_else(capture::cursor)
        } else {
            capture::cursor()
        };
        let (mut x, mut y) = (cx - 40, cy + 24);
        if let (Some(m), Ok(sz)) = (monitor_at(&monitors(app), cx, cy), w.outer_size()) {
            let (ww, wh) = (sz.width as i32, sz.height as i32);
            let r = m.work;
            if y + wh > r.y + r.h - 8 {
                y = cy - wh - 24; // no room below: above the cursor
            }
            x = x.clamp(r.x + 8, (r.x + r.w - ww - 8).max(r.x + 8));
            y = y.clamp(r.y + 8, (r.y + r.h - wh - 8).max(r.y + 8));
        }
        let _ = w.set_position(PhysicalPosition::new(x, y));
        let _ = w.show();
        send(app, &label, "float:init", json!({ "name": a["name"], "colors": a["colors"], "settings": settings }));
    }
}

// ------------------------------------------------------------------ re-extract

fn reextract(app: &AppHandle) {
    let (r, settings) = with(app, |s| (s.last_region, s.settings.clone()));
    let Some(r) = r else {
        notify(app, t(app, "notify.noLastRegion"));
        return;
    };
    let was_visible = app.get_webview_window("tray").and_then(|w| w.is_visible().ok()).unwrap_or(false);
    hide_tray(app);
    if ensure_tray_window(app).is_none() {
        notify(app, t(app, "notify.captureFailed"));
        return;
    }
    let payload = json!({ "settings": settings, "size": [r.w, r.h] });
    if was_visible {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(120)).await;
            send(&app, "tray", "tray:reextract", payload);
        });
    } else {
        // The tray page runs the shared palette code on the capture and reports back with reextract:done.
        send(app, "tray", "tray:reextract", payload);
    }
}

// ------------------------------------------------------------------ hotkeys

fn register_hotkeys(app: &AppHandle) -> Value {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let hk = with(app, |s| s.settings["hotkeys"].clone());
    let mut status = Map::new();
    let mut map = vec![];
    for k in ["drag", "box", "reextract"] {
        let acc = hk[k].as_str().unwrap_or("");
        if acc.is_empty() {
            status.insert(k.into(), Value::Null);
            continue;
        }
        let ok = match acc.parse::<Shortcut>() {
            Ok(sc) => {
                let ok = gs.register(sc).is_ok();
                if ok {
                    map.push((sc.id(), k.to_string()));
                }
                ok
            }
            Err(_) => false,
        };
        status.insert(k.into(), json!(ok));
    }
    let status = Value::Object(status);
    with(app, |s| {
        s.hotkey_status = status.clone();
        s.hotkey_map = map;
    });
    status
}

fn run_action(app: &AppHandle, action: &str) {
    match action {
        "drag" | "box" => {
            let (app, mode) = (app.clone(), action.to_string());
            tauri::async_runtime::spawn(async move { start_session(app, Some(mode)).await });
        }
        "reextract" => reextract(app),
        _ => {}
    }
}

// ------------------------------------------------------------------ tray

fn tray_state(app: &AppHandle) -> Value {
    with(app, |s| {
        json!({
            "hotkeys": s.settings["hotkeys"],
            "copyFormat": s.settings["copyFormat"],
            "hasLastRegion": s.last_region.is_some(),
            "boxes": s.boxes.iter().map(|(id, b)| json!({ "id": id, "no": b.no, "paused": b.paused, "colors": b.colors })).collect::<Vec<_>>(),
            "history": s.history.iter().take(5).cloned().collect::<Vec<_>>(),
        })
    })
}

fn push_tray_state(app: &AppHandle) {
    let st = tray_state(app);
    send(app, "tray", "tray:state", st);
}

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let has_region = with(app, |s| s.last_region.is_some());
    let item = |id: &str, key: &str, enabled: bool| MenuItem::with_id(app, id, t(app, key), enabled, None::<&str>);
    Menu::with_items(
        app,
        &[
            &item("open", "tray.open", true)?,
            &PredefinedMenuItem::separator(app)?,
            &item("drag", "tray.drag", true)?,
            &item("box", "tray.box", true)?,
            &item("reextract", "tray.reextract", has_region)?,
            &PredefinedMenuItem::separator(app)?,
            &item("library", "tray.library", true)?,
            &item("settings", "tray.settings", true)?,
            &item("quit", "tray.quit", true)?,
        ],
    )
}

fn refresh_tray_menu(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main"), tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
        let _ = tray.set_tooltip(Some(t(app, "tray.tooltip")));
    }
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    TrayIconBuilder::with_id("main")
        .icon(Image::from_bytes(include_bytes!("../../assets/tray@2x.png"))?)
        .tooltip(t(app, "tray.tooltip"))
        .menu(&tray_menu(app)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "open" => show_tray(app),
            "drag" | "box" | "reextract" => run_action(app, ev.id().as_ref()),
            "library" => {
                show_library(app, None);
            }
            "settings" => {
                show_settings(app);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, position, .. } = ev {
                let app = tray.app_handle();
                with(app, |s| s.tray_anchor = Some((position.x.round() as i32, position.y.round() as i32)));
                toggle_tray(app);
            }
        })
        .build(app)?;
    Ok(())
}

fn ensure_tray_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(w) = app.get_webview_window("tray") {
        return Some(w);
    }
    WebviewWindowBuilder::new(app, "tray", WebviewUrl::App("renderer/tray.html".into()))
        .title("Snapette")
        .inner_size(340.0, 480.0)
        .visible(false)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .shadow(true)
        .background_color(Color(0x20, 0x20, 0x2a, 255))
        .build()
        .ok()
}

fn position_tray(app: &AppHandle) {
    let Some(w) = app.get_webview_window("tray") else { return };
    let Ok(size) = w.outer_size() else { return };
    let anchor = if is_smoke(app) {
        smoke_monitor(app)
            .map(|m| (m.work.x + m.work.w - 48, m.work.y + m.work.h))
            .unwrap_or_else(capture::cursor)
    } else {
        with(app, |s| s.tray_anchor).unwrap_or_else(capture::cursor)
    };
    let Some(m) = monitor_at(&monitors(app), anchor.0, anchor.1) else { return };
    let (wa, b) = (m.work, m.rect);
    let gap = (8.0 * m.scale).round() as i32;
    let (ww, wh) = (size.width as i32, size.height as i32);
    let mut x = anchor.0 - ww / 2;
    let mut y = if wa.y > b.y { wa.y + gap } else { wa.y + wa.h - wh - gap };
    if wa.x > b.x {
        x = wa.x + gap;
    } else if wa.x + wa.w < b.x + b.w {
        x = wa.x + wa.w - ww - gap;
    }
    x = x.min(wa.x + wa.w - ww - gap).max(wa.x + gap);
    y = y.min(wa.y + wa.h - wh - gap).max(wa.y + gap);
    let _ = w.set_position(PhysicalPosition::new(x, y));
}

pub fn show_tray(app: &AppHandle) {
    let Some(w) = ensure_tray_window(app) else { return };
    push_tray_state(app);
    position_tray(app);
    let _ = w.show();
    let _ = w.set_focus();
}

fn toggle_tray(app: &AppHandle) {
    let Some(w) = app.get_webview_window("tray") else { return show_tray(app) };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    // A click on the tray icon blurs (and hides) the open flyout first; don't reopen it then.
    let just_hidden = with(app, |s| s.tray_hidden_at.map(|t| t.elapsed() < Duration::from_millis(300)).unwrap_or(false));
    if !just_hidden {
        show_tray(app);
    }
}

fn hide_tray(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("tray") {
        let _ = w.hide();
    }
}

// ------------------------------------------------------------------ settings / library windows

fn show_window(app: &AppHandle, label: &str, page: &str, title_key: &str, size: (f64, f64), min: (f64, f64)) -> Option<WebviewWindow> {
    hide_tray(app);
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Some(w);
    }
    let smoke = is_smoke(app);
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title(t(app, title_key))
        .inner_size(size.0, size.1)
        .min_inner_size(min.0, min.1)
        .theme(Some(Theme::Dark))
        .background_color(Color(0x1d, 0x1d, 0x27, 255));
    if smoke {
        builder = builder.visible(false);
    } else {
        builder = builder.center();
    }
    let w = builder.build().ok()?;
    if smoke {
        if let Some(m) = smoke_monitor(app) {
            let (ww, wh) = ((size.0 * m.scale).round() as i32, (size.1 * m.scale).round() as i32);
            let x = m.work.x + ((m.work.w - ww) / 2).max(0);
            let y = m.work.y + ((m.work.h - wh) / 2).max(0);
            let _ = w.set_position(PhysicalPosition::new(x, y));
        }
        let _ = w.set_always_on_top(true);
        let _ = w.show();
    }
    Some(w)
}

pub fn show_settings(app: &AppHandle) -> Option<WebviewWindow> {
    show_window(app, "settings", "renderer/settings.html", "settings.title", (820.0, 700.0), (680.0, 520.0))
}

pub fn show_library(app: &AppHandle, select: Option<String>) -> Option<WebviewWindow> {
    let w = show_window(app, "library", "renderer/library.html", "library.title", (1180.0, 760.0), (900.0, 560.0));
    if let Some(id) = select {
        send(app, "library", "library:select", json!(id));
    }
    w
}

fn sync_login_item(app: &AppHandle) {
    if cfg!(debug_assertions) || is_smoke(app) {
        return;
    }
    if let Ok(enabled) = app.autolaunch().is_enabled() {
        with(app, |s| {
            s.settings["launchAtStartup"] = json!(enabled);
        });
    }
}

fn apply_login_item(app: &AppHandle, on: bool) {
    if cfg!(debug_assertions) || is_smoke(app) {
        return;
    }
    let al = app.autolaunch();
    let _ = if on { al.enable() } else { al.disable() };
}

// ------------------------------------------------------------------ IPC

fn arg(args: &[Value], i: usize) -> Value {
    args.get(i).cloned().unwrap_or(Value::Null)
}

#[tauri::command]
async fn ipc(app: AppHandle, window: WebviewWindow, channel: String, args: Vec<Value>) -> Result<Value, String> {
    let label = window.label().to_string();
    let a = arg(&args, 0);
    let ok = |v: Value| -> Result<Value, String> { Ok(v) };
    match channel.as_str() {
        "window:ready" => {
            on_ready(&app, &window);
            ok(Value::Null)
        }
        "i18n:get" => ok(with(&app, |s| s.i18n.payload())),
        "settings:get" => {
            sync_login_item(&app);
            ok(with(&app, |s| {
                json!({ "settings": s.settings, "hotkeyStatus": s.hotkey_status, "defaults": store::defaults(), "historyCount": s.history.len() })
            }))
        }
        "settings:set" => set_settings(&app, a),
        "app:info" => ok(json!({ "version": app.package_info().version.to_string(), "runtime": format!("Tauri {}", tauri::VERSION) })),
        "history:clear" => {
            with(&app, |s| apply_history_clear(&s.store, &mut s.history))?;
            push_tray_state(&app);
            ok(json!(0))
        }
        "tray:get-state" => ok(tray_state(&app)),
        "palette:export" => export(&app, &window, a).await,
        "library:get" => {
            ensure_library(&app)?;
            ok(with(&app, |s| json!(s.library)))
        }
        "library:op" => {
            ensure_library(&app)?;
            let op = a.as_str().unwrap_or("").to_string();
            let res = with(&app, |s| apply_library_op(&s.store, &mut s.library, &op, &arg(&args, 1)))?;
            broadcast(&app, "library:changed", res.1);
            ok(res.0)
        }
        "library:open" => {
            show_library(&app, a.as_str().map(String::from));
            ok(Value::Null)
        }
        "history:add" => {
            with(&app, |s| clear_pending_auto(&mut s.session));
            let source = a["source"].as_str().unwrap_or("drag").to_string();
            add_history(&app, &source, &a["colors"], a["size"].clone())?;
            ok(Value::Null)
        }
        "overlay:auto-copy" => {
            let Some(text) = a["text"].as_str() else {
                return ok(Value::Null);
            };
            let token = a["token"].as_u64().unwrap_or(0);
            write_text(&app, text).await?;
            let immediate = with(&app, |s| {
                record_auto_copy_in_session(&mut s.session, token, a["colors"].clone(), a["size"].clone())
            });
            if let Some(rec) = immediate {
                if let Err(e) = add_history(&app, "drag", &rec.colors, rec.size) {
                    eprintln!("[history] auto-copy record failed: {e}");
                }
            }
            ok(Value::Null)
        }
        "float:open" => {
            open_float(&app, a);
            ok(Value::Null)
        }
        "float:pin" => {
            let _ = window.set_always_on_top(a.as_bool().unwrap_or(true));
            ok(Value::Null)
        }
        "float:close" => {
            let _ = window.destroy();
            ok(Value::Null)
        }
        "clipboard:write" => {
            if let Some(text) = a.as_str() {
                write_text(&app, text).await?;
            }
            ok(Value::Null)
        }

        // overlay
        "overlay:ready" => {
            with(&app, |s| {
                if s.session.as_ref().map(|x| Some(x.token) == a.as_u64()).unwrap_or(false) {
                    s.overlay_ready.insert(label.clone());
                }
            });
            ok(Value::Null)
        }
        "overlay:claim" => {
            for l in with(&app, |s| s.session.as_ref().map(|x| x.labels.clone()).unwrap_or_default()) {
                if l != label {
                    send(&app, &l, "overlay:clear-selection", Value::Null);
                }
            }
            ok(Value::Null)
        }
        "overlay:mode" => {
            let (labels, sanitized_mode, write_res) = with(&app, |s| {
                let Some(sess) = s.session.as_ref() else {
                    return (vec![], Value::Null, Ok(()));
                };
                let labels = sess.labels.clone();
                let patch = json!({ "lastMode": a });
                let mode = merge_settings_patch(&s.settings, &patch)["lastMode"].clone();
                let res = apply_settings_patch(&s.store, &mut s.settings, &patch).map(|_| ());
                (labels, mode, res)
            });
            for l in labels {
                if l != label {
                    send(&app, &l, "overlay:mode", sanitized_mode.clone());
                }
            }
            write_res?;
            ok(Value::Null)
        }
        "overlay:close" => {
            end_session(&app);
            record_result(&app, "drag", &a)?;
            ok(Value::Null)
        }
        "overlay:create-box" => {
            end_session(&app);
            if let Some(r) = R::from_json(&a["rect"]) {
                create_box(&app, r);
            }
            ok(Value::Null)
        }

        // boxes
        "box:set-rect" => {
            let changed = with(&app, |s| {
                let id = box_id(s, &label)?;
                let b = s.boxes.get_mut(&id)?;
                let k = if b.scale.is_finite() && b.scale > 0.0 { b.scale } else { 1.0 };
                let f = |key: &str| a.get(key).and_then(|v| v.as_f64()).map(|v| (v * k).round() as i32);
                b.rect = R { x: f("x")?, y: f("y")?, w: f("w")?, h: f("h")? }.norm();
                Some(())
            });
            if changed.is_some() {
                layout_box(&app, &label);
            }
            ok(Value::Null)
        }
        "box:bar-size" => {
            let changed = with(&app, |s| {
                let id = box_id(s, &label)?;
                let b = s.boxes.get_mut(&id)?;
                let size = (a["w"].as_f64()?.ceil().clamp(1.0, 4000.0), a["h"].as_f64()?.ceil().clamp(1.0, 4000.0));
                if size == b.bar {
                    return None;
                }
                b.bar = size;
                Some(())
            });
            if changed.is_some() {
                layout_box(&app, &label);
            }
            ok(Value::Null)
        }
        "box:hits" => {
            with(&app, |s| {
                if let Some(id) = box_id(s, &label) {
                    s.boxes.get_mut(&id).unwrap().hits = a
                        .as_array()
                        .map(|rs| rs.iter().filter_map(|r| Some([r["x"].as_f64()?, r["y"].as_f64()?, r["w"].as_f64()?, r["h"].as_f64()?])).collect())
                        .unwrap_or_default();
                }
            });
            ok(Value::Null)
        }
        "box:drag" => {
            with(&app, |s| {
                if let Some(id) = box_id(s, &label) {
                    s.boxes.get_mut(&id).unwrap().drag = a.as_bool().unwrap_or(false);
                }
            });
            ok(Value::Null)
        }
        "box:state" => {
            with(&app, |s| {
                if let Some(id) = box_id(s, &label) {
                    let b = s.boxes.get_mut(&id).unwrap();
                    b.paused = a["paused"].as_bool().unwrap_or(false);
                    b.colors = a["colors"].as_array().map(|c| c.iter().take(16).cloned().collect()).unwrap_or_default();
                }
            });
            push_tray_state(&app);
            ok(Value::Null)
        }
        "box:pin" => {
            let _ = window.set_always_on_top(a.as_bool().unwrap_or(true));
            ok(Value::Null)
        }
        "box:history" => {
            if with(&app, |s| box_id(s, &label).is_some()) {
                add_history(&app, "box", &a["colors"], a["size"].clone())?;
            }
            ok(Value::Null)
        }
        "box:close" => {
            let _ = window.destroy();
            ok(Value::Null)
        }

        // tray
        "tray:size" => {
            let h = a.as_f64().unwrap_or(480.0).ceil().clamp(200.0, 760.0);
            let _ = window.set_size(LogicalSize::new(340.0, h));
            position_tray(&app);
            ok(Value::Null)
        }
        "tray:action" => {
            let action = a["action"].as_str().unwrap_or("");
            match action {
                "drag" | "box" => {
                    hide_tray(&app);
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    start_session(app.clone(), Some(action.to_string())).await;
                }
                "reextract" => reextract(&app),
                "settings" => {
                    show_settings(&app);
                }
                "library" => {
                    show_library(&app, None);
                }
                "quit" => app.exit(0),
                "boxPause" | "boxClose" => {
                    let id = a["id"].as_u64().unwrap_or(0) as u32;
                    if let Some(l) = with(&app, |s| s.boxes.get(&id).map(|b| b.label.clone())) {
                        send(&app, &l, "box:command", json!(if action == "boxClose" { "close" } else { "toggle-pause" }));
                    }
                }
                _ => {}
            }
            ok(Value::Null)
        }
        "reextract:done" => {
            let n = a["colors"].as_array().map(|c| c.len()).unwrap_or(0);
            if n == 0 {
                notify(&app, t(&app, "notify.captureFailed"));
                ok(Value::Null)
            } else {
                let clip_res = match a["text"].as_str() {
                    Some(text) => write_text(&app, text).await,
                    None => Ok(()),
                };
                let hist_res = add_history(&app, "reextract", &a["colors"], a["size"].clone());
                if let Err(e) = &clip_res {
                    eprintln!("[reextract] clipboard write failed: {e}");
                } else {
                    notify(&app, tv(&app, "notify.reextracted", &[("n", n.to_string())]));
                }
                clip_res?;
                hist_res?;
                ok(Value::Null)
            }
        }
        "hotkeys:suspend" => {
            let _ = app.global_shortcut().unregister_all();
            ok(Value::Null)
        }
        "hotkeys:resume" => {
            register_hotkeys(&app);
            ok(Value::Null)
        }
        "smoke:put" => {
            with(&app, |s| {
                if s.smoke.is_some() {
                    if let Some(k) = a["key"].as_str() {
                        s.smoke_vals.insert(k.to_string(), a["value"].clone());
                    }
                }
            });
            ok(Value::Null)
        }
        _ => Err(format!("unknown channel: {channel}")),
    }
}

fn set_settings(app: &AppHandle, patch: Value) -> Result<Value, String> {
    let has_hotkeys = patch.get("hotkeys").is_some();
    let res = with(app, |s| apply_settings_patch(&s.store, &mut s.settings, &patch));
    let (prev, next) = match res {
        Ok(pair) => pair,
        Err(e) => {
            // If settings recording suspended global shortcuts, restore the active bindings even on save failure.
            if has_hotkeys {
                register_hotkeys(app);
            }
            return Err(e);
        }
    };
    if next["language"] != prev["language"] {
        let payload = with(app, |s| {
            s.i18n.set(next["language"].as_str().unwrap_or("system"));
            s.i18n.payload()
        });
        broadcast(app, "i18n:changed", payload);
        refresh_tray_menu(app);
        if let Some(w) = app.get_webview_window("settings") {
            let _ = w.set_title(&t(app, "settings.title"));
        }
        if let Some(w) = app.get_webview_window("library") {
            let _ = w.set_title(&t(app, "library.title"));
        }
    }
    if has_hotkeys {
        register_hotkeys(app);
    }
    if next["launchAtStartup"] != prev["launchAtStartup"] {
        apply_login_item(app, next["launchAtStartup"].as_bool().unwrap_or(false));
    }
    broadcast(app, "settings:changed", next.clone());
    push_tray_state(app);
    Ok(json!({ "settings": next, "hotkeyStatus": with(app, |s| s.hotkey_status.clone()) }))
}

fn safe_export_name(raw: &str) -> String {
    Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .unwrap_or("palette")
        .to_string()
}

/// The renderer builds the file contents; Rust asks where to save and writes them.
async fn export(app: &AppHandle, window: &WebviewWindow, a: Value) -> Result<Value, String> {
    let format = a["format"].as_str().unwrap_or("").to_string();
    let ext = a["ext"].as_str().unwrap_or("txt").to_string();
    let file_name = safe_export_name(a["fileName"].as_str().unwrap_or("palette"));
    let data: Vec<u8> = if let Some(text) = a["text"].as_str() {
        text.as_bytes().to_vec()
    } else if let Some(bytes) = a["bytes"].as_array() {
        bytes.iter().map(|b| b.as_u64().unwrap_or(0) as u8).collect()
    } else {
        return Ok(json!({ "ok": false }));
    };
    // Smoke runs write straight into the smoke folder unless the real dialog is being tested.
    if let Some(dir) = with(app, |s| s.smoke.clone()) {
        if std::env::var_os("SNAPETTE_SMOKE_DIALOG").is_none() {
            let path = dir.join("export").join(&file_name);
            std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
            std::fs::write(&path, data).map_err(|e| e.to_string())?;
            return Ok(json!({ "ok": true, "filePath": path.to_string_lossy() }));
        }
    }
    let was_top = window.is_always_on_top().unwrap_or(false);
    if was_top {
        let _ = window.set_always_on_top(false);
    }
    let title = t(app, "export.title");
    let filter_label = t(app, &format!("export.fmt.{format}"));
    let docs = app.path().document_dir().ok();
    let app_dlg = app.clone();
    let win_dlg = window.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut dlg = app_dlg
            .dialog()
            .file()
            .set_parent(&win_dlg)
            .set_title(title)
            .set_file_name(&file_name)
            .add_filter(filter_label, &[ext.as_str()]);
        if let Some(docs) = docs {
            dlg = dlg.set_directory(docs);
        }
        dlg.blocking_save_file()
    })
    .await
    .map_err(|e| format!("export dialog failed: {e}"))?;
    if was_top {
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
    }
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(json!({ "ok": false })) };
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "filePath": path.to_string_lossy() }))
}

/// Text to the clipboard, retrying while another app holds it open.
async fn write_text(app: &AppHandle, text: &str) -> Result<(), String> {
    let mut last = String::new();
    for i in 0..8 {
        match app.clipboard().write_text(text.to_string()) {
            Ok(()) => return Ok(()),
            Err(e) => last = e.to_string(),
        }
        if i + 1 < 8 {
            tokio::time::sleep(Duration::from_millis(40 + i * 20)).await;
        }
    }
    Err(last)
}

fn validate_rgba_dimensions(w: u32, h: u32, byte_len: usize) -> Result<(), String> {
    if w == 0 || h == 0 {
        return Err("empty image".into());
    }
    let expected = (w as usize)
        .checked_mul(h as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "image dimensions overflow".to_string())?;
    if byte_len != expected {
        return Err("size mismatch".into());
    }
    Ok(())
}

/// RGBA image from the renderer (raw body, size in headers) -> clipboard (off the main thread).
#[tauri::command]
async fn clipboard_image(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u32>().ok());
    let (w, h) = (header("x-width").ok_or("width")?, header("x-height").ok_or("height")?);
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("expected raw body".into()) };
    validate_rgba_dimensions(w, h, bytes.len())?;
    let owned = bytes.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        // The clipboard is shared with every other app; when one holds it open the write fails
        // (e.g. os error 1418), so retry briefly without blocking the UI thread.
        let img = Image::new_owned(owned, w, h);
        let mut last = String::new();
        for i in 0..8 {
            match app.clipboard().write_image(&img) {
                Ok(()) => return Ok(()),
                Err(e) => last = e.to_string(),
            }
            if i + 1 < 8 {
                std::thread::sleep(Duration::from_millis(40 + i * 20));
            }
        }
        Err(last)
    })
    .await
    .map_err(|e| format!("clipboard image task failed: {e}"))?
}

fn take_overlay_image(images: &mut HashMap<String, (u64, Vec<u8>)>, label: &str, token: u64) -> Result<Vec<u8>, String> {
    if images.get(label).is_some_and(|(tk, _)| *tk == token) {
        Ok(images.remove(label).unwrap().1)
    } else {
        Err("no image".into())
    }
}

#[tauri::command]
fn overlay_image(app: AppHandle, window: WebviewWindow, token: u64) -> Result<tauri::ipc::Response, String> {
    let label = window.label().to_string();
    with(&app, |s| take_overlay_image(&mut s.images, &label, token).map(tauri::ipc::Response::new))
}

#[tauri::command]
async fn box_capture(app: AppHandle, window: WebviewWindow, max: u32) -> Result<tauri::ipc::Response, String> {
    let label = window.label().to_string();
    let r = with(&app, |s| box_id(s, &label).map(|id| s.boxes[&id].rect)).ok_or("no box")?;
    let shot = tauri::async_runtime::spawn_blocking(move || capture::capture(r.x, r.y, r.w, r.h, max))
        .await
        .map_err(|e| format!("capture task failed: {e}"))??;
    Ok(tauri::ipc::Response::new(shot.into_framed()))
}

#[tauri::command]
async fn region_capture(app: AppHandle, max: u32) -> Result<tauri::ipc::Response, String> {
    let r = with(&app, |s| s.last_region).ok_or("no region")?;
    let shot = tauri::async_runtime::spawn_blocking(move || capture::capture(r.x, r.y, r.w, r.h, max))
        .await
        .map_err(|e| format!("capture task failed: {e}"))??;
    Ok(tauri::ipc::Response::new(shot.into_framed()))
}

// ------------------------------------------------------------------ lifecycle

fn cli_arg(name: &str) -> Option<String> {
    let prefix = format!("--{name}=");
    std::env::args().find_map(|a| a.strip_prefix(&prefix).map(String::from))
}

fn main() {
    let smoke = cli_arg("smoke").map(|p| std::env::current_dir().map(|d| d.join(&p)).unwrap_or_else(|_| PathBuf::from(p)));
    let smoke_monitor_idx = cli_arg("smoke-monitor").and_then(|v| v.parse::<usize>().ok());
    let lang = cli_arg("lang");

    let mut builder = tauri::Builder::default();
    if smoke.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_tray(app)));
    }
    let app = builder
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, sc, ev| {
                    if ev.state() == ShortcutState::Pressed {
                        if let Some(action) = with(app, |s| s.hotkey_map.iter().find(|(id, _)| *id == sc.id()).map(|x| x.1.clone())) {
                            run_action(app, &action);
                        }
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .invoke_handler(tauri::generate_handler![ipc, overlay_image, box_capture, region_capture, clipboard_image])
        .on_window_event(|window, ev| {
            let app = window.app_handle();
            let label = window.label().to_string();
            match ev {
                WindowEvent::Focused(false) if label == "tray" && !is_smoke(app) => {
                    let _ = window.hide();
                    with(app, |s| s.tray_hidden_at = Some(Instant::now()));
                }
                WindowEvent::CloseRequested { api, .. } if label == "tray" => {
                    api.prevent_close();
                    let _ = window.hide();
                    with(app, |s| s.tray_hidden_at = Some(Instant::now()));
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let is_overlay = with(app, |s| s.overlays.values().any(|l| l == &label));
                    if is_overlay {
                        api.prevent_close();
                        end_session(app);
                    }
                }
                WindowEvent::Destroyed => {
                    let (was_box, was_session_overlay) = with(app, |s| {
                        s.ready.remove(&label);
                        s.queue.remove(&label);
                        s.overlay_ready.remove(&label);
                        s.images.remove(&label);
                        s.overlays.retain(|_, l| *l != label);
                        let was_session_overlay = s.session.as_ref().is_some_and(|sess| sess.labels.iter().any(|l| l == &label));
                        let was_box = match box_id(s, &label) {
                            Some(id) => {
                                let removed = s.boxes.remove(&id).is_some();
                                if s.boxes.is_empty() {
                                    s.click_through.set_active(false);
                                }
                                removed
                            }
                            None => false,
                        };
                        (was_box, was_session_overlay)
                    });
                    if was_session_overlay {
                        end_session(app);
                    }
                    if was_box {
                        push_tray_state(app);
                    }
                    if label == "settings" {
                        register_hotkeys(app);
                    }
                }
                _ => {}
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            let dir = match &smoke {
                Some(p) => p.join("userdata"),
                None => app.path().data_dir()?.join("Snapette"),
            };
            let store = store::Store::new(dir);
            let mut settings = store.load_settings();
            if let Some(l) = &lang {
                settings["language"] = json!(l);
            }
            let saved = store.load_state();
            let (library, library_unavailable, library_notice) = match store.load_library() {
                store::LibraryLoad::Ready { library, status } => {
                    let notice = match status {
                        store::LibraryStatus::Ok => None,
                        store::LibraryStatus::Recovered => Some("library.recovered"),
                        store::LibraryStatus::Damaged => Some("library.damaged"),
                    };
                    (library, None, notice)
                }
                store::LibraryLoad::Unavailable(err) => {
                    eprintln!("[store] library.json unavailable on startup: {err}");
                    (library::Library::default(), Some(err), Some("library.unavailable"))
                }
            };
            let click_through = Arc::new(ClickThroughSignal::default());
            let st = St {
                i18n: i18n::I18n::new(settings["language"].as_str().unwrap_or("system")),
                history: store.load_history(),
                library,
                library_unavailable,
                last_region: R::from_json(&saved["lastRegion"]),
                settings,
                store,
                hotkey_status: json!({}),
                hotkey_map: vec![],
                ready: HashSet::new(),
                queue: HashMap::new(),
                session_seq: 0,
                session: None,
                overlay_ready: HashSet::new(),
                images: HashMap::new(),
                overlays: HashMap::new(),
                seq: 0,
                boxes: BTreeMap::new(),
                click_through: click_through.clone(),
                tray_anchor: None,
                tray_hidden_at: None,
                smoke: smoke.clone(),
                smoke_monitor_idx,
                smoke_vals: HashMap::new(),
            };
            app.manage(Shared(Mutex::new(st)));

            create_tray(&handle)?;
            ensure_tray_window(&handle);
            for m in session_monitors(&handle) {
                ensure_overlay(&handle, &m);
            }
            let status = register_hotkeys(&handle);
            let saved_autostart = with(&handle, |s| s.settings["launchAtStartup"] == true);
            sync_login_item(&handle);
            if saved_autostart && with(&handle, |s| s.settings["launchAtStartup"] == true) {
                apply_login_item(&handle, true);
            }
            spawn_click_through(handle.clone(), click_through);

            if smoke.is_some() {
                tauri::async_runtime::spawn(smoke::run(handle));
                return Ok(());
            }
            if let Some(key) = library_notice {
                notify(&handle, t(&handle, key));
            }
            let hk = with(&handle, |s| s.settings["hotkeys"].clone());
            for (k, ok) in status.as_object().cloned().unwrap_or_default() {
                if ok == json!(false) {
                    let acc = accel_label(hk[&k].as_str().unwrap_or(""));
                    notify(&handle, tv(&handle, "notify.hotkeyFailed", &[("hotkey", acc)]));
                }
            }
            if saved["welcomed"] != json!(true) {
                if let Err(e) = with(&handle, |s| s.store.patch_state(json!({ "welcomed": true }))) {
                    eprintln!("[store] failed to save welcomed state: {e}");
                }
                let acc = accel_label(hk["drag"].as_str().unwrap_or(""));
                notify(&handle, tv(&handle, "notify.running", &[("hotkey", acc)]));
                show_tray(&handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start Snapette");

    app.run(|app, ev| match ev {
        // Keep running in the tray when every window is closed; app.exit(code) still quits.
        RunEvent::ExitRequested { api, code: None, .. } => {
            api.prevent_exit();
        }
        RunEvent::Exit => {
            with(app, |s| s.click_through.shutdown());
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unwritable_store(tag: &str) -> (PathBuf, store::Store) {
        let p = std::env::temp_dir().join(format!("snapette-main-unwritable-{tag}-{}", library::new_id()));
        std::fs::write(&p, b"file-blocks-dir").unwrap();
        (p.clone(), store::Store::new(p))
    }

    fn writable_store(tag: &str) -> (PathBuf, store::Store) {
        let p = std::env::temp_dir().join(format!("snapette-main-test-{tag}-{}", library::new_id()));
        (p.clone(), store::Store::new(p))
    }

    #[test]
    fn rgba_dimension_validation_blocks_zero_overflow_and_mismatch() {
        assert!(validate_rgba_dimensions(0, 10, 0).is_err());
        assert!(validate_rgba_dimensions(10, 0, 0).is_err());
        // 65536 * 16384 * 4 would wrap to 0 in u32 arithmetic.
        assert!(validate_rgba_dimensions(65536, 16384, 0).is_err());
        assert!(validate_rgba_dimensions(u32::MAX, u32::MAX, 0).is_err());
        assert!(validate_rgba_dimensions(2, 2, 12).is_err());
        assert!(validate_rgba_dimensions(2, 2, 16).is_ok());
    }

    #[test]
    fn persistence_failures_roll_back_settings_library_history_and_region() {
        let (bad_path, bad_store) = unwritable_store("rollback");

        let mut settings = store::defaults();
        let before_settings = settings.clone();
        assert!(apply_settings_patch(&bad_store, &mut settings, &json!({ "colorCount": 9 })).is_err());
        assert_eq!(settings, before_settings, "settings must not mutate when save fails");

        let mut lib = library::Library::default();
        assert!(apply_library_op(&bad_store, &mut lib, "addProject", &json!({ "name": "Brand" })).is_err());
        assert!(lib.projects.is_empty(), "library must not mutate when save fails");

        let mut history = vec![json!({ "id": "old", "colors": [{ "hex": "#112233", "share": 100 }] })];
        let before_history = history.clone();
        assert!(apply_history_add(&bad_store, &mut history, "drag", &json!([{ "hex": "#AABBCC", "share": 100 }]), json!([10, 10])).is_err());
        assert_eq!(history, before_history, "history add must not mutate when save fails");
        assert!(apply_history_clear(&bad_store, &mut history).is_err());
        assert_eq!(history, before_history, "history clear must not mutate when save fails");

        let mut last_region = None;
        assert!(apply_last_region(&bad_store, &mut last_region, R { x: 1, y: 2, w: 30, h: 40 }).is_err());
        assert_eq!(last_region, None, "last_region must not mutate when state save fails");

        let _ = std::fs::remove_file(&bad_path);
    }

    #[test]
    fn persistence_success_commits_and_validates_history_hex() {
        let (dir, ok_store) = writable_store("commit");

        let mut history = vec![];
        let changed = apply_history_add(
            &ok_store,
            &mut history,
            "drag",
            &json!([{ "hex": "bad;css", "share": 50 }, { "hex": "#1b2a4a", "share": 150 }]),
            json!([100, 50]),
        )
        .unwrap();
        assert!(changed);
        assert_eq!(history.len(), 1);
        assert_eq!(history[0]["colors"], json!([{ "hex": "#1B2A4A", "share": 100 }]));
        assert_eq!(ok_store.load_history().len(), 1);

        apply_history_clear(&ok_store, &mut history).unwrap();
        assert!(history.is_empty());
        assert!(ok_store.load_history().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn overlay_image_stale_token_does_not_evict_current_session() {
        let mut images = HashMap::new();
        images.insert("overlay-1".to_string(), (2, vec![1, 2, 3, 4]));
        assert!(take_overlay_image(&mut images, "overlay-1", 1).is_err());
        assert_eq!(take_overlay_image(&mut images, "overlay-1", 2).unwrap(), vec![1, 2, 3, 4]);
        assert!(take_overlay_image(&mut images, "overlay-1", 2).is_err());
    }

    #[test]
    fn rect_json_and_export_filename_validation() {
        assert_eq!(R::from_json(&json!({ "x": 10, "y": 20, "w": 0, "h": 50 })), None);
        assert_eq!(R::from_json(&json!({ "x": 10, "y": 20, "w": -5, "h": 50 })), None);
        assert_eq!(R::from_json(&json!({ "x": 10.4, "y": 20.6, "w": 30, "h": 40 })), Some(R { x: 10, y: 21, w: 30, h: 40 }));
        assert_eq!(safe_export_name("../../evil.css"), "evil.css");
        assert_eq!(safe_export_name("palette.aco"), "palette.aco");
        assert_eq!(safe_export_name(".."), "palette");
    }

    #[test]
    fn click_through_signal_parks_wakes_and_shuts_down_cleanly() {
        let sig = Arc::new(ClickThroughSignal::default());
        let worker_sig = sig.clone();
        let handle = std::thread::spawn(move || {
            let mut ticks = 0u32;
            while worker_sig.wait_active() {
                ticks += 1;
                if !worker_sig.wait_tick(Duration::from_secs(5)) {
                    break;
                }
            }
            ticks
        });
        std::thread::sleep(Duration::from_millis(20));
        sig.set_active(true);
        std::thread::sleep(Duration::from_millis(20));
        sig.shutdown();
        let ticks = handle.join().expect("click-through thread should exit on shutdown");
        assert!(ticks >= 1);
    }

    #[test]
    fn shortcut_parsing_covers_defaults_and_settings_keys() {
        for acc in ["CommandOrControl+Shift+C", "CommandOrControl+Shift+B", "CommandOrControl+Shift+R", "Alt+Shift+F1", "CommandOrControl+Space", "CommandOrControl+Up"] {
            assert!(acc.parse::<Shortcut>().is_ok(), "expected shortcut to parse: {acc}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn ensure_library_reloads_and_unblocks_after_unlock() {
        use std::os::windows::fs::OpenOptionsExt;
        let (dir, st) = writable_store("ensure-lib");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("library.json");
        let raw = serde_json::to_string_pretty(&json!({
            "projects": [],
            "palettes": [{ "id": "p1", "name": "Saved", "projectId": null, "colors": [{ "hex": "#112233", "share": 100 }], "source": "drag", "size": null, "createdAt": 1 }]
        }))
        .unwrap();
        std::fs::write(&path, &raw).unwrap();

        let lock = std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&path).unwrap();
        let (mut lib, mut unavailable) = match st.load_library() {
            store::LibraryLoad::Unavailable(e) => (library::Library::default(), Some(e)),
            store::LibraryLoad::Ready { .. } => panic!("expected Unavailable while locked"),
        };
        assert_eq!(ensure_library_in_state(&st, &mut lib, &mut unavailable).unwrap_err(), "library.unavailable");
        assert!(apply_library_op(&st, &mut lib, "addProject", &json!({ "name": "Nope" })).is_err());

        drop(lock);
        let reloaded = ensure_library_in_state(&st, &mut lib, &mut unavailable).unwrap();
        assert_eq!(reloaded, Some(store::LibraryStatus::Ok));
        assert!(unavailable.is_none());
        assert_eq!(lib.palettes.len(), 1);
        assert_eq!(lib.palettes[0].name, "Saved");
        assert!(apply_library_op(&st, &mut lib, "addProject", &json!({ "name": "Brand" })).is_ok());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_pending_auto_handles_snapshot_close_race_manual_reselect_and_multi_monitor() {
        let (dir, st) = writable_store("auto-copy");
        let mut history = vec![];
        let c1 = json!([{ "hex": "#112233", "share": 100 }]);
        let c2 = json!([{ "hex": "#445566", "share": 100 }]);
        let c3 = json!([{ "hex": "#778899", "share": 100 }]);

        // 1. Multi-monitor session (2 labels) + multiple auto-copies keep only the latest snapshot on Alt+F4 / session end.
        let mut session = Some(Session {
            token: 10,
            labels: vec!["overlay-1".into(), "overlay-2".into()],
            mode: "drag".into(),
            pending_auto: None,
        });
        assert!(record_auto_copy_in_session(&mut session, 10, c1.clone(), json!([100, 100])).is_none());
        assert!(record_auto_copy_in_session(&mut session, 10, c2.clone(), json!([200, 100])).is_none());
        let closed = session.take().unwrap();
        let rec = closed.pending_auto.expect("pending_auto survives session close");
        assert_eq!(rec.colors, c2);
        apply_history_add(&st, &mut history, "drag", &rec.colors, rec.size).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0]["colors"][0]["hex"], "#445566");

        // 2. Manual copy clears pending_auto, but a subsequent re-select auto-copy in the same session re-arms it.
        let mut session = Some(Session { token: 11, labels: vec!["overlay-1".into()], mode: "drag".into(), pending_auto: None });
        assert!(record_auto_copy_in_session(&mut session, 11, c1.clone(), json!([10, 10])).is_none());
        clear_pending_auto(&mut session);
        assert!(session.as_ref().unwrap().pending_auto.is_none());
        assert!(record_auto_copy_in_session(&mut session, 11, c3.clone(), json!([30, 30])).is_none());
        let rec = session.take().unwrap().pending_auto.expect("re-select after manual copy re-arms pending_auto");
        assert_eq!(rec.colors, c3);

        // 3. Auto-copy completes AFTER Esc closed the session -> returns immediate record so history is not lost.
        let mut session: Option<Session> = None;
        let immediate = record_auto_copy_in_session(&mut session, 12, c1.clone(), json!([50, 50]))
            .expect("closed session yields immediate record");
        apply_history_add(&st, &mut history, "drag", &immediate.colors, immediate.size).unwrap();
        assert_eq!(history[0]["colors"][0]["hex"], "#112233");

        // 4. Token 0 is ignored.
        assert!(record_auto_copy_in_session(&mut session, 0, c1, json!([1, 1])).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
