# Changelog

All notable changes to **Snapette** are documented in this file.

Official Windows downloads are available at **[shrimpdev.win](https://shrimpdev.win/en/programs/snapette/)**.

## [0.1.3] - 2026-12-20

### Added
- Modern custom WebView2 Windows setup wizard (`installer/`) with automatic Windows light/dark theme matching, optional launch-at-startup and desktop shortcut toggles, and verified SHA-256 NSIS payload extraction.
- Dark slim scrollbars across Settings, Palette Library, and Tray panels for consistent dark-mode polish.
- Multi-monitor secondary screen targeting support for automated smoke tests.
- Public open-source documentation (`README.md`, `README.ko.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, GitHub issue/PR templates, and verified screenshots).

### Changed
- Synchronized startup autostart state cleanly between the custom setup wizard and the running application.
- Aligned package and bundle metadata (`GPL-3.0-only`, `shrimpdev.win` homepage, `shrimpdev-win/snapette` repository).

## [0.1.2] - 2026-12-19

### Added
- **W3C DTCG 2025.10** design token export (`.dtcg.tokens.json`) alongside Figma-compatible design tokens (`.tokens.json`), plus PNG swatch sheet export directly from the overlay and library export menus.
- Automatic backup and corruption recovery for `library.json`, `settings.json`, and copy history to prevent data loss on unexpected read/lock errors.
- GitHub Actions CI workflow (`.github/workflows/check.yml`) covering JS unit tests, Rust tests, and `clippy -D warnings`.

### Changed
- Made palette image clipboard copy asynchronous and recorded the last auto-copied palette on overlay session end when no manual copy occurred.
- Hardened Win32 screen capture, renderer concurrency, startup autostart guards, and library initialization isolation.
- Adopted `GPL-3.0-only` licensing metadata across manifests.

## [0.1.1] - 2026-11-18

### Fixed
- Fixed Settings section navigation links and scroll sync.
- Applied custom Snapette icons to the Windows installer and uninstaller executables.

## [0.1.0] - 2026-11-17

### Added
- Initial Windows tray application built on **Tauri 2 (Rust + WebView2)**.
- Screen region drag selection, single-pixel pick, live **Fixed Box**, and re-extract last region (`Ctrl+Shift+C`, `Ctrl+Shift+B`, `Ctrl+Shift+R`).
- Lab-space color extraction (K-means, Median Cut, Dominant) running in a Web Worker with deterministic stratified-jitter sampling so drag preview matches the final palette.
- Selective color checkboxes (`Select all` / `Select none` / `Invert`), adjustable similar-color merge (`ΔE` 0–40), and always-on-top floating palette window.
- Copy formats (HEX, RGB, HSL, CSS variables, Tailwind v4, palette image) and file exports (`.aco` for Clip Studio Paint / Photoshop, Tailwind v4/v3, Figma tokens, CSS, JSON, `.ase`, `.gpl`, PNG).
- **WCAG 2.x Contrast Matrix**, **Palette Library** with projects and search, **Color Harmonies** wheel, and 4 built-in UI languages (`ko`, `en`, `zh`, `ja`).
