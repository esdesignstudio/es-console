# 網站監測搬到 Console：實作計畫

> **For agentic workers:** Les 已核准規格並指示直接實作（同一個 session 逐項做，最後一次整體 review）。

**Goal:** Console 有完整的網站監測；Studio Core 備好名稱 API 與移除版兩個分支。
**Architecture:** 新 Nuxt layer `layers/monitor`。純邏輯（檢查、排程流程、通知、畫面計算）與 Nitro／Mongo 分開，用注入的相依測試。
**Tech Stack:** Nuxt 4.5、@nuxt/ui 4.7、Mongoose 8、Vitest 3。
**Spec:** `docs/superpowers/specs/2026-12-31-site-monitor-design.md`

## Global Constraints
- 對外連線一律經過 `layers/tools/server/utils/ssrf.ts`。webhook 與 SSO secret 不進 log、回應、操作紀錄。
- 排程 `5 * * * *`；單次請求閒置 10 秒、單站合計 60 秒；最多 5 次轉址；內文只留 64KB；紀錄 TTL 30 天。
- 通知只比「上一次排程檢查」；webhook 空值＝不發。
- 不 push、不部署。commit 逐檔指定。

## Review Focus
1. 網站掛掉時先按「立即檢查」→ 下一輪排程仍要通知（Task 3）。
2. Studio Core 停機或回傳格式不對 → 沿用上次名稱，檢查照跑（Task 3）。
3. 公開網址轉址到內網 → 記 `BLOCKED_URL`，不連過去（Task 2）。
4. 檢查進行中項目被刪 → 不留下孤兒紀錄（Task 4）。
5. 網站名稱含 Discord 標記或 `@everyone` → 不標到人（Task 3）。

## Task 1：Studio Core `GET /api/sso/directory`
分支 `feature/console-directory`（自 `origin/prod`），工作資料夾 `~/Desktop/ES/studio-core-site-monitor`。
- 新增 `server/api/sso/directory.get.ts`、`test/ssoDirectory.test.ts`；`server/api/utils/sso.ts` 加 `DIRECTORY_CLIENT_IDS` 與 `authorizeDirectory(clients, header): 200 | 401 | 403`、`presentDirectory(customers, projects)`；更新 `require-auth.ts` 說明。
- 測試：正確 200；密碼錯、沒帶、未註冊 401；別的 client、沒有 secret 的 client 403；輸出只有 id、name、customerId。

## Task 2：檢查器 `layers/monitor/server/utils/checkSite.ts`
- `checkSite(url, deps?): Promise<CheckResult>`、`classify(input): MonitorStatus`、`errorCodeOf(e): CheckErrorCode`。
- 測試：狀態門檻邊界（199／200／399／400、29／30 天、3000／3001ms、2／3 次轉址）、錯誤碼對應、本機 HTTP server 的轉址／逾時／標題、轉址到內網被擋。

## Task 3：排程流程與通知
- `runCheck.ts`：`runScheduledChecks(deps): Promise<RunSummary>`、`transitionOf(prev, next): 'down' | 'recovered' | null`。
- `discord.ts`：`parseWebhook(raw)`、`buildMessage(notice)`、`sendDiscord(webhook, notice, deps?)`（失敗重試一次）。
- `directory.ts`：`fetchDirectory(config, fetchImpl?)`、`parseDirectory(raw)`、`resolveNames(site, directory)`。

## Task 4：資料、API、排程接線
- models `MonitoredSite`、`HealthCheckLog`、`MonitorDirectory`；`deps.ts` 接 Mongo；`siteInput.ts` 驗證輸入；五支 API、`tasks/monitor/check-sites.ts`；操作紀錄三個動作與中文標籤；`.env.example`、CLAUDE.md、README。

## Task 5：畫面
- `shared/types.ts`、`app/utils/health.ts`（格子、原因、事件、排序、相對時間、副標，全部有測試）、`MonitorCard.vue`、`MonitorDetail.vue`、`MonitorFullscreen.vue`、`pages/monitor/index.vue`、`pages/monitor/sites.vue`、`public/dogrun.png`。

## Task 6：匯入與比對
- `deploy/monitor-import.sh`（預設只印差異，`--apply` 才寫入）、`deploy/monitor-compare.sh`（唯讀）。

## Task 7：驗證
- vitest、typecheck、build；本機假資料看畫面（深淺色、手機、全螢幕）；整體 review。

## Task 8：Studio Core 移除版
- 分支 `feature/remove-site-monitor`（接在 Task 1 分支後），照規格的移除清單。
