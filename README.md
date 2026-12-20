<div align="center">

<img src="assets/icon.png" alt="Snapette icon" width="84" height="84" />

# Snapette

**Extract a color palette from any region of your screen — built for Windows.**

[![Download — shrimpdev.win](https://img.shields.io/badge/Download-shrimpdev.win-7C5CFF?style=for-the-badge)](https://shrimpdev.win/en/programs/snapette/)
[![Checks](https://img.shields.io/github/actions/workflow/status/shrimpdev-win/snapette/check.yml?branch=main&label=Checks&style=for-the-badge)](https://github.com/shrimpdev-win/snapette/actions/workflows/check.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-3B82F6?style=for-the-badge)](LICENSE)

[![Version 0.1.3](https://img.shields.io/badge/Version-0.1.3-22C55E?style=flat-square)](https://shrimpdev.win/en/programs/snapette/)
![Stack: Tauri 2 · Rust](https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust-1F2937?style=flat-square)
![Platform: Windows 10 / 11](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D4?style=flat-square)
![Languages: EN · KO · ZH · JA](https://img.shields.io/badge/Languages-EN%20%C2%B7%20KO%20%C2%B7%20ZH%20%C2%B7%20JA-6366F1?style=flat-square)

**[Official Website & Windows Download (shrimpdev.win)](https://shrimpdev.win/en/programs/snapette/)**

**English** | [한국어](README.ko.md)

</div>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overlay-en.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/overlay-en.png" />
    <img src="docs/screenshots/overlay-en.png" alt="Snapette drag selection overlay extracting a 5-color palette with percentages and instant copy shortcuts" width="900" />
  </picture>
</p>

Snapette is a lightweight Windows tray app built with **Tauri 2 (Rust + WebView2)**. Drag across any region of your screen—or place a live fixed box—to extract balanced color palettes, verify WCAG contrast, explore color harmonies, organize projects in a local palette library, and export straight to your design or illustration tools.

All capture, color analysis, history, and palette storage happen **100% locally on your PC**—no account, no telemetry, no cloud upload.

---

## Download and install

Download the official Windows installer (Custom WebView2 setup with automatic light/dark theme, optional Start-with-Windows and desktop shortcut) from the official website:

- **English:** https://shrimpdev.win/en/programs/snapette/
- **한국어:** https://shrimpdev.win/ko/programs/snapette/
- **中文(简体):** https://shrimpdev.win/zh/programs/snapette/
- **日本語:** https://shrimpdev.win/ja/programs/snapette/

> After launching Snapette, look for the Snapette icon in the Windows system tray (notification area near the clock), or press `Ctrl+Shift+C` right away to start capturing.

---

## Features

- **Instant Drag Selection & Single-Pixel Pick** — Drag over any area to extract 3–12 colors with coverage percentages, or click once to pick a single pixel. Drag preview and final result share the same deterministic stratified-jitter sampler (up to 40,000 pixels) and algorithm in a dedicated Web Worker, so what you preview is always what you get.
- **Live Fixed Box** — Pin a resizable capture frame anywhere on screen (`Ctrl+Shift+B`). As the image or app underneath changes, the extracted palette refreshes automatically.
- **Selective Color Copy & Floating Window** — Check/uncheck individual swatches (`Select all`, `Select none`, `Invert`) so copy, save, export, image copy, and float act only on your chosen colors. Pop out any palette into a compact always-on-top floating swatch bar (`F`)—horizontal or vertical.
- **Similar-Color Merge (ΔE 0–40)** — Adjust the CIE76 ΔE threshold directly in the overlay toolbar (`Merge − 10 +`) or Settings. Merged slots are automatically refilled from a 2× candidate pool.
- **Copy & Export Formats**
  - **Clipboard text:** HEX, RGB, HSL, CSS variables, Tailwind CSS v4 (semantic color-name tokens such as `--color-dark-blue`)
  - **Clipboard image (`I`):** Proportional palette swatch card with HEX labels—paste directly into Figma, Clip Studio Paint, Slack, or docs
  - **Clip Studio Paint / Photoshop Color Set (`.aco`):** Import via *Color Set* palette menu or drag-and-drop
  - **Files:** Tailwind CSS v4 (`@theme`), Tailwind CSS v3 (`tailwind.config.js`), Design Tokens for Figma variables (`.tokens.json`), [W3C DTCG 2025.10](https://www.designtokens.org/tr/2025.10/color/) (`.dtcg.tokens.json`), CSS variables, JSON, Adobe `.ase`, GIMP `.gpl`, and PNG swatch sheet
- **WCAG 2.x Contrast Matrix** — Inspect every foreground/background pair within your palette plus white and black (`AAA` 7:1, `AA` 4.5:1, `L` large text 3:1, `✕` fail) right in the overlay or Palette Library.
- **Palette Library with Projects & Auto-Backup** — Save up to 2,000 palettes (`S`), group them into projects with drag-and-drop, search by name or HEX (`Ctrl+F`), rename (`F2`), and rely on atomic writes with automatic backup and corruption recovery under `%APPDATA%\Snapette\`.
- **Color Harmonies Wheel** — Pick any base color in the Library to generate Complementary, Analogous, Triadic, Split Complementary, Tetradic, and Monochromatic suggestions and save them as new palettes.
- **4 Built-in Languages** — English, 한국어, 中文(简体), and 日本語; follows your Windows display language by default and can be switched anytime in Settings.

---

## Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/library-en.png" alt="Snapette Palette Library showing projects, search, and saved palettes" /><br />
      <sub><strong>Palette Library</strong> — Organize palettes by project, search by name or HEX, copy, float, or export</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/contrast-en.png" alt="Snapette WCAG 2.x Contrast Matrix showing AAA, AA, L, and fail badges" /><br />
      <sub><strong>WCAG Contrast Matrix</strong> — Text-on-background ratios across all extracted colors plus white &amp; black</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/harmony-en.png" alt="Snapette Color Harmonies wheel showing Complementary, Analogous, Triadic, Split Complementary, and Tetradic suggestions" width="760" /><br />
      <sub><strong>Color Harmonies</strong> — Interactive hue wheel with one-click copy or save as a new palette</sub>
    </td>
  </tr>
</table>

---

## Keyboard Shortcuts

### Global Shortcuts (customizable in Settings)

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+C` | Drag a screen region to extract a palette (or single-click to pick one pixel) |
| `Ctrl+Shift+B` | Add a live fixed capture box |
| `Ctrl+Shift+R` | Re-extract the last region and copy to the clipboard |

### Overlay Shortcuts

| Key | Action |
|---|---|
| `1` / `2` / `3` | Switch between Drag select, Fixed box, and Full screen |
| `Shift` / `Space` / `Alt` (while dragging) | Lock square / Move selection / Expand from center |
| `C` | Copy selected colors |
| `1`–`9` | Copy an individual swatch |
| `A` | Select all / none |
| `B` | Convert selection into a live fixed box |
| `←` `↑` `↓` `→` | Nudge selection bounds |
| `S` | Save palette to Library |
| `F` | Open floating palette window |
| `I` | Copy palette image to clipboard |
| `E` | Open Actions & Export menu |
| `V` | Toggle between Palette and Contrast view |
| `Enter` / `Esc` | Done / Close overlay |

> **Recent History behavior:** Manual copies (Copy all, single swatch, image copy, fixed box copy, re-extract) are recorded immediately. When *auto-copy* is enabled without manual copies, only the last auto-copied palette of that session is recorded when the overlay closes.

---

## Build from source

Snapette is licensed under `GPL-3.0-only` and can be built and verified completely from this repository.

### Prerequisites

- **OS:** Windows 10 or Windows 11 (Microsoft Edge WebView2 Runtime is built in)
- **Node.js:** 22+
- **Rust:** 1.88+ (MSVC toolchain) with `clippy`
- **Build Tools:** Visual Studio Build Tools (C++ workload / Windows SDK)

### Commands

```powershell
# Install JS dev dependencies (@tauri-apps/cli)
npm install

# Run in development mode (appears in the system tray)
npm start

# Run all unit tests (JS + Rust app + Rust custom setup)
npm test

# Run the exact CI checks locally
node --test "test/*.test.js"
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --locked --manifest-path installer/Cargo.toml
cargo clippy --locked --all-targets --manifest-path installer/Cargo.toml -- -D warnings

# Build release artifacts (custom WebView2 setup & portable exe under dist/)
npm run dist
```

### Automated UI Smoke Test

Runs the real windows against a synthetic screen image (drag → result → contrast → export menu → fixed box → settings → tray → library) using isolated `<dir>/userdata` and writes screenshots plus `report.json`:

```powershell
cargo build --manifest-path src-tauri/Cargo.toml
src-tauri\target\debug\snapette.exe --smoke=.smoke --lang=en
```

---

## Project Structure

```text
src-tauri/src/   main.rs (windows, tray, global hotkeys, overlay sessions, fixed boxes, IPC)
                 capture.rs (Win32 GDI screen capture), store.rs (settings & history),
                 library.rs (palette library + backup/recovery), i18n.rs, smoke.rs
src/renderer/    bridge.js (Tauri IPC bridge), overlay, box, tray, settings, library, float,
                 extract-worker.js (Web Worker), widgets.js (contrast table, menus, dialogs)
src/shared/      palette.js (K-means / Median Cut / Dominant in Lab space), colorname.js,
                 formats.js, export.js, contrast.js, harmony.js, locales/{ko,en,zh,ja}.json
installer/       Custom WebView2 Windows setup wrapper (tao + wry + verified NSIS payload)
test/            Node.js unit tests (palette, exports, features, renderer, locales, dist)
```

Color extraction, formatting, and export generation run in the renderer/shared JS modules; Rust handles Win32 screen capture, window orchestration, global hotkeys, and atomic persistence. When adding UI strings, update all four locale JSON files (`ko`, `en`, `zh`, `ja`)—`npm test` verifies key parity across both JS and Rust.

---

## Documentation & Community

- [Changelog](CHANGELOG.md) — Release history (`v0.1.0` – `v0.1.3`)
- [Contributing](CONTRIBUTING.md) — Local workflow, localization rules, and PR checklist
- [Security Policy](SECURITY.md) — Responsible vulnerability disclosure

---

## License

Copyright © 2026 shrimpdev.

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License v3.0 only** (`GPL-3.0-only`). See [LICENSE](LICENSE) for the full license text.
