# Security Policy

## Supported Versions

Security fixes are provided for the latest release in the active minor line:

| Version | Supported |
|---|---|
| `0.1.x` (latest) | Yes |
| Older releases | Please upgrade via [shrimpdev.win](https://shrimpdev.win/en/programs/snapette/) |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, email **shrimpdev001@gmail.com** with:

- A description of the issue and potential impact
- Steps to reproduce (or a minimal proof of concept)
- The Snapette version and Windows version affected

We will acknowledge receipt as soon as possible and coordinate a fix before public disclosure.

## Privacy & Local-Only Architecture

Snapette performs all screen capture, color extraction, clipboard operations, and palette persistence locally on your Windows PC (`%APPDATA%\Snapette\`). It does not include user accounts, telemetry, or automatic cloud sync.
