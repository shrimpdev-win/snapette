<div align="center">

<img src="assets/icon.png" alt="Snapette 아이콘" width="84" height="84" />

# Snapette

**화면 어디서든 영역을 드래그하거나 고정 박스를 띄워 컬러 팔레트를 추출하는 Windows 트레이 앱**

[![Download — shrimpdev.win](https://img.shields.io/badge/Download-shrimpdev.win-7C5CFF?style=for-the-badge)](https://shrimpdev.win/ko/programs/snapette/)
[![Checks](https://img.shields.io/github/actions/workflow/status/shrimpdev-win/snapette/check.yml?branch=main&label=Checks&style=for-the-badge)](https://github.com/shrimpdev-win/snapette/actions/workflows/check.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-3B82F6?style=for-the-badge)](LICENSE)

[![Version 0.1.3](https://img.shields.io/badge/Version-0.1.3-22C55E?style=flat-square)](https://shrimpdev.win/ko/programs/snapette/)
![Stack: Tauri 2 · Rust](https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust-1F2937?style=flat-square)
![Platform: Windows 10 / 11](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D4?style=flat-square)
![Languages: KO · EN · ZH · JA](https://img.shields.io/badge/Languages-KO%20%C2%B7%20EN%20%C2%B7%20ZH%20%C2%B7%20JA-6366F1?style=flat-square)

**[공식 사이트 및 Windows 다운로드 (shrimpdev.win)](https://shrimpdev.win/ko/programs/snapette/)**

[English](README.md) | **한국어**

</div>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overlay-ko.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/overlay-ko.png" />
    <img src="docs/screenshots/overlay-ko.png" alt="Snapette 영역 드래그 선택으로 5색 팔레트와 비율을 즉시 추출하는 화면" width="900" />
  </picture>
</p>

Snapette는 **Tauri 2 (Rust + WebView2)**로 만든 가벼운 Windows 트레이 앱입니다. 화면의 원하는 영역을 드래그하거나 고정 박스를 띄워 배색을 추출하고, WCAG 대비 검사와 조화색 탐색, 프로젝트별 팔레트 보관, 디자인·그림 도구 내보내기까지 한 번에 처리합니다.

화면 캡처, 색 분석, 최근 기록, 보관함 데이터는 모두 **내 컴퓨터에만 저장**되며 회원 가입이나 외부 전송이 없습니다.

---

## 다운로드 및 설치

공식 Windows 설치 파일(다크·라이트 자동 맞춤 커스텀 설치 마법사, 자동 시작·바탕 화면 바로가기 선택 지원)은 개발새우 공식 사이트에서 내려받을 수 있습니다.

- **한국어:** https://shrimpdev.win/ko/programs/snapette/
- **English:** https://shrimpdev.win/en/programs/snapette/
- **中文(简体):** https://shrimpdev.win/zh/programs/snapette/
- **日本語:** https://shrimpdev.win/ja/programs/snapette/

> 실행하면 화면 오른쪽 아래 작업 표시줄 알림 영역(트레이)에 Snapette 아이콘이 생깁니다. 아이콘을 누르거나 `Ctrl+Shift+C`를 눌러 바로 색을 추출할 수 있습니다.

---

## 주요 기능

- **영역 드래그 추출 & 한 점 스포이드** — 원하는 범위를 드래그해 3~12개 대표 색과 비율을 뽑거나, 한 번 클릭해 한 점의 색을 읽습니다. 드래그 중 미리보기와 최종 결과는 동일한 결정적 계층화 지터 표본(최대 40,000픽셀)과 알고리즘을 별도 스레드(Web Worker)로 계산하므로 같은 영역이면 항상 같은 팔레트가 나옵니다.
- **실시간 고정 박스** — `Ctrl+Shift+B`로 화면 위에 떠 있는 박스를 추가하면 아래의 그림이나 웹페이지가 바뀔 때마다 팔레트가 자동으로 갱신됩니다.
- **색 선택 · 최근 기록 · 팔레트 띄우기** — 결과 칩 체크(전체 선택 · 선택 해제 · 선택 반전)로 고른 색만 복사·저장·내보내기·이미지 복사·띄우기할 수 있습니다. `F`를 누르면 항상 위에 고정되는 작은 팔레트 창(가로·세로 전환)으로 띄워 작업 옆에 두고 쓸 수 있습니다.
- **비슷한 색 병합 (ΔE 0–40)** — 오버레이 상단 **병합 − 10 +** 또는 설정에서 CIE76 ΔE 기준을 2씩 조절합니다(0은 끄기, 기본 10). 합친 만큼 2배 후보 풀에서 다른 색을 자동으로 채워 줍니다.
- **복사 및 내보내기 형식**
  - **클립보드 복사:** HEX, RGB, HSL, CSS 변수, Tailwind v4 (`--color-dark-blue` 등 색 이름 기반 토큰명)
  - **팔레트 이미지 복사 (`I`):** 색 비율 블록 + HEX 이미지를 클립보드로 복사해 메신저·Figma·클립 스튜디오 등에 바로 붙여넣기
  - **Clip Studio Paint / Photoshop 색상 세트 (`.aco`):** 클립 스튜디오 *컬러 세트* 메뉴에서 불러오거나 끌어다 놓기
  - **파일 내보내기:** Tailwind CSS v4 (`@theme`), Tailwind CSS v3 (`tailwind.config.js`), Figma 변수용 디자인 토큰 (`.tokens.json`), [DTCG 2025.10](https://www.designtokens.org/tr/2025.10/color/) 디자인 토큰 (`.dtcg.tokens.json`), CSS 변수, JSON, Adobe `.ase`, GIMP `.gpl`, PNG 스와치
- **WCAG 2.x 대비 검사** — 추출 결과 패널과 보관함의 **대비** 탭에서 팔레트 색끼리 및 흰색·검정 배경과의 대비비를 `AAA`(7:1) · `AA`(4.5:1) · `L`(큰 글자 3:1) · `✕`(부적합)로 한눈에 확인합니다.
- **팔레트 보관함 & 자동 백업** — 최대 2,000개 팔레트를 이름 붙여 보관(`S`)하고 프로젝트별로 끌어다 분류하며, 이름·HEX 검색(`Ctrl+F`)과 이름 바꾸기(`F2`)를 지원합니다. 데이터는 `%APPDATA%\Snapette\`에 원자적으로 저장되며 자동 백업·손상 복구로 보호됩니다.
- **조화색 제안** — 보관함의 **조화색** 탭에서 기준 색을 고르면 보색 · 유사색 · 삼각 · 분할 보색 · 사각 · 단색 조화를 색상환과 함께 제안하고 바로 복사하거나 새 팔레트로 저장할 수 있습니다.
- **4개 언어 지원** — 한국어 · English · 中文(简体) · 日本語를 지원하며 기본값은 Windows 표시 언어를 따릅니다(설정에서 변경 가능).

---

## 스크린샷

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/library-ko.png" alt="Snapette 팔레트 보관함 화면" /><br />
      <sub><strong>팔레트 보관함</strong> — 프로젝트별 분류, 이름·HEX 검색, 복사·띄우기·내보내기</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/contrast-ko.png" alt="Snapette WCAG 2.x 대비 검사표 화면" /><br />
      <sub><strong>WCAG 대비 검사</strong> — 추출한 색과 흰색·검정 배경 간의 글자 대비비 확인</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/harmony-ko.png" alt="Snapette 조화색 제안 색상환 화면" width="760" /><br />
      <sub><strong>조화색 제안</strong> — 색상환과 6가지 배색 조화 제안, 원클릭 복사·팔레트 저장</sub>
    </td>
  </tr>
</table>

---

## 단축키

### 전역 단축키 (설정에서 변경 가능)

| 단축키 | 동작 |
|---|---|
| `Ctrl+Shift+C` | 영역 드래그 (클릭만 하면 한 점의 색) |
| `Ctrl+Shift+B` | 고정 박스 추가 — 화면에 떠 있으며 아래 내용이 바뀌면 팔레트 자동 갱신 |
| `Ctrl+Shift+R` | 직전 영역 다시 추출 후 클립보드로 복사 |

### 오버레이 내부 단축키

| 키 | 동작 |
|---|---|
| `1` / `2` / `3` | 드래그 선택 / 고정 박스 / 전체 화면 모드 전환 |
| 드래그 중 `Shift` / `Space` / `Alt` | 정사각형 / 선택 이동 / 중심 확장 |
| `C` | 선택한 색 전체 복사 |
| `1`–`9` | 개별 색 복사 |
| `A` | 전체 선택 / 해제 |
| `B` | 고정 박스로 전환 |
| `←` `↑` `↓` `→` | 영역 미세 이동 |
| `S` | 보관함에 저장 |
| `F` | 팔레트 작은 창으로 띄우기 |
| `I` | 팔레트 이미지 클립보드 복사 |
| `E` | 작업 및 내보내기 메뉴 |
| `V` | 팔레트 · 대비 보기 전환 |
| `Enter` / `Esc` | 완료 / 닫기 |

> **최근 기록 안내:** 직접 복사(전체·개별·이미지 복사, 고정 박스 복사, 다시 추출)는 즉시 기록됩니다. *자동 복사*만 일어난 세션은 오버레이를 닫을 때 마지막으로 자동 복사된 팔레트 1건만 기록됩니다.

---

## 소스에서 직접 빌드하기

Snapette는 `GPL-3.0-only` 오픈소스 프로젝트이며 아래 절차로 로컬에서 직접 빌드하고 테스트할 수 있습니다.

### 필요한 환경

- **운영체제:** Windows 10 또는 Windows 11 (WebView2 런타임 기본 포함)
- **Node.js:** 22 이상
- **Rust:** 1.88 이상 (MSVC 툴체인, `clippy` 포함)
- **빌드 도구:** Visual Studio Build Tools (C++ 개발 도구 / Windows SDK)

### 빌드 및 테스트 명령

```powershell
# 개발 의존성(@tauri-apps/cli) 설치
npm install

# 개발 모드 실행 (시스템 트레이에 아이콘 생성)
npm start

# 전체 단위 테스트 실행 (JS + Rust 앱 + Rust 커스텀 설치 프로그램)
npm test

# CI와 동일한 전체 검증 실행
node --test "test/*.test.js"
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --locked --manifest-path installer/Cargo.toml
cargo clippy --locked --all-targets --manifest-path installer/Cargo.toml -- -D warnings

# 릴리스 빌드 (dist/ 폴더에 커스텀 설치 파일 및 포터블 exe 생성)
npm run dist
```

### 스모크 테스트

합성 화면 이미지로 드래그 → 결과 → 대비 → 내보내기 메뉴 → 고정 박스 → 설정 → 트레이 → 보관함까지 실제 창을 돌려 `<폴더>/userdata`에 격리된 상태로 스크린샷과 `report.json`을 생성합니다.

```powershell
cargo build --manifest-path src-tauri/Cargo.toml
src-tauri\target\debug\snapette.exe --smoke=.smoke --lang=ko
```

---

## 프로젝트 구조

```text
src-tauri/src/   main.rs (창·트레이·단축키·오버레이 세션·고정 박스·IPC)
                 capture.rs (GDI 화면 캡처), store.rs (설정·기록),
                 library.rs (보관함·자동 백업/복구), i18n.rs, smoke.rs
src/renderer/    bridge.js (Rust IPC), overlay, box, tray, settings, library, float,
                 extract-worker.js (Web Worker), widgets.js (대비표·메뉴·대화상자)
src/shared/      palette.js (K-평균 / 중간값 분할 / 지배색), colorname.js, formats.js,
                 export.js, contrast.js, harmony.js, locales/{ko,en,zh,ja}.json
installer/       커스텀 WebView2 Windows 설치 마법사 (tao + wry + 검증된 NSIS 페이로드)
test/            Node.js 단위 테스트 (팔레트·내보내기·기능·렌더러·로케일·배포 스크립트)
```

색 추출·형식·내보내기 파일 생성은 렌더러/공유 JS 모듈에서 처리하고, Rust는 화면 캡처·창 제어·단축키·안전한 로컬 저장을 담당합니다. 새 문자열을 추가할 때는 4개 로케일 파일(`ko`, `en`, `zh`, `ja`) 모두에 같은 키를 추가해야 합니다(`npm test`가 자동 검증합니다).

---

## 문서

- [변경 내역 (CHANGELOG.md)](CHANGELOG.md)
- [기여 안내 (CONTRIBUTING.md)](CONTRIBUTING.md)
- [보안 정책 (SECURITY.md)](SECURITY.md)

---

## 라이선스

Copyright © 2026 shrimpdev.

이 프로그램은 **GNU General Public License v3.0 only** (`GPL-3.0-only`) 라이선스로 배포되는 자유 소프트웨어입니다. 전문은 [LICENSE](LICENSE) 파일을 확인하세요.
