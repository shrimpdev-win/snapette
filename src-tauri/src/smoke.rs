//! `--smoke=<dir> [--lang=xx]`: drives the real windows end to end on a synthetic screen image,
//! saves screenshots and a report.json, then exits. Data goes to <dir>/userdata.

use crate::{capture, create_box, end_session, show_library, show_settings, show_tray, start_session, with, R};
use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;

async fn wait(ms: u64) {
    tokio::time::sleep(Duration::from_millis(ms)).await;
}

fn eval(app: &AppHandle, label: &str, js: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.eval(js);
    }
}

/// Evaluate `expr` in the page and wait for its (JSON) value.
async fn get(app: &AppHandle, label: &str, expr: &str) -> Value {
    let key = format!("k{}", crate::library::new_id());
    let js = format!(
        "Promise.resolve().then(() => ({expr})).then(v => window.api.send('smoke:put', {{ key: '{key}', value: v === undefined ? null : v }}), e => window.api.send('smoke:put', {{ key: '{key}', value: {{ error: String(e) }} }}))"
    );
    eval(app, label, &js);
    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline {
        if let Some(v) = with(app, |s| s.smoke_vals.remove(&key)) {
            return v;
        }
        wait(20).await;
    }
    json!({ "error": "timeout" })
}

/// Screenshot of a window's on-screen area.
fn shot(app: &AppHandle, label: &str, name: &str) {
    let Some(w) = app.get_webview_window(label) else { return };
    let (Ok(p), Ok(s)) = (w.outer_position(), w.outer_size()) else { return };
    let dir = with(app, |st| st.smoke.clone()).unwrap();
    if let Ok(img) = capture::capture(p.x, p.y, s.width as i32, s.height as i32, 0) {
        let _ = std::fs::write(dir.join(format!("{name}.png")), capture::png(&img));
    }
}

fn clipboard(app: &AppHandle) -> Value {
    json!(app.clipboard().read_text().unwrap_or_default())
}

pub async fn run(app: AppHandle) {
    let out = with(&app, |s| s.smoke.clone()).unwrap();
    let _ = std::fs::create_dir_all(&out);
    let mut report = Map::new();
    report.insert("lang".into(), json!(with(&app, |s| s.i18n.current.clone())));
    report.insert("runtime".into(), json!(format!("Tauri {}", tauri::VERSION)));
    wait(1500).await; // let the preloaded windows finish loading

    let result: Result<(), String> = async {
        start_session(app.clone(), Some("drag".into())).await;
        wait(700).await;
        let ow = with(&app, |s| s.session.as_ref().and_then(|x| x.labels.first().cloned())).ok_or("no overlay")?;
        shot(&app, &ow, "1-idle");
        let size = get(&app, &ow, "[innerWidth, innerHeight]").await;
        let (w, h) = (size[0].as_f64().unwrap_or(1280.0), size[1].as_f64().unwrap_or(720.0));
        eval(&app, &ow, &format!("window.__test.drag({}, {}, {}, {})", (w * 0.1).round(), (h * 0.15).round(), (w * 0.6).round(), (h * 0.45).round()));
        wait(400).await;
        shot(&app, &ow, "2-dragging");
        let hist0 = with(&app, |s| s.history.len());
        // Wait for the worker, then release the same selection in the same event turn.
        let live = get(&app, &ow, r#"(async () => {
            const deadline = performance.now() + 3000;
            while (!window.__test.colors().length && performance.now() < deadline)
                await new Promise(resolve => setTimeout(resolve, 25));
            const preview = window.__test.colors();
            window.__test.finish();
            return preview;
        })()"#).await;
        wait(600).await;
        shot(&app, &ow, "3-result");
        let colors = get(&app, &ow, "window.__test.colors()").await;
        report.insert("colors".into(), colors.clone());
        report.insert("previewEqualsResult".into(), json!(live == colors));
        if !colors.as_array().is_some_and(|c| !c.is_empty()) || live != colors {
            report.insert("preview".into(), live);
            return Err("drag preview and final palette must match and contain colors".into());
        }
        report.insert("clipboard".into(), clipboard(&app));
        eval(&app, &ow, "window.__test.setMerge(0)");
        wait(300).await;
        report.insert("merge0".into(), get(&app, &ow, "[document.querySelector('#mDelta').textContent, window.__test.colors().length]").await);
        eval(&app, &ow, "window.__test.setMerge(10)");
        wait(300).await;
        report.insert("merge10".into(), get(&app, &ow, "[document.querySelector('#mDelta').textContent, window.__test.colors().length]").await);
        report.insert("mergeSetting".into(), with(&app, |s| s.settings["mergeDelta"].clone()));
        // auto copy alone must not write history
        report.insert("historyAfterCapture".into(), json!(with(&app, |s| s.history.len()) - hist0));
        eval(&app, &ow, "window.__test.toggle(1); window.__test.toggle(3)");
        wait(300).await;
        shot(&app, &ow, "3a-checked");
        report.insert("picked".into(), get(&app, &ow, "window.__test.picked()").await);
        // Changing the copy format must preserve which colors the user checked.
        for format in ["rgb", "hex"] {
            eval(&app, &ow, &format!("window.__test.format('{format}')"));
            wait(250).await;
            let after_format = get(&app, &ow, "window.__test.picked()").await;
            if after_format != report["picked"] {
                report.insert("pickedAfterFormat".into(), after_format);
                return Err(format!("switching to {format} reset the selected swatches"));
            }
        }
        eval(&app, &ow, "window.__test.copyAll()");
        wait(300).await;
        report.insert("pickedClipboard".into(), clipboard(&app));
        report.insert(
            "historyAfterCopy".into(),
            with(&app, |s| json!({ "added": s.history.len() - hist0, "colors": s.history.first().map(|h| h["colors"].as_array().map(|c| c.len()).unwrap_or(0)) })),
        );
        eval(&app, &ow, "window.__test.copyImage()");
        wait(600).await;
        report.insert(
            "clipboardImage".into(),
            match app.clipboard().read_image() {
                Ok(img) => json!([img.width(), img.height()]),
                Err(e) => json!(e.to_string()),
            },
        );
        eval(&app, &ow, "window.__test.toggle(1); window.__test.toggle(3)");
        wait(200).await;
        eval(&app, &ow, "window.__test.view('contrast')");
        wait(400).await;
        shot(&app, &ow, "3b-contrast");
        eval(&app, &ow, "window.__test.view('palette'); window.__test.format('tailwind'); window.__test.copyAll()");
        wait(400).await;
        report.insert("tailwindClipboard".into(), clipboard(&app));
        eval(&app, &ow, "window.__test.exportMenu()");
        wait(300).await;
        shot(&app, &ow, "3c-export-menu");
        eval(&app, &ow, "window.Widgets.closeMenu(); window.__test.format('hex')");
        wait(200).await;
        // Click menu items the way a mouse does (pointerdown, then click) — .aco and image copy.
        let press = |label: &str| format!(
            "(() => {{ window.__test.exportMenu(); const b = [...document.querySelectorAll('.dd-item')].find(x => x.textContent.includes({label:?})); if (!b) return 'no item'; b.dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true }})); b.dispatchEvent(new PointerEvent('pointerup', {{ bubbles: true }})); b.click(); return 'clicked'; }})()"
        );
        let aco_label = crate::t(&app, "export.fmt.aco");
        let existing_exports: std::collections::HashSet<_> = std::fs::read_dir(out.join("export"))
            .into_iter().flatten().filter_map(Result::ok).map(|e| e.path()).collect();
        report.insert("menuClickAco".into(), get(&app, &ow, &press(&aco_label)).await);
        wait(800).await;
        if std::env::var_os("SNAPETTE_SMOKE_DIALOG").is_some() {
            wait(1500).await;
            if let Some(m) = crate::smoke_monitor(&app) {
                if let Ok(img) = capture::capture(m.rect.x, m.rect.y, m.rect.w, m.rect.h, 0) {
                    let _ = std::fs::write(out.join("dialog.png"), capture::png(&img));
                }
            }
            return Err("dialog check".into());
        }
        let aco = std::fs::read_dir(out.join("export")).ok().and_then(|d| d.filter_map(Result::ok)
            .find(|e| e.path().extension().is_some_and(|x| x == "aco") && !existing_exports.contains(&e.path())))
            .and_then(|e| e.metadata().ok()).map(|m| m.len());
        report.insert("acoBytes".into(), json!(aco));
        let _ = app.clipboard().write_text("-".to_string());
        let img_label = crate::t(&app, "export.copyImage");
        eval(&app, &ow, "window.__errs = []; const ce = console.error; console.error = (...a) => { window.__errs.push(a.map(String).join(' ')); ce(...a); }; window.addEventListener('unhandledrejection', e => window.__errs.push('rej ' + e.reason));");
        report.insert("menuClickImage".into(), get(&app, &ow, &press(&img_label)).await);
        wait(800).await;
        report.insert("menuErrs".into(), get(&app, &ow, "window.__errs").await);
        wait(800).await;
        report.insert("menuToast".into(), get(&app, &ow, "document.querySelector('#toastText').textContent").await);
        report.insert("menuImage".into(), match app.clipboard().read_image() { Ok(i) => json!([i.width(), i.height()]), Err(e) => json!(e.to_string()) });
        eval(&app, &ow, "window.__test.exportMenu()");
        wait(300).await;
        shot(&app, &ow, "3e-action-menu");
        eval(&app, &ow, "window.Widgets.closeMenu()");
        wait(200).await;

        let formats = get(&app, &ow, "window.Formats.EXPORTS.map(f => f.id)").await;
        let mut exports = Map::new();
        for (index, format) in formats.as_array().filter(|a| !a.is_empty()).ok_or("missing export formats")?.iter().enumerate() {
            let id = format.as_str().ok_or("invalid export format")?;
            let saved = get(&app, &ow, &format!(r#"(async () => {{
                let result;
                const colors = window.Widgets.fromStored(window.__test.colors());
                const items = window.Widgets.fileExportItems(colors, 'smoke-{id}', r => {{ result = r; }});
                await items[{index}].onClick();
                return result;
            }})()"#)).await;
            let path = saved["filePath"].as_str().ok_or_else(|| format!("could not export {id}: {saved}"))?;
            let bytes = std::fs::read(path).map_err(|e| format!("{id}: {e}"))?;
            if bytes.is_empty() { return Err(format!("empty {id} export")); }
            if id == "png" {
                let mut reader = png::Decoder::new(bytes.as_slice()).read_info().map_err(|e| e.to_string())?;
                let mut pixels = vec![0; reader.output_buffer_size()];
                let frame = reader.next_frame(&mut pixels).map_err(|e| e.to_string())?;
                report.insert("pngSize".into(), json!([frame.width, frame.height]));
            }
            exports.insert(id.to_string(), json!(bytes.len()));
        }
        report.insert("exportBytes".into(), json!(exports));

        // Save through the overlay's keyboard shortcut and project selector.
        let project = get(&app, &ow, "window.api.invoke('library:op', 'addProject', { name: 'Brand site' })").await;
        let project_id = project["id"].as_str().ok_or("could not create a project")?;
        let submitted = get(&app, &ow, &format!(r#"(async () => {{
            document.body.dispatchEvent(new KeyboardEvent('keydown', {{ key: 's', bubbles: true }}));
            const deadline = performance.now() + 2500;
            while (!document.querySelector('.md-in') && performance.now() < deadline)
                await new Promise(resolve => setTimeout(resolve, 25));
            const dialog = document.querySelector('.md-wrap');
            if (!dialog) return false;
            dialog.querySelector('.md-in').value = 'Hero banner';
            dialog.querySelector('.md-sel').value = {id};
            dialog.querySelector('.md-ok').click();
            return true;
        }})()"#, id = json!(project_id))).await;
        if submitted != true { return Err("could not submit the overlay save dialog".into()); }
        let deadline = Instant::now() + Duration::from_secs(4);
        let hero = loop {
            if let Some(id) = with(&app, |s| s.library.palettes.iter()
                .find(|p| p.project_id.as_deref() == Some(project_id) && p.name == "Hero banner")
                .map(|p| p.id.clone())) { break id; }
            if Instant::now() >= deadline { return Err("overlay save did not add the palette to the project".into()); }
            wait(40).await;
        };
        let sunset = get(&app, &ow, "window.api.invoke('library:op', 'addPalette', { name: 'Sunset', source: 'box', size: [300, 200], colors: ['#2B1B3D', '#6B2D5C', '#E8735A', '#F6C177', '#FCEBD2'].map(hex => ({ hex, share: 20 })) })").await;
        if !sunset["id"].is_string() { return Err("could not add the second palette".into()); }

        // float the palette (closes the overlay)
        eval(&app, &ow, "window.__test.float()");
        wait(1500).await;
        let fl = app.webview_windows().keys().find(|k| k.starts_with("float-")).cloned();
        if let Some(fl) = &fl {
            report.insert("floatLayout".into(), get(&app, fl, "(() => { const r = document.querySelector('#sw i').getBoundingClientRect(); return [document.querySelector('#name').textContent, r.width, r.height, innerWidth, innerHeight]; })()").await);
            wait(500).await;
            shot(&app, fl, "3d-float");
            report.insert(
                "float".into(),
                json!({
                    "onTop": app.get_webview_window(fl).and_then(|w| w.is_always_on_top().ok()),
                    "swatches": get(&app, fl, "document.querySelectorAll('#sw i').length").await,
                    "sessionOpen": with(&app, |s| s.session.is_some()),
                }),
            );
            eval(&app, fl, "document.querySelector('#pin').click()");
            wait(300).await;
            report.insert("floatUnpinned".into(), json!(app.get_webview_window(fl).and_then(|w| w.is_always_on_top().ok())));
            if let Some(w) = app.get_webview_window(fl) {
                let _ = w.destroy();
            }
        } else {
            report.insert("float".into(), json!("missing"));
        }
        report.insert(
            "afterClose".into(),
            with(&app, |s| json!({ "sessionOpen": s.session.is_some(), "history": s.history.len(), "lastRegion": s.last_region.map(|r| r.json()) })),
        );

        // Auto-copy-only session: dragging with autoCopy on does not write immediately,
        // then records the last auto-copied palette once when the overlay closes via overlay:close.
        start_session(app.clone(), Some("drag".into())).await;
        wait(700).await;
        let ow_auto = with(&app, |s| s.session.as_ref().and_then(|x| x.labels.first().cloned())).ok_or("no overlay for auto-copy")?;
        eval(&app, &ow_auto, &format!("window.__test.drag({}, {}, {}, {}); window.__test.finish()", (w * 0.1).round(), (h * 0.82).round(), (w * 0.8).round(), (h * 0.14).round()));
        wait(700).await;
        let auto_hexes: Vec<String> = get(&app, &ow_auto, "window.__test.picked()")
            .await
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(|s| s.to_uppercase()))
            .collect();
        let top_before_close = with(&app, |s| s.history.first().and_then(|h| h["colors"].as_array()).map(|a| a.iter().filter_map(|c| c["hex"].as_str().map(String::from)).collect::<Vec<_>>()));
        eval(&app, &ow_auto, "window.__test.close()");
        wait(400).await;
        let top_after_close = with(&app, |s| s.history.first().and_then(|h| h["colors"].as_array()).map(|a| a.iter().filter_map(|c| c["hex"].as_str().map(String::from)).collect::<Vec<_>>()));
        report.insert(
            "autoCopySession".into(),
            json!({ "expected": auto_hexes, "beforeClose": top_before_close, "afterClose": top_after_close }),
        );

        // box mode from the overlay: a drag creates a live box
        start_session(app.clone(), Some("box".into())).await;
        wait(700).await;
        let ow = with(&app, |s| s.session.as_ref().and_then(|x| x.labels.first().cloned())).ok_or("no overlay")?;
        eval(&app, &ow, &format!("window.__test.drag({}, {}, 300, 200); window.__test.finish()", (w * 0.55).round(), (h * 0.3).round()));
        let deadline = Instant::now() + Duration::from_secs(8);
        while !with(&app, |s| s.boxes.values().any(|b| s.ready.contains(&b.label))) {
            if Instant::now() >= deadline { return Err("box from overlay did not become ready".into()); }
            wait(40).await;
        }
        let boxes: Vec<(String, R)> = with(&app, |s| s.boxes.values().map(|b| (b.label.clone(), b.rect)).collect());
        report.insert(
            "boxFromOverlay".into(),
            json!({ "sessionOpen": with(&app, |s| s.session.is_some()), "boxes": boxes.len(), "rect": boxes.first().map(|b| b.1.json()) }),
        );
        let (box_label, _) = boxes.first().ok_or("drag in box mode did not open a box")?;
        eval(&app, box_label, "document.querySelector('#close').click()");
        let deadline = Instant::now() + Duration::from_secs(4);
        while app.get_webview_window(box_label).is_some() || with(&app, |s| s.boxes.values().any(|b| b.label == *box_label)) {
            if Instant::now() >= deadline { return Err("close button left the box open".into()); }
            wait(40).await;
        }
        end_session(&app);
        wait(300).await;
        with(&app, |s| s.settings["lastMode"] = json!("drag"));

        show_settings(&app);
        wait(1800).await;
        shot(&app, "settings", "5-settings");
        report.insert("settingsVersion".into(), get(&app, "settings", "document.querySelector('#version').textContent").await);
        // Click every navigation link, including the short sections at the bottom.
        // Those used to clamp to the same scroll position and leave Results selected.
        let mut navigation = Vec::new();
        for (width, height) in [(820.0, 700.0), (680.0, 520.0)] {
            if let Some(w) = app.get_webview_window("settings") {
                let _ = w.set_size(tauri::LogicalSize::new(width, height));
            }
            wait(200).await;
            for id in ["general", "shortcuts", "extraction", "results", "box", "history", "about"] {
                eval(&app, "settings", &format!("document.querySelector('nav a[href=\"#{id}\"]').click()"));
                wait(800).await;
                let state = get(&app, "settings", &format!(
                    "({{ target: '{id}', height: innerHeight, active: document.querySelector('nav a.on')?.getAttribute('href'), top: document.querySelector('#{id}').getBoundingClientRect().top - document.querySelector('main').getBoundingClientRect().top }})"
                )).await;
                let reached = state["active"] == json!(format!("#{id}")) && state["top"].as_f64().is_some_and(|top| (0.0..=16.0).contains(&top));
                navigation.push(state);
                if !reached {
                    report.insert("settingsNavigation".into(), json!(navigation));
                    return Err(format!("settings navigation did not reach {id} at {width}x{height}"));
                }
                if height == 700.0 && ["box", "history", "about"].contains(&id) {
                    shot(&app, "settings", &format!("5-settings-{id}"));
                }
            }
        }
        report.insert("settingsNavigation".into(), json!(navigation));
        if let Some(w) = app.get_webview_window("settings") {
            let _ = w.destroy();
        }

        let m = crate::smoke_monitor(&app).ok_or("no monitor")?;
        let s = m.scale;
        let label = create_box(&app, R { x: m.rect.x + (300.0 * s) as i32, y: m.rect.y + (220.0 * s) as i32, w: (360.0 * s) as i32, h: (240.0 * s) as i32 })
            .ok_or("box failed")?;
        wait(3000).await;
        shot(&app, &label, "4-box");
        report.insert("boxColors".into(), with(&app, |s| json!(s.boxes.values().next().map(|b| b.colors.clone()))));
        report.insert("boxHits".into(), with(&app, |s| json!(s.boxes.values().next().map(|b| b.hits.len()))));

        show_tray(&app);
        wait(1000).await;
        shot(&app, "tray", "6-tray");
        if let Some(w) = app.get_webview_window("tray") {
            report.insert("traySize".into(), json!(w.inner_size().map(|s| [s.width, s.height]).ok()));
        }
        report.insert("history".into(), json!(with(&app, |s| s.history.len())));
        if let Some(w) = app.get_webview_window("tray") {
            let _ = w.hide();
        }
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.destroy();
        }

        show_library(&app, Some(hero.clone()));
        wait(1800).await;
        shot(&app, "library", "7-library-colors");
        eval(&app, "library", "window.__test.tab('contrast')");
        wait(400).await;
        shot(&app, "library", "8-library-contrast");
        eval(&app, "library", "window.__test.tab('harmony'); window.__test.harmony('triadic')");
        wait(400).await;
        shot(&app, "library", "9-library-harmony");
        report.insert(
            "library".into(),
            get(&app, "library", "({ selected: window.__test.state().selected, cards: document.querySelectorAll('.card').length, rows: document.querySelectorAll('.hr').length, cells: document.querySelectorAll('.cm-cell').length, hidden: document.querySelector('#pane').hidden })").await,
        );
        let persisted = with(&app, |s| s.store.read("library.json"));
        report.insert("libraryFile".into(), json!(persisted.as_ref().and_then(|v| v["palettes"].as_array())
            .is_some_and(|palettes| palettes.iter().any(|p| p["id"] == hero && p["projectId"] == project_id))));
        let picked = report["picked"].as_array().ok_or("expected selected swatches")?;
        let expected_hex = picked.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n");
        let copied = report["pickedClipboard"].as_str().unwrap_or_default().replace("\r\n", "\n");
        let is_image = |v: &Value| v[0].as_u64().unwrap_or(0) > 0 && v[1].as_u64().unwrap_or(0) > 0;
        for (passed, feature) in [
            (!picked.is_empty() && copied == expected_hex, "copy selected swatches"),
            (report["historyAfterCapture"] == 0 && report["historyAfterCopy"]["colors"] == json!(picked.len()), "copy history"),
            (report["autoCopySession"]["expected"].as_array().is_some_and(|a| !a.is_empty())
                && report["autoCopySession"]["beforeClose"] != report["autoCopySession"]["expected"]
                && report["autoCopySession"]["afterClose"] == report["autoCopySession"]["expected"], "auto-copy session history"),
            (is_image(&report["clipboardImage"]) && is_image(&report["menuImage"]), "copy palette image"),
            (report["tailwindClipboard"].as_str().is_some_and(|s| s.starts_with("@theme {")), "copy Tailwind"),
            (report["acoBytes"].as_u64().unwrap_or(0) > 0 && report["menuClickAco"] == "clicked", "export ACO"),
            (report["menuClickImage"] == "clicked" && report["menuErrs"] == json!([]), "image action menu"),
            (report["float"]["swatches"] == json!(colors.as_array().unwrap().len()) && report["float"]["onTop"] == true
                && report["floatUnpinned"] == false && report["afterClose"]["sessionOpen"] == false, "floating palette"),
            (report["boxFromOverlay"]["boxes"] == 1 && report["boxFromOverlay"]["sessionOpen"] == false
                && report["boxColors"].as_array().is_some_and(|a| !a.is_empty()), "live box"),
            (report["libraryFile"] == true && report["library"]["selected"] == hero && report["library"]["cards"].as_u64().unwrap_or(0) >= 2
                && report["library"]["rows"].as_u64().unwrap_or(0) > 0 && report["library"]["hidden"] == false, "palette library"),
        ] {
            if !passed { return Err(format!("smoke check failed: {feature}")); }
        }
        Ok(())
    }
    .await;

    let failed = result.is_err();
    if let Err(e) = result {
        report.insert("error".into(), json!(e));
    }
    let written = std::fs::write(out.join("report.json"), serde_json::to_string_pretty(&report).unwrap());
    if let Err(ref e) = written { eprintln!("[smoke] could not write report: {e}"); }
    app.exit(if failed || written.is_err() { 1 } else { 0 });
}
