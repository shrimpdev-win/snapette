# Contributing to Snapette

Thank you for your interest in contributing to **Snapette**!

## Ways to Contribute

- **Report bugs** using the [Bug Report](.github/ISSUE_TEMPLATE/bug_report.yml) template with reproduction steps and your Windows version.
- **Suggest features** using the [Feature Request](.github/ISSUE_TEMPLATE/feature_request.yml) template.
- **Submit pull requests** for bug fixes, extraction/export improvements, accessibility enhancements, or translation updates.

## Local Development Setup

### Requirements

- Windows 10 or Windows 11 (WebView2 Runtime included)
- Node.js 22+
- Rust 1.88+ (MSVC toolchain) with `clippy`
- Visual Studio Build Tools (Windows SDK + C++ build tools)

### Running Locally

```powershell
npm install
npm start
```

## Verification Before Opening a Pull Request

Please make sure all automated checks pass before submitting a PR (these match `.github/workflows/check.yml`):

```powershell
node --test "test/*.test.js"
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --locked --manifest-path installer/Cargo.toml
cargo clippy --locked --all-targets --manifest-path installer/Cargo.toml -- -D warnings
```

### Localization Rule

Snapette ships with four UI languages under `src/shared/locales/`:

- `en.json` (English)
- `ko.json` (한국어)
- `zh.json` (中文(简体))
- `ja.json` (日本語)

Whenever you add, rename, or remove a UI string key, update **all four files** together. `test/locales.test.js` validates key parity across both JavaScript and Rust sources.

### Code & Privacy Hygiene

- Keep all user data strictly local; do not introduce telemetry, analytics, or network calls.
- Never commit personal paths, secrets, `.vscode/` settings, or built binary artifacts (`.exe`, `.msi`, `.zip`).
- If you add or update screenshots in `docs/screenshots/`, use only synthetic/demo data with zero personal information or real desktop backgrounds.

## License

By contributing to Snapette, you agree that your contributions will be licensed under the **GNU General Public License v3.0 only** (`GPL-3.0-only`). See [LICENSE](LICENSE) for details.
