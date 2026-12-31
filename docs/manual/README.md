# 使用說明書

`npm run manual` 會重新產生《活動報到系統 使用說明書》PDF，輸出到 `docs/manual/.work/`。

1. 在 `docs/manual/.work/state` 建一個全新的本機 D1，載入 `seed.sql` 的示範員工（姓名與工號都是虛構的）和一個示範管理員。
2. 建置前端，在 port 8861 啟動 `wrangler dev`。
3. `capture.mjs` 用瀏覽器依角色操作每個畫面並截圖（電腦 1280×800、手機 390×844，2 倍解析度）。
4. 編譯單機版（不開視窗），截單機版的畫面。
5. 用 Excel 把下載的紙本簽到表轉成圖。
6. `build.mjs` 把 `content.mjs` 的內容和截圖排成 A4 PDF。目錄頁碼會先輸出一次、讀回每個標題的頁碼再重排；對不上時會報錯。

## 改版時

- 只改文字：編輯 `content.mjs`（版次、日期、修訂紀錄在 `META`），執行 `npm run manual -- --skip-capture`，沿用上次的截圖。
- 畫面有變：先改 `capture.mjs` 的操作步驟，再完整執行 `npm run manual`，約 5 分鐘。
- 輸出後請逐頁檢查，特別是標題落在頁尾、表格被拆開的地方。整段要換頁時在 section 加 `newPage: true`，不想被拆開的表格加 `class="grid keep"`。

## 需要

- 專案根目錄的 `.dev.vars`（PEPPER、SESSION_SECRET）。示範管理員的密碼每次隨機產生，只用在本機。
- Windows、Edge 或 Chrome（`MANUAL_BROWSER` 可以指定 channel）、Rust、Excel。
- Edge 停在手機截圖那一步時，改用 `MANUAL_BROWSER=chrome`。
- 網路：排版用 Google Fonts 的字型與 cdnjs 的 pdf.js。
