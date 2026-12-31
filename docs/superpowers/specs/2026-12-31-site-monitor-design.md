# 網站監測搬到 SS Console：設計

日期：2026-12-31　狀態：待 Les 核准
任務：SS TASK「【SS Console】工具搬運網址更換」（Eason 開，期限 2026-12-31）
圖：https://claude.ai/artifact/7UYiLSV3Mrf5op7kzLbdYz

## 為什麼做
任務說明是「確認工具都搬運完成，就移除掉 Studio Core 裡面的，然後網址換成 console.sauce-stack.co」。SEO 檢查與網頁轉 Figma 已在 2026-12-04 搬完，網站監測是最後一個。2026-11-30 的決定是 Studio Core 只管內部資料，工具往 Console 放。

## Les 的決定（2026-12-31）
1. 狀態頁只限公司內網與 Les 的固定 IP，沿用 Console 現有白名單。
2. 登入 Console 的人都能新增、修改、刪除監控項目；每次異動記操作紀錄。
3. 客戶與專案名稱以 Studio Core 為準，Console 向它讀取。
4. 異常與恢復通知改發 Discord，不寄 Email。
5. 網址換完就關掉 console.e-s.tw，不保留過渡期。

## 目標
- Console 有跟 Studio Core 一樣的狀態卡片、全螢幕、詳情面板與管理頁，檢查規則相同。
- 切換過程不漏發、不重複發通知。
- Studio Core 的監測功能整個移除，不留轉址。
- Console 改用 console.sauce-stack.co。

## 不做
- 不搬 Studio Core 儀表板的「系統監控」（Glances，看的是 ss-sit 主機）。
- 不改異常判定、檢查頻率，也不加「連續失敗幾次才通知」。
- 不加角色或管理員名單。

## 考慮過的做法
| 做法 | 取捨 | 結果 |
|---|---|---|
| A. 在 Console 新增 `layers/monitor`，排程、資料、頁面都在 Console | 要改兩個 repo；Studio Core 移除後不再有監測程式 | 採用，符合任務「移除 Studio Core 裡面的」 |
| B. Console 只做畫面，向 Studio Core 讀監測結果 | 改得少，但 Studio Core 的排程和資料都得留著 | 不採用，沒有真的搬走 |
| C. 改用 Uptime Kuma 之類的現成工具 | 功能多，但畫面、登入、客戶名稱都接不上，還多一個服務要維護 | 不採用 |

名稱來源的取捨：在 Console 存文字比較獨立，但改名要改兩次；Les 選向 Studio Core 讀取。

## 第一部分：Studio Core 提供名稱
新端點 `GET /api/sso/directory`（分支從 `origin/prod` 開）。
- 驗證：HTTP Basic，沿用 `SSO_CLIENTS` 的 clientId／clientSecret 與 `basicClientCredentials`、`secretMatches`。只允許 clientId `es-console`（寫成程式常數），其他 client 回 403，憑證錯誤回 401。沒有 secret 的公開 client 一律拒絕。
- `/api/sso/*` 在 `require-auth.ts` 是公開規則，所以 handler 必須自己驗證；同時更新那條規則的說明文字。
- 只回傳名稱：`{ customers: [{ id, name }], projects: [{ id, name, customerId }] }`。不含聯絡人、統編、金額或狀態。`Cache-Control: no-store`。
- 測試：憑證正確、錯誤、沒帶、別的 client，以及回傳欄位只有上面這幾個。

## 第二部分：Console 的 `layers/monitor`
**資料（Console 的 Mongo）**
- `monitoredsites`：`name`、`url`、`enabled`、`category`（project／customer／internal／other）、`projectId`、`customerId`（Studio Core 的 id，字串或 null）、`notes`、`createdBy`（SSO sub）、時間戳。`_id` 沿用 Studio Core 的。
- `healthchecklogs`：欄位同 Studio Core，去掉 `projectId`；`checkedAt` TTL 1 年，索引 `{siteId, checkedAt:-1}`。
- `monitordirectories`：只有一份，存最後一次成功讀到的客戶／專案名稱與時間。

**名稱同步**
- 每小時檢查前，以及打開管理頁的新增／編輯視窗時，讀一次 directory 並整份覆蓋。逾時 10 秒。
- 讀取失敗就用上一次的名稱，記一行 log，不影響檢查。從來沒成功過時，卡片副標顯示分類名稱。
- 找不到對應 id（客戶或專案被刪）時同樣退回分類名稱。

**檢查**
- 排程 `monitor:check-sites`，`5 * * * *`（容器 TZ=Asia/Taipei），平行檢查所有 `enabled` 的項目。上一輪沒跑完就跳過這一輪。
- 規則照搬：GET、每次請求 10 秒沒動靜算逾時、最多跟 5 次轉址、只讀前 64KB 找標題。down＝連線失敗或狀態碼不在 200–399；warning＝憑證剩不到 30 天、總時間超過 3 秒或轉址 3 次以上；其餘 up。User-Agent 改成 `SS-Console-Uptime-Bot/1.0 (+contact@e-s.tw)`。
- 對外連線一律經過 `layers/tools/server/utils/ssrf.ts`（送出前與每次轉址 `assertPublicUrl`，連線時 `publicOnlyLookup`）。Studio Core 原本沒有這層。DNS 查不到要記成 `DNS_FAIL`，指向內網才記成 `BLOCKED_URL`，狀態算 down，畫面顯示「指向內網位址」。新增或修改時若網址指向內網，直接擋下不給存。匯入的項目若有內網網址，會在並行比對時找出來，再請 Les 決定。
- 跟原版不同的地方（通知的差異見下一段）：憑證過期改正確顯示「憑證無效」（原版顯示「網路錯誤」）；單次檢查加總時間上限 60 秒，避免一直慢慢回傳的網站卡住排程。
- 新增、改網址（且啟用）後在背景立即檢查一次。手動與背景檢查只寫紀錄，不發通知。紀錄加 `source` 欄位（scheduled／manual）。

**通知**
- 環境變數 `NUXT_MONITOR_DISCORD_WEBHOOK`。空值＝不通知，這也是並行期間的狀態。只接受 `https://discord.com/api/webhooks/` 開頭，不進 log、回應與操作紀錄。
- 只在排程檢查時，狀態變成 down 或從 down 恢復才發，而且只跟「上一次排程檢查」比。原版會拿手動檢查的結果來比，所以網站掛掉時有人先按「立即檢查」，通知就不會發；這裡改掉。第一次排程檢查沒有可比的狀態，不發。
- 內容：項目、分類、客戶、專案、網址、HTTP 狀態、錯誤、回應時間；異常紅色、恢復綠色；`allowed_mentions` 設空，不標任何人。
- 傳送失敗等一下重試一次，再失敗就記 log；不影響檢查紀錄。

**API（都要登入）**：`GET /api/monitor/sites`、`POST /api/monitor/sites`、`PUT|DELETE /api/monitor/sites/:id`、`POST /api/monitor/sites/:id/check`、`GET /api/monitor/directory`（重新同步並回傳下拉選項）。刪除項目一併刪它的檢查紀錄。操作紀錄動作：`monitor.site.create`、`monitor.site.update`、`monitor.site.delete`。

**頁面**：側欄新群組「網站監測」，首頁維持現在的轉向。
- `/monitor` 狀態：摘要數字、卡片（24 小時 96 格長條、毫秒或錯誤、多久前、「…」選單）、詳情側邊面板、全螢幕（時鐘、每 5 分鐘更新、每 10 分鐘跑一次的狗狗動畫、Esc 關閉）。排序：異常、警告、正常、未檢測。
- `/monitor/sites` 管理：清單、新增、編輯、刪除、啟用停用。
- 「前往專案」改成新分頁開 Studio Core 的專案頁。
- 每格原因、事件摺疊、排序、相對時間抽成純函式並測試，卡片與詳情共用。

## 第三部分：切換
每一步各自等 Les 同意。
1. 部署 Studio Core 的 directory 端點。
2. 部署 Console，webhook 留空。
3. 從 Studio Core 匯出 `monitoredsites`，匯入 Console，比對筆數。切換前以 Studio Core 的清單為準，匯入是整份對齊：`_id` 相同的覆蓋，Studio Core 已刪的也刪掉。這段期間不要在 Console 改監控項目（匯入會蓋掉），由 Les 通知同事。
4. 並行約 24 小時：Studio Core 照常檢查與寄信；比對兩邊每個項目的狀態。
5. 切換通知：Les 在 Studio Core 設定頁關掉「專案網站異常」，並把 webhook 放進 Console 的 `.env` 後重啟。並行期間若有異動監控項目，切換前再匯入一次；切換後就不再匯入，改以 Console 為準。
6. 確認 Discord 收得到，再部署 Studio Core 的移除版。

第 6 步之前要退回，把 webhook 拿掉、重新打開 Studio Core 的通知即可。

**Studio Core 移除清單**：監控頁、儀表板的健康區塊與全螢幕、兩個 Health 元件、`/api/monitoring/*`、排程 `health:check-sites`、`healthChecker`、兩個 model、啟動時的 `monitored-site-migrate`、通知設定的 `projectHealthDown`（設定頁、API、model、mailer 的兩個事件）、側欄「網站監控」與「工具」、工具頁。資料庫集合保留不刪。

## 第四部分：換網址（監測搬完後，另外部署）
- 程式：Figma 外掛升版並改連新網址（最低版本一起拉高）、使用說明的示意網址、README、CLAUDE.md、nginx 範本、`.env.example`、測試。
- 主機與設定：GoDaddy 的 DNS、新 nginx 站台（白名單與對外開放的路徑照舊）、憑證、Console 的 `NUXT_PUBLIC_ORIGIN`、Studio Core `SSO_CLIENTS` 的回呼網址。
- 切換日前先通知大家：重新下載 Figma 外掛、重新加入臘腸狗 MCP 連接器。確認新網址能登入、外掛與 MCP 都能用後，關掉 console.e-s.tw。
- 換網址是一次短暫的維護時段：Console 只能設定一個對外網址，改過去的當下舊網址就不能登入和寫入，Figma 外掛 3.0.0 也會被擋。出問題就改回舊設定並退回上一版。
- 切換日期由 Les 定。

## 完成的條件
- `npx vitest run`、`npx nuxt typecheck` 通過；Studio Core 的測試通過。
- 本機用假資料看過狀態頁（正常、警告、異常、未檢測）、全螢幕、詳情、管理頁，深淺色與手機寬度都看過，截圖給 Les。
- 並行比對沒有無法解釋的差異；Discord 收到一次異常與一次恢復（用測試項目）。

## 待 Les 回答
全螢幕有沒有掛在辦公室電視上長時間播放？Console 登入固定 8 小時就過期，Studio Core 預設 24 小時、最長可設 720 小時。照現狀搬，電視每天至少要重新登入一次。沒有掛電視就不用處理；有的話，要另外設計長時間顯示的方式。

## 留給實作決定
檔案切分、元件命名、比對腳本的形式、Discord 訊息排版、側欄圖示與順序。

## 補充：舊檢查紀錄（2026-12-31 Les 決定搬全部）
- `deploy/monitor-sync.sh history` 搬 Studio Core 全部紀錄（約 5 個月），保留期限從 30 天改 1 年。
- 只搬 Console 第一次排程檢查之前的，兩邊並行期間的不重複；沿用原本的 `_id`，重跑不會重複。
- Studio Core 沒有分排程與手動，搬過來一律記成 `scheduled`。沒有對應監控項目的舊格式紀錄（2026-08-05 以前）不搬。
- 畫面仍只顯示最近 24 小時。
