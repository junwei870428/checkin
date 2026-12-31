# 摸彩名額與單機版開發規劃

這份文件給開發的人逐項執行，也給審查的人對照結果。已完成的項目打勾。基線 `0bbebc5`。

## 目標

春酒會場沒有網路，也不需要報到。高層從摸彩箱抽出得獎人後，工作人員先選獎項，再掃描或輸入工號。額滿就擋下，看板馬上顯示得獎人。幾天後的上班日，得獎人才到領獎處刷識別證領獎，中間用得獎名單通知。

完成後有兩個版本，摸彩規則相同：

| | 線上版 | 單機版 |
| --- | --- | --- |
| 執行環境 | Cloudflare，現有系統 | 一台 Windows 電腦上的 Rust 執行檔 |
| 網路 | 需要 | 不需要 |
| 功能 | 現有功能加上這次的摸彩功能 | 活動、員工、報到、紀念品、摸彩、領獎、看板、報表 |
| 登入 | 現有帳號 | 不用登入，由 Windows 登入保護 |
| 掃描 | 手機相機、掃描槍 | 藍牙或 USB 掃描槍、手動輸入 |

兩版資料不互通。單機版用 Excel 匯入員工，用 Excel 匯出結果。

### 刻意不做

- 系統不抽獎，也不寄通知。
- 單機版不做承辦人帳號、報到人員帳號、PIN、通行金鑰、更換承辦人與自動刪除資料。
- 單機版不支援多台電腦同時操作。
- 現場抽（扭蛋）維持一個編號一份獎，不加名額。
- 線上版的登記畫面只給承辦人與系統管理員，不開放報到人員帳號。

## 已定案的設計

### 一列獎項就是一個名額

「三獎 10 人」存成 10 列 `prizes`，名稱都是「三獎」，編號不同。同一關卡裡名稱相同的列就是同一個獎項，列數就是名額。登記得獎就是把工號填進該獎項編號最小的空列，沒有空列就是額滿。

- 不用改資料表。一列只放得下一個工號，所以不可能超過名額。
- `ux_prizes_winner` 已經保證一人一場最多得一項。
- 領獎、撤銷、看板、報表與現有 Excel 匯入都照舊運作。

沒採用的做法是在 `prizes` 加名額欄位、另開得獎人表。`ux_scans_prize` 規定同一編號只能領一次，那個做法要改索引，也要改寫領獎、看板與報表的查詢。

限制：同一關卡的獎項同名就會視為同一個獎項。名額合計上限沿用 `MAX_PRIZES`，每個關卡 500。

### 登記用一句 SQL 完成

```sql
UPDATE prizes SET winner = :emp
 WHERE station_id = :sid
   AND no = (SELECT MIN(no) FROM prizes WHERE station_id = :sid AND name = :name AND winner IS NULL)
   AND NOT EXISTS (SELECT 1 FROM scans WHERE event_id = :ev AND emp_no = :emp
                    AND prize_no IS NOT NULL AND rehearsal = 0 AND voided_at IS NULL)
RETURNING no
```

找空位與寫入在同一句，兩個人同時登記也不會超過名額。沒有更新到任何列時，再查原因並回傳對應訊息。

### 單機版沿用畫面、migration 與測試

- 畫面用同一份 `src/web`，以 `VITE_DESKTOP=1` 建置，隱藏單機版沒有的功能。
- 資料庫用 SQLite，執行同一份 `migrations/*.sql`，用 `PRAGMA user_version` 記錄已執行到第幾個。
- 後端 API 的路徑、欄位與錯誤訊息跟線上版相同。要移植的 TypeScript 約 2,270 行，另有 `src/shared` 的檢查規則。
- 視窗用 `tao` 與 `wry`，畫面由 Windows 內建的 WebView2 顯示。不用 Tauri，因為不需要安裝程式、外掛與它的 IPC。

沒採用的做法是在 Rust 裡嵌入 JavaScript 引擎，直接執行現有後端。規則只要維護一份，但除錯要跨兩種執行環境，也不是你要的 Rust 開發。

### 用現有測試確認兩版規則相同

執行 `npm run test:desktop` 時，`tests/helpers/d1.ts` 的 `call()` 把已移植的 API 送到 Rust 程式，其他 API 照舊呼叫 Worker。兩邊讀寫同一個 SQLite 檔案，所以測試的種子資料與斷言不用改。已移植的 API 列在 `tests/helpers/desktop.ts` 的 `PORTED`，每移植一支就加一行。

用 `--features parity` 編譯的執行檔才會讀以下 header，正式執行檔不含這段程式：

| Header | 用途 |
| --- | --- |
| `X-Test-Db` | 這個測試的資料庫檔案 |
| `X-Test-Now` | 測試的現在時間，給使用假時間的測試。D2 加入 |
| `X-Test-Actor` | 操作的人，讓 `/checkin/*` 與後台路徑的測試都能執行。D2 加入 |

不能在 Rust 執行的案例列在 `tests/helpers/desktop.ts` 的 `NOT_IN_DESKTOP`，每一筆寫明原因。例如攔截 `env.DB` 模擬同時寫入的案例，Rust 要另外寫並行測試。

## 原型驗證結果

以下在開發機上用丟棄式原型各執行過一次，用來確認可行，不是效能基準。

| 問題 | 結果 |
| --- | --- |
| 現有畫面能不能接 Rust 後端 | 可以。22 個 migration 全部執行成功，後台與看板正常顯示 |
| 現有測試能不能測 Rust | 可以。`board.test.ts` 轉到 Rust 後有 4 項失敗，原因是原型沒做圖片過濾與舊版外觀轉換 |
| 名額會不會超過 | 20 人同時登記限 10 人的三獎，10 個成功、10 個額滿 |
| 同一獎項多人領獎 | 兩位三獎得獎人各自領獎，沒有違反索引 |
| 看板開到第二螢幕 | 可以。自動全螢幕在 `x=1920` 的第二螢幕 |
| 看板即時更新 | 登記後 18 毫秒出現在看板上 |
| 在視窗裡下載檔案 | 可以，存檔路徑必須用反斜線 |
| 斷網時的外部依賴 | 建置結果沒有引用外部網址 |

## PR 順序

全部完成才算交付。PR 只是審查與合併的單位，不是產品階段。

```text
A1 登記 API ─ A4 得獎名單 ─ A2 名額設定 ─ A3 登記畫面 ─ A5 看板隱藏待領獎
  ─ D1 骨架與測試轉接 ─ D2 活動與員工 ─ D3 報到與領獎 ─ D4 獎項與報表 ─ D5 看板
  ─ D6 單機版畫面 ─ D7 視窗與發布 ─ D8 手冊與全程演練
```

- 排成一條，由左往右依序合併。D4 到 D6 要用到 A 系列的程式，分開排會讓每個 PR 夾帶別人的改動。
- A2、A3、A5、D6、D7 會改變操作方式，合併前要由你看過 E2E 對照圖或實機畫面。
- 合併到 `main` 會自動部署線上版。每次合併 A 系列之前，先走 GLPI 變更流程。

## A1 登記得獎 API

分支 `feat/prize-register-api`，base `main`。

- [x] 相依：無
- [x] 檔案：`src/worker/routes/prizes.ts`、`src/shared/audit.ts`、`src/shared/events-admin.ts`、新增 `tests/prize-register.test.ts`
- [x] `POST /events/:id/stations/:sid/winners`，內容 `{ name, code }`，回傳獎項編號、得獎人與剩餘名額
- [x] 重送同一個人算成功，回傳 `already: true`
- [x] `DELETE /events/:id/stations/:sid/winners/:empNo` 撤銷登記。已領獎的不能撤銷
- [x] 錯誤分別說明：額滿、已得過哪個獎、查無工號、已停用、不在參加名單、不是指定得獎人的關卡
- [x] 兩個操作都更新 `board_rev`、通知看板並寫入操作紀錄

驗證：

- [x] Unit：`prize-register.test.ts` 涵蓋每種錯誤、剛好額滿、撤銷後空位可再用、兩個請求同時搶最後一個名額
- [x] Live：`wrangler dev` 依序登記到額滿、撤銷、再登記。開著的看板每次都更新
- [x] Perf：先量現有 `PUT …/prizes` 的 `rows_read` 當基線。500 列獎項時，登記一人的 `rows_read` 超過 1,500 就不通過。實測 911，基線 2,299

## A2 獎項分頁設定名額

分支 `feat/prize-quota-editor`，base A4。兩個都會改 `PrizesTab.tsx`，疊在一起避免衝突。

- [x] 相依：A1
- [x] 檔案：`src/web/pages/admin/event/PrizesTab.tsx`、新增 `QuotaTable.tsx`、`src/web/prizeGroups.ts` 與 `tests/prize-groups.test.ts`
- [x] `prizeGroups(rows)` 回傳 `{ name, quota, assigned, claimed }[]`，依第一個編號排序
- [x] 上方新增獎項總表，欄位是獎項、名額、已登記、已領。可以新增獎項、修改名額，刪除還沒有人得獎的獎項
- [x] `setQuota(rows, name, quota)`：增加時接在最大編號後面；減少時從編號最大的空位開始刪；低於已登記人數時拒絕
- [x] 現場抽的關卡不顯示總表
- [x] 儲存沿用 `savePrizes`，兩人同時修改的合併規則不變

驗證：

- [x] Unit：`setQuota` 的增加、減少、拒絕與中間有空位；`prize-conflict.test.ts` 照舊通過
- [x] Live：建立頭獎 1、二獎 3、三獎 10，存檔重整後相同。三獎登記 4 人後改成 3，要看到拒絕訊息
- [x] Perf：500 列時修改名額，先量 `main` 編輯一列的反應時間當基線，超過基線兩倍就不通過。實測 573 毫秒，基線 430 毫秒
- [ ] 你看過 E2E 對照圖後才合併

## A3 連續登記得獎畫面

分支 `feat/prize-register-page`，base A2。

- [x] 相依：A1、A2
- [x] 檔案：新增 `src/web/pages/admin/event/RegisterWinnersPage.tsx`、`src/web/registerWinner.ts`；修改 `src/web/App.tsx`、`PrizesTab.tsx`；沿用 `ScannerPanel`、`ManualPanel`、`feedback`
- [x] 先選獎項，之後每掃一次就登記一人。畫面大字顯示目前獎項與「已登記 4 / 10」
- [x] 成功、額滿、已得獎、查無工號各有不同顏色與聲音
- [x] 額滿後停在原獎項並擋下，不自動跳到下一個獎項
- [x] 目前獎項的得獎人清單可以撤銷，撤銷前顯示姓名確認
- [x] 標題與底色跟領獎掃描畫面明顯不同，畫面上寫明「登記得獎人，不是領獎」
- [x] 送出後斷線再重送同一人時，顯示已登記在這個獎項，不當成錯誤

驗證：

- [x] Unit：API 回應轉成畫面訊息的函式，涵蓋每種結果
- [x] Live：瀏覽器用鍵盤模擬掃描槍，連續登記 10 人到額滿，第 11 人被擋。撤銷一人後可以再登記
- [ ] Live：用實際的藍牙掃描器，在中文輸入法開啟時掃 10 次，工號要全部正確
- [x] Perf：按下 Enter 到顯示結果，先量現有領獎掃描當基線，中位數多出 200 毫秒以上就不通過。實測約 50 毫秒，基線約 35 毫秒
- [ ] 你看過 E2E 對照圖後才合併

## A4 下載得獎名單

分支 `feat/winner-list-export`，base A1。

- [x] 相依：A1
- [x] 檔案：`src/web/export.ts`、`PrizesTab.tsx`、`tests/p5-export.test.ts`
- [x] 獎項分頁新增 **下載得獎名單**，可以選全部或只有未領取
- [x] 欄位是關卡、獎項、編號、工號、姓名、部門、是否已領、領取時間。依關卡與獎項排列
- [x] 包含這場活動所有獎項關卡
- [x] 現有 **下載 Excel** 不變，它要能再匯入

驗證：

- [x] Unit：排序、只含未領取、工號開頭的 0 保留
- [x] Live：登記 5 人、領取 2 人後下載兩種檔案，用 Excel 打開核對 5 筆與 3 筆
- [x] Perf：500 位得獎人下載超過 2 秒就不通過。實測 0.8 秒。`main` 沒有這個功能，以現有名單匯出當基線

## A5 看板可以隱藏「待領獎」

分支 `feat/board-hide-pending`，base A3。

- [x] 相依：無
- [x] 檔案：`src/shared/board.ts`、`BoardWidgets.tsx`、`BoardThemeDialog.tsx`、`BoardPage.tsx`、`tests/board.test.ts`
- [x] 外觀設定新增 **標示還沒領獎的人（待領獎）**，預設開啟。舊設定沒有這個欄位時當成開啟

驗證：

- [x] Unit：舊設定讀進來是開啟，關閉後存檔再讀仍是關閉
- [x] Live：關閉並發布後，電視上的標籤消失，得獎人仍在
- [x] Perf：不適用，只少畫一個標籤。確認看板回應大小增加不到 100 bytes
- [ ] 你看過 E2E 對照圖後才合併

## D1 單機版骨架與測試轉接

分支 `feat/desktop-core`，base A5。

- [x] 相依：無
- [x] 檔案：新增 `desktop/`（`src/lib.rs`、`main.rs`、`db.rs`、`error.rs`、`scope.rs`、`events.rs`）、`vitest.desktop.config.ts`、`tests/helpers/desktop*.ts`；修改 `tests/helpers/d1.ts`、`package.json`、`.github/workflows/ci.yml`
- [x] 啟動時執行 migration，只接受 `127.0.0.1` 連線，並檢查 `Host` 與 `Origin`，避免其他網頁呼叫
- [x] 移植 `GET /api/events/:id`，當作第一支兩版共用測試的 API
- [x] 沒做的 API 回 404
- [x] SQLite 用 WAL 與 `synchronous=FULL`，斷電不會遺失已顯示成功的登記
- [x] CI 新增 Windows job，執行 `cargo test` 與 `npm run test:desktop`

驗證：

- [x] Unit：`scope.test.ts` 的案例改寫成 Rust 測試。migration 執行兩次結果相同
- [x] Live：把 Rust 的一則錯誤訊息改掉，`test:desktop` 失敗，改回後通過，證明測試真的打到 Rust
- [x] Perf：會用到這支 API 的 8 個測試檔，Worker 版 4.0 秒，單機版 7.7 秒，沒有超過 5 倍

## D2 活動、員工與紀錄

分支 `feat/desktop-events`，base D1。

- [x] 相依：D1
- [x] 加入操作的人與現在時間。操作的人是使用者編號，正式版固定是本機使用者。原本規劃的 `Actor` 列舉沒有需要，報到人員帳號只有測試會用到
- [x] 第一次啟動時建立本機使用者，活動與操作紀錄都記在這個使用者
- [x] 檔案：`desktop/src/events.rs`、`employees.rs`、`audit.rs`
- [x] 移植 `events.ts`、`employees.ts`、`audit.ts`，不含更換承辦人、識別證登入與延長保存

驗證：

- [x] Unit：`p2-employees`、`p3-events`、`events-get`、`event-logs`、`extend-event` 在 `npm run test:desktop` 通過，跳過的案例都有原因
- [x] Live：匯入實際格式的員工 Excel，建立活動並設定四種參加範圍，人數跟線上版相同
- [x] Perf：匯入 5,000 名員工，先量本機 `wrangler dev` 當基線，比基線慢就不通過。實測約 80 毫秒，基線約 123 毫秒

## D3 報到、紀念品與領獎

分支 `feat/desktop-checkin`，base D2。

- [x] 相依：D2
- [x] 檔案：`desktop/src/scan.rs`、`desktop/src/checkin.rs`
- [x] `decide_scan` 是純函式，回傳 `Decision` 列舉，與 `scan.ts` 一對一
- [x] 移植掃描、撤銷、名單與已通過清單

驗證：

- [x] Unit：`p4-checkin-routes` 與 `gifts` 在 `npm run test:desktop` 通過。`p4-scan.test.ts` 的案例匯出成 JSON，兩邊都執行
- [x] Unit：Rust 並行測試，20 個請求搶 10 份紀念品，剛好 10 份發出
- [x] Live：報到、領紀念品、領獎各刷一次，再各重複刷一次，訊息跟線上版相同
- [x] Perf：10,000 名員工時掃描 200 次，95% 超過 50 毫秒就不通過。實測報到 13.8 毫秒、紀念品 10.3 毫秒

## D4 獎項與報表

分支 `feat/desktop-prizes-reports`，base D3。

- [x] 相依：D3、A1、A4
- [x] 檔案：`desktop/src/prizes.rs`、`reports.rs`
- [x] 移植獎項清單、登記、撤銷登記、概況、分組與名單

驗證：

- [x] Unit：`gifts` 的獎項案例、`prize-conflict` 與 `p5-reports` 在 `npm run test:desktop` 通過
- [x] Unit：Rust 並行測試，20 人同時登記限 10 人的獎項，剛好 10 人成功
- [x] Live：同一份資料在兩版讀取名單、概況、分組與獎項，內容逐欄相同。下載檔案由同一份畫面程式從這些資料產生
- [x] Perf：10,000 名員工時產生名單，先量本機 `wrangler dev` 當基線，比基線慢就不通過。實測約 132 毫秒，基線約 194 毫秒

## D5 得獎看板

分支 `feat/desktop-board`，base D4。

- [x] 相依：D4、A5
- [x] 檔案：`desktop/src/board.rs`、`desktop/src/theme.rs`
- [x] 移植看板資料、外觀檢查、舊版外觀轉換、草稿、圖片與 WebSocket 通知

驗證：

- [x] Unit：`board`、`board-theme`、`board-layout` 的案例在 Rust 通過，包含原型失敗的 4 項
- [x] Live：開著看板連續登記 10 人，每人都出現一次，恭喜畫面不漏播也不重播
- [x] Perf：登記完成到看板出現得獎人，20 次的 95% 超過 500 毫秒就不通過。實測約 20 毫秒

## D6 單機版畫面

分支 `feat/desktop-ui`，base D5。

- [x] 相依：D1、A3
- [x] 檔案：新增 `src/web/desktop.ts`；修改 `App.tsx`、`AdminLayout.tsx`、`EventDetailPage.tsx`、`EventsPage.tsx`、`SettingsTab.tsx`、`BoardLinkButton.tsx`、`main.tsx`；Rust 新增 `desktop/src/web.rs`
- [x] `desktop.ts` 只輸出一個建置時的常數 `DESKTOP`
- [x] Rust 程式提供建置好的畫面檔案
- [x] 隱藏登入、登出、密碼、通行金鑰、系統帳號、報到人員帳號、更換承辦人與自動刪除提醒
- [x] 看板按鈕改成 **在第二螢幕顯示看板**，不顯示連結
- [x] 不註冊 service worker，避免更新程式後還看到舊畫面

驗證：

- [x] Unit：線上版建置結果不含單機版文字
- [x] Live：單機版逐頁點過，沒有任何按鈕會打到 404 的 API
- [x] Perf：線上版主要 JavaScript 檔案增加超過 2 KB 就不通過。實測增加 50 bytes
- [ ] 你看過兩版的 E2E 對照圖後才合併

## D7 視窗與發布

分支 `feat/desktop-window`，base D6。

- [x] 相依：D2 到 D6
- [x] 檔案：新增 `desktop/src/window.rs`、`.cargo/config.toml`、`.github/workflows/desktop-release.yml`；修改 `main.rs`、`BoardPage.tsx`
- [x] 主視窗開後台，看板視窗在第二螢幕全螢幕。只有一個螢幕時，看板開成一般視窗，不自動全螢幕
- [x] 開啟看板時焦點留在主視窗，掃描器才不會輸入到看板
- [x] 只偵測到一個螢幕時提醒：接投影機要按 `Win+P` 選「延伸」
- [x] 使用固定的本機連接埠，讓畫面設定在重開後保留。重複開啟程式時，切到已開啟的視窗
- [x] 第二螢幕拔掉再接回，可以從按鈕重新開啟看板
- [x] 檔案下載到「下載」資料夾，完成後顯示位置
- [x] 資料存在 `%LOCALAPPDATA%\checkin-system\checkin.db`，更新程式不會動到資料
- [x] 缺少 WebView2 或資料庫打不開時，用中文視窗說明，不直接關閉
- [x] 發布成單一 `.exe`，不用另外安裝 Visual C++ 可轉散發套件。推送 `desktop-v` 開頭的 tag 會發布

驗證：

- [x] Unit：選擇螢幕的函式。存檔路徑由 Windows 決定，沒有自己的函式
- [x] Live：擋掉所有外部連線後完成匯入、登記、看板與下載。雙螢幕與單螢幕各做一次
- [x] Live：登記成功後立刻從工作管理員強制結束，重開後紀錄還在
- [ ] Live：在另一台沒有開發工具的 Windows 電腦開啟
- [x] Perf：5,000 名員工時，點兩下到畫面可操作超過 5 秒就不通過。沒有另外量空視窗，因為實測只有約 1.1 秒，全新電腦第一次開啟約 2.3 秒
- [ ] 你實機操作過才合併

## D8 使用手冊與全程演練

分支 `docs/desktop-manual`，base D7。

- [x] 相依：A1 到 D7
- [x] 檔案：`docs/manual/content.mjs`、`capture.mjs`、`make.mjs`、`build.mjs`、`README.md`
- [x] 手冊新增春酒流程、單機版安裝、當天檢查表與領獎日流程
- [x] 說明線上版要把活動結束時間設成領獎截止日。活動結束後報到人員不能再刷，資料在結束 10 天後刪除，最多延長到 30 天
- [x] 說明春酒後要立刻下載得獎名單，另存到別台電腦。單機版資料只在那一台

驗證：

- [ ] Live：用正式電腦、投影機與藍牙掃描器，斷網跑完 3 個獎項共 14 人
- [ ] Live：關機，隔天重開，再完成 5 人領獎並下載未領取名單，要剩 9 人
- [ ] Perf：不適用，只改文件。演練時記錄登記一人的平均秒數，給現場安排時間用

## 還沒證實的事

- 藍牙掃描器在中文輸入法開啟時能不能正確輸入。A3 用實機確認。
- 公司防毒與 Windows SmartScreen 會不會擋未簽章的 `.exe`。D7 在另一台電腦確認。
- 春酒用的電腦有沒有 WebView2。Windows 11 內建，Windows 10 不一定有。
- 使用假時間或攔截資料庫的測試檔共 12 個，其中有幾個案例要跳過，移植到該 API 時才會知道。
