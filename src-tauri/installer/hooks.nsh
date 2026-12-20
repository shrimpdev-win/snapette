; Snapette installer hooks: included by Tauri's NSIS template before the pages are declared,
; so the MUI defines below replace the stock welcome / finish page text.
; Language ids: 1042 Korean, 1033 English, 2052 Simplified Chinese, 1041 Japanese.

!define MUI_WELCOMEPAGE_TITLE "$(snWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(snWelcomeText)"
!define MUI_FINISHPAGE_TITLE "$(snFinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(snFinishText)"
!define MUI_HEADERIMAGE_RIGHT

LangString snWelcomeTitle 1042 "Snapette 설치를 시작합니다"
LangString snWelcomeText 1042 "화면 어디서든 영역을 드래그하면 색상 팔레트를 뽑아 주는 트레이 앱입니다.$\r$\n$\r$\n•  Ctrl+Shift+C  영역을 드래그해 팔레트 추출$\r$\n•  Ctrl+Shift+B  화면에 고정 박스를 띄워 실시간 추출$\r$\n•  HEX · RGB · Tailwind 복사, 이미지로 복사$\r$\n•  Figma 토큰 · 클립 스튜디오(.aco) 등으로 내보내기$\r$\n•  대비(WCAG) 검사, 조화색 제안, 팔레트 보관함"
LangString snFinishTitle 1042 "Snapette 설치 완료"
LangString snFinishText 1042 "작업 표시줄 오른쪽 알림 영역(트레이)에 Snapette 아이콘이 생깁니다.$\r$\n$\r$\nCtrl+Shift+C를 누르고 화면을 드래그해 바로 시작해 보세요. 단축키와 추출 방식은 트레이 메뉴의 [설정]에서 바꿀 수 있습니다."

LangString snWelcomeTitle 1033 "Welcome to Snapette"
LangString snWelcomeText 1033 "A small tray app that pulls a color palette from any area you drag on screen.$\r$\n$\r$\n•  Ctrl+Shift+C  drag an area to extract a palette$\r$\n•  Ctrl+Shift+B  pin a live box that keeps extracting$\r$\n•  Copy as HEX · RGB · Tailwind, or as an image$\r$\n•  Export Figma tokens, Clip Studio (.aco) and more$\r$\n•  WCAG contrast check, harmonies, palette library"
LangString snFinishTitle 1033 "Snapette is installed"
LangString snFinishText 1033 "Look for the Snapette icon in the notification area (tray) of the taskbar.$\r$\n$\r$\nPress Ctrl+Shift+C and drag over the screen to get started. Hotkeys and extraction options are in Settings from the tray menu."

LangString snWelcomeTitle 2052 "欢迎安装 Snapette"
LangString snWelcomeText 2052 "在屏幕上拖选任意区域，即可提取配色的托盘小工具。$\r$\n$\r$\n•  Ctrl+Shift+C  拖选区域提取调色板$\r$\n•  Ctrl+Shift+B  固定一个实时提取的框$\r$\n•  以 HEX · RGB · Tailwind 或图片复制$\r$\n•  导出 Figma 令牌、Clip Studio (.aco) 等格式$\r$\n•  WCAG 对比度检查、配色建议、调色板收藏"
LangString snFinishTitle 2052 "Snapette 安装完成"
LangString snFinishText 2052 "任务栏右侧通知区域（托盘）中会出现 Snapette 图标。$\r$\n$\r$\n按 Ctrl+Shift+C 并拖选屏幕即可开始。快捷键和提取方式可在托盘菜单的“设置”中修改。"

LangString snWelcomeTitle 1041 "Snapette のセットアップへようこそ"
LangString snWelcomeText 1041 "画面上の好きな範囲をドラッグするだけでカラーパレットを取り出せる、トレイ常駐アプリです。$\r$\n$\r$\n•  Ctrl+Shift+C  範囲をドラッグしてパレットを抽出$\r$\n•  Ctrl+Shift+B  画面に固定ボックスを置いてリアルタイム抽出$\r$\n•  HEX · RGB · Tailwind や画像としてコピー$\r$\n•  Figma トークン · CLIP STUDIO (.aco) などに書き出し$\r$\n•  WCAG コントラスト確認、配色提案、パレットライブラリ"
LangString snFinishTitle 1041 "Snapette のインストールが完了しました"
LangString snFinishText 1041 "タスクバー右側の通知領域（トレイ）に Snapette のアイコンが表示されます。$\r$\n$\r$\nCtrl+Shift+C を押して画面をドラッグすれば、すぐに使えます。ショートカットや抽出方法はトレイメニューの [設定] で変更できます。"
