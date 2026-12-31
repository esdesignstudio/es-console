# es-console

ES 對外服務的內部管理台。Nuxt 4.5.2 + @nuxt/ui ~4.7.1，`ssr: false`（純前端 SPA + Nitro 伺服器端 API）。

## 規則
- 畫面文字、文件、註解一律繁體中文（台灣用語）；程式碼、指令、檔名維持原文。
- 埠：容器內 3000，主機只綁 `127.0.0.1:9650`。
- 密鑰（ADMIN_TOKEN、SESSION_SECRET、SSO_CLIENT_SECRET 等）只放伺服器端 `runtimeConfig`，由 `NUXT_*` 環境變數帶入。不能寫進程式、回應、log、操作紀錄或錯誤訊息。`.env` 不進版控，範本在 `.env.example`。
- Anthropic 金鑰值與授權碼值不能進 log、操作紀錄、CSV。
- 操作紀錄只能新增，不提供修改、刪除。
- 網頁轉 Figma（`layers/tools`，2026-12-04 從 studio-core 搬來，細節見 studio-core 的 CLAUDE.md「網頁轉 Figma」）：總開關 `FIGMA_CAPTURE_ENABLED`，**ss-uat 的 sidecar 出口封鎖（`deploy/browser-egress.sh`）驗證通過前不能開**。`/api/figma-plugin/*` 給外掛用，不走 session、不驗 Origin（`authGuard`、`originGuard` 放行），每個 handler 自己驗 Bearer 外掛 token；nginx 對外開放這個路徑。console 沒有使用者資料庫與角色：外掛 token 記 SSO 的 sub 與名字、擷取只有建立者能刪、帳號停用時要手動撤銷他的外掛 token。
- 工具（`layers/tools`）對外抓網頁一律經過 `layers/tools/server/utils/ssrf.ts`：送出前 `assertPublicUrl`、連線時 `publicOnlyLookup`，每次轉址都重查。console 跟 es-ai 同主機，不能讓工具連到內網或本機。本機要測 localhost 頁面才設 `TOOLS_ALLOW_PRIVATE=1`（production 無效）。
- 臘腸狗 MCP（`layers/dcsn`，2026-12-08；細節與實測清單見 README「臘腸狗 MCP」）：總開關 `DCSN_MCP_ENABLED`（compose 帶進 `NUXT_DCSN_MCP_ENABLED`，預設 `false`），沒有 Les 同意不能開。nginx 只對外開放 `/mcp`、`/.well-known/oauth-*`、`/oauth/token`、`/oauth/register`（claude.ai 從雲端連進來，每個請求驗 Bearer）；`/oauth/authorize` 授權頁、`/dcsn/*` 管理頁、`/api/dcsn/*` 一律留在公司內網白名單後面，因為核准連線、打開站台、核准 schema 計畫都是人在白名單內做的決定，授權頁開出去等於讓外面的人自己核准自己。每個站台用一組專用帳號連臘腸狗後台，這個帳號只給 MCP 用，不能拿去登入後台（同時登入會把工具踢下線，重複失敗還會鎖帳號）；帳號密碼用 `NUXT_DCSN_SECRET_KEY` 加密存放，不進程式、回應、log 與操作紀錄。對外連線（臘腸狗後端、圖片網址）一律經過 `layers/tools/server/utils/ssrf.ts`（`assertPublicUrl`＋`publicOnlyLookup`），後端網址不設例外。安全規則：寫入前有草稿守門（別人改過還沒發布的草稿不覆蓋）、發布要 PM 明確同意、操作紀錄只記 id 與版本不記內容全文；schema 只增不減，AI 只能提計畫，必須由 PM 在 console 核准、30 分鐘內執行，執行前自動備份，不在正式站測 schema 改動。管理員（能看與撤銷所有人的連線）只看 `NUXT_DCSN_ADMIN_SUBS` 的 SSO sub 名單（`layers/dcsn/server/utils/dcsnAdmin.ts`），console 本身仍沒有角色。
- 網站監測（`layers/monitor`，2026-12-31 從 studio-core 搬來，設計見 `docs/superpowers/specs/2026-12-31-site-monitor-design.md`）：每小時第 5 分檢查。對外連線一樣走 `ssrf.ts`。通知只跟「上一次排程檢查」比，手動檢查不算，不然有人先按「立即檢查」就不會通知。客戶與專案名稱以 studio-core 為準（`GET /api/sso/directory`，沿用 SSO 的 client 憑證），讀不到就沿用上次的，不能因此停掉檢查。Discord webhook 等於密碼，不進程式、回應、log 與操作紀錄。
- 外觀跟 studio-core、臘腸狗後台一致：`app/assets/css/main.css` 的 `--sc-*` token 與 `.sc-*` class 從 es-tasks（整理自 studio-core）移植，`app.config.ts` 的主題同 es-tasks；外框、側欄照 studio-core 的 `layouts/default.vue`、`AppSidebar.vue`。新頁面用 `.sc-page`／`.sc-page-head`／`.sc-table`／`.sc-card`／`.sc-badge-*`，不要另外用 Tailwind 自訂顏色。

## 架構：核心 + layer
- 核心（外框、登入、操作紀錄）在 `app/`、`server/`。
- 每個服務模組是一個 Nuxt layer，放在 `layers/<id>/`（目前有 `layers/ai`、`layers/tools`、`layers/dcsn`、`layers/monitor`），在根目錄 `nuxt.config.ts` 的 `extends` 登記。
- layer 自己帶頁面（`app/pages/<id>/...`）、API（`server/api/<id>/...`）、工具。核心不 import layer 的程式碼。
- layer 在自己的 `app.config.ts` 加 `consoleModules` 項目（型別 `ConsoleModule`，見 `app/utils/nav.ts`）來出現在側欄；陣列會與核心合併，`navGroups()` 依 `order` 排序，「系統」群組固定最後。項目可帶 `flag`，只有 `useState('consoleNavFlags')` 裡該旗標為 true 才顯示（旗標由 layer 自己設，例如臘腸狗的 `dcsnAdmin`；只是隱藏入口，權限仍由 API 檢查）。
- 注意：Nuxt 4 的核心 `app.config.ts` 在 `app/` 底下；layer 只要有 `app/` 目錄，srcDir 就是 `layers/<id>/app/`，所以 layer 的 `app.config.ts` 也放 `layers/<id>/app/app.config.ts`（放 layer 根目錄不會被讀到）。

## 指令
- `pnpm dev`：開發（預設 3000）
- `pnpm test`：單元測試（vitest，測試放 `test/`）
- `pnpm build`：正式建置
- `pnpm typecheck`：型別檢查
- 本機 Node 22、正式映像 Node 24（`.nvmrc`）；Nuxt 兩者皆可執行。

## 健康檢查
`GET /healthz` 回 `ok`，不需要登入。
