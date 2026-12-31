# es-console

ES 對外服務的內部管理台（Nuxt 4 + @nuxt/ui，純前端 SPA + Nitro 伺服器端 API）。模組：AI（管理 es-ai 的站台、額度、金鑰、授權碼與用量匯出）、工具（SEO 檢查、網頁轉 Figma，2026-12-04 從 studio-core 搬來）、臘腸狗（dcsn CMS 的遠端 MCP，讓 claude.ai 協助 PM 上稿）、網站監測（每小時檢查客戶與自家網站，異常時通知 Discord）。架構與規則見 `CLAUDE.md`，設計見 es-ai-service 的 `docs/superpowers/specs/2026-12-02-es-console-design.md`。

> **正式環境的每一步都要 Les 同意後才做**（動 ss-uat、nginx、DNS、憑證、StudioCore 正式站都一樣）。本文件只是步驟，不是授權。密碼、金鑰、授權碼的值不寫進任何文件、log 或 commit。

## 本機開發

需求：Node 22 以上（正式映像用 Node 24，見 `.nvmrc`）、pnpm 10.14.0（`corepack enable` 會依 `packageManager` 取得）、本機 MongoDB。

```bash
pnpm install
cp .env.example .env      # 本機值：NUXT_MONGODB_URI=mongodb://127.0.0.1:27017/es_console，其餘依需要填
pnpm dev                  # http://localhost:3000
```

沒有 StudioCore 時用開發假登入：`.env` 加 `DEV_FAKE_LOGIN=1`，用 `pnpm dev` 啟動後打開 `http://localhost:3000/auth/dev-login` 即以「開發者」身分登入。這個路由只在 `nuxt dev` 且 `DEV_FAKE_LOGIN=1` 時存在，正式 build 呼叫一律回 404。

連 es-ai 管理 API 要設 `NUXT_AI_ADMIN_TOKEN`、`NUXT_AI_ADMIN_URLS`（本機要能連到 es-ai 的 9091，通常需要自己轉埠或用假資料）。要用真的 StudioCore 登入，設 `NUXT_SSO_ISSUER`、`NUXT_SSO_CLIENT_ID`、`NUXT_SSO_CLIENT_SECRET`，callback 為 `http://localhost:3000/auth/sso/callback`。

## 測試

```bash
pnpm test         # vitest 單元測試（test/）
pnpm typecheck    # 型別檢查
pnpm build        # 正式建置，輸出 .output/
```

## 環境變數（`.env`）

範本在 `.env.example`，key 與 `nuxt.config.ts` 的 `runtimeConfig` 一致：

| 變數 | 說明 |
|---|---|
| `NUXT_AI_ADMIN_TOKEN` | es-ai 管理 API 的 Bearer 金鑰，與 es-ai `deploy/.env` 的 `ES_AI_ADMIN_TOKEN` 同值 |
| `NUXT_AI_ADMIN_URLS` | 管理 API 網址，逗號分隔；預設 `http://es-ai-1:9091,http://es-ai-2:9091`，連線失敗才換下一個 |
| `NUXT_SESSION_SECRET` | 登入狀態加密，至少 32 字元 |
| `NUXT_SSO_ISSUER` | `https://studiocore.sauce-stack.co` |
| `NUXT_SSO_CLIENT_ID` | `es-console` |
| `NUXT_SSO_CLIENT_SECRET` | StudioCore 登記的 secret |
| `NUXT_PUBLIC_ORIGIN` | `https://console.e-s.tw`（決定 redirect_uri） |
| `NUXT_COOKIE_SECURE` | 正式環境不要設（預設 true）；本機 http 跑正式 build 才設 `false` |
| `NUXT_MONGODB_URI` | compose 內為 `mongodb://mongo:27017/es_console` |
| `BROWSER_TOKEN` | 網頁轉 Figma 瀏覽器 sidecar 的 token（`openssl rand -hex 24`）；compose 串成 `NUXT_FIGMA_CAPTURE_BROWSER_WS` |
| `NUXT_FIGMA_PLUGIN_SECRET` | Figma 外掛 token 簽章金鑰，至少 32 字元；換掉所有外掛都要重新連結 |
| `FIGMA_CAPTURE_ENABLED` | 網頁轉 Figma 總開關，出口封鎖驗證通過後才設 `true` |
| `NUXT_FIGMA_CAPTURE_RETENTION_DAYS` | 擷取保留天數，預設 90 |
| `DCSN_MCP_ENABLED` | 臘腸狗 MCP 總開關，預設 `false`；compose 帶進 `NUXT_DCSN_MCP_ENABLED` |
| `NUXT_DCSN_SECRET_KEY` | 專用帳號密碼的加密金鑰，至少 32 字元；換掉後所有站台要重新輸入專用帳號密碼 |
| `NUXT_DCSN_RETENTION_DAYS` | 內容快照與 schema 備份保留天數，預設 90 |
| `NUXT_DCSN_ADMIN_SUBS` | 臘腸狗管理員的 StudioCore 使用者 id（SSO sub），逗號分隔；空 = 沒有管理員。只有名單內的人能在「連線 › 所有人」撤銷別人的連線 |
| `NUXT_MONITOR_DISCORD_WEBHOOK` | 網站監測的 Discord webhook；空 = 只檢查、不通知 |

`DEV_FAKE_LOGIN` 只給本機 `pnpm dev`，正式 `.env` 不要放。

## 部署到 ss-uat

主機：ss-uat（共用主機，**只動本專案**，不要 `docker system prune`，不要碰其他專案的容器、網路、volume）。目錄 `/srv/esapp/es-console`，compose 專案名固定 `es-console`，埠 `127.0.0.1:9650`（先確認沒被占用：`ss -ltnp | grep ':9650\b'` 應無輸出）。

### 第 0 步：白名單檢查（寫程式前就要做，Les 用 sudo）

白名單靠 nginx 看到的來源 IP。若路由器轉送公網連線時把來源改成 192.168.50.1，所有外面的人都像內網，白名單就失效。檢查 ss-uat 的 `/var/log/nginx/access.log`，找公網來的請求（例如掃描程式）顯示的來源 IP：

- 顯示真實外部 IP：照 `deploy/nginx-console.conf`。
- 只有內網連自己的公網網域時顯示 192.168.50.1，外面來的都是真實 IP：一樣照設定（路由器的 NAT 迴路行為，內網網段規則剛好涵蓋）。
- **外面來的連線也全部顯示成 192.168.50.1**：不能用內網網段當白名單，nginx 連 Les 的固定 IP 也看不到。備案「對外網域只放 Les 的固定 IP、內網同事改用 ss-uat 內網位址」在這種情況做不到，只剩在路由器限制（只把 443 轉給白名單 IP）。停下來，跟 Les 與管路由器的同事討論，不要上線。

另外用白名單以外的網路（例如手機行動網路）打開 `console.e-s.tw`，必須看到 403。

### 第 1 步：StudioCore 登記 client（Les 或 Eason，正式站）

StudioCore 需已部署支援 `allowedRoles` 的單一登入。在正式站 `SSO_CLIENTS`（JSON 陣列）裡**新增**下面這一個元素，es-tasks 等既有項目保留不動（secret 為佔位，真值另外產生、只放 StudioCore 與本機 `.env` 兩邊）：

```json
{
  "clientId": "es-console",
  "clientSecret": "<用 openssl rand -hex 32 產生，只放兩邊 .env>",
  "name": "ES Console",
  "redirectUris": ["https://console.e-s.tw/auth/sso/callback"],
  "allowedRoles": ["admin", "user"]
}
```

2026-12-03 Les 決定開放一般帳號（`user`）登入，原本規格是只限 `admin`。es-console 本身不分角色（StudioCore 的 userinfo 不回傳角色），所以登入的人都能做全部操作，包括換金鑰和換發授權碼；誰做了什麼看操作紀錄。要收回時把 `allowedRoles` 改回 `["admin"]` 並重建 StudioCore 容器。

欄位名稱必須是 `clientId`／`clientSecret`（寫成 `id`／`secret` 會被 StudioCore 靜默略過）。

### 第 2 步：部署容器

**日常更新用 `deploy/deploy.sh`**（2026-12-15 起）：在本機 build 映像（Apple 晶片會用 buildx 跨平台 build `linux/amd64`），只把映像傳到主機，主機上 `docker compose up -d --no-build`。不要再在 ss-uat 上 `--build`：主機跟二十幾個客戶容器共用、swap 平常就快滿，build 會讓整台卡在換頁，console 與同機站台好幾分鐘回不了話（2026-12-15 部署時 nginx 回 504）。

```bash
deploy/deploy.sh            # 部署目前的 HEAD（工作目錄要乾淨），舊映像留成 es-console-app:prev
deploy/deploy.sh rollback   # 新版有問題時換回上一版
```

腳本會一併把 commit 進去的 compose 與 `deploy/` 解到主機（`.env` 不覆蓋），只動 `es-console-app` 映像與 app 容器。

下面是**第一次**部署的手動步驟（主機上還沒有 `.env` 與網路時）：

```bash
# 本機：打包目前 commit
git archive --format=tar.gz -o /tmp/es-console.tgz HEAD
scp -P 2001 /tmp/es-console.tgz ss-admin@220.135.109.247:/tmp/   # ss-uat

# 主機
mkdir -p /srv/esapp/es-console && cd /srv/esapp/es-console
tar xzf /tmp/es-console.tgz
cp .env.example .env && chmod 600 .env   # 第一次：填入真值（值不寫進文件、不貼進聊天）
docker network inspect es-ai-admin >/dev/null 2>&1 || docker network create es-ai-admin   # 通常 es-ai 已建好
docker compose -p es-console up -d --build
docker compose -p es-console ps          # app 應為 healthy
curl -s http://127.0.0.1:9650/healthz    # ok
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9650/api/ai/sites   # 401
docker network inspect es-ai-admin       # 確認 es-console-app 已加入
```

### 第 3 步：nginx、DNS、憑證（Les 用 sudo）

1. DNS：`console.e-s.tw` 指到 220.135.109.247。
2. 把 `deploy/nginx-console.conf` 放到 `/etc/nginx/sites-available/console.e-s.tw`，**把 `<LES_FIXED_IP>` 換成 Les 的固定 IP**，連到 `sites-enabled`，`sudo nginx -t && sudo systemctl reload nginx`。範本一開始只聽 80、不引用憑證檔，所以憑證還沒簽也能通過 `nginx -t`。
3. DNS 生效後 `sudo certbot --nginx -d console.e-s.tw`，選擇轉到 https。certbot 會補上 443 與憑證設定，並加一個只做轉址的 80 server（跟 ai.e-s.tw 相同）；白名單留在原本的 `location /`，不用手動改。
4. 用白名單外的網路確認 403（見第 0 步）。

### 備份

操作紀錄在 `es-console-mongo` volume。`deploy/backup-mongo.sh` 每日 mongodump（gzip），存到 `/srv/esapp/backups/es-console`（volume 以外），保留最新 14 份，資料太小時以非 0 結束：

```bash
sudo install -m 755 deploy/backup-mongo.sh /usr/local/bin/es-console-backup-mongo
mkdir -p /srv/esapp/backups/es-console
( crontab -l 2>/dev/null; echo '50 3 * * * /usr/local/bin/es-console-backup-mongo >> /srv/esapp/backups/es-console/backup.log 2>&1' ) | crontab -
```

備份 log 放在備份目錄（`/var/log` 一般帳號寫不進去，導向失敗會讓 cron 靜默不執行）；目錄需先由腳本或 `mkdir -p` 建好，且設定 crontab 的使用者必須在 docker 群組（ss-admin 是）。

還原：`docker compose -p es-console exec -T mongo mongorestore --archive --gzip --drop < <檔案>`。

### 網頁轉 Figma（2026-12-04 從 studio-core 搬來）

多了 `browser`（browserless Chromium）容器與 `es-console-uploads` volume（擷取檔）。**開總開關前**要在 ss-uat 做 sidecar 出口封鎖（Les 用 sudo，指令在 `deploy/browser-egress.sh` 開頭），並驗證：

```bash
# 連內網、host 應該逾時；連外網應該成功
docker exec es-console-browser-1 node -e "fetch('http://192.168.50.1').then(()=>console.log('BAD'),e=>console.log('blocked',e.cause?.code))"
docker exec es-console-browser-1 node -e "fetch('https://e-s.tw').then(r=>console.log('ok',r.status))"
```

nginx 要加 `/api/figma-plugin/`（對外開放＋限流）與上傳 HTML 的 `client_max_body_size`，見 `deploy/nginx-console.conf` 開頭說明。

外掛原始碼在 `figma-plugin/`（獨立 package，不進 Docker image）。發新版：改 `figma-plugin/src` → 版本號兩處一起改（`figma-plugin/src/api.ts` 的 `PLUGIN_VERSION`、`layers/tools/server/utils/figmaCapture/pluginVersion.ts`）→ `pnpm --dir figma-plugin install && pnpm --dir figma-plugin run pack:zip` → commit 產出的 `layers/tools/public/downloads/es-html-to-figma.zip`。

擷取檔備份：不在 Mongo 備份裡；擷取可以重做，所以只備份 Mongo。

### 更新

重新打包上傳、解開（不要覆蓋 `.env`），再 `docker compose -p es-console up -d --build`。

## 臘腸狗 MCP（`layers/dcsn`，2026-12-08）

讓 claude.ai 透過遠端 MCP（`https://console.e-s.tw/mcp`）協助 PM 讀取與上稿臘腸狗（dcsn CMS）站台。**部署、改 nginx、開總開關都要 Les 明確同意。**

### 運作方式
- console「臘腸狗 MCP › 使用說明」（`/dcsn/guide`）是給 PM 的圖解說明：第一次連線的四個步驟（附連接器網址與複製按鈕、claude.ai 與授權頁示意圖）、日常使用、哪些操作要在公司網路。2026-12-14 Les 決定第一次連線只靠這頁簡化，授權流程不變。
- console 在「臘腸狗」選單管理站台（網址與專用帳號）、連線（每個人看自己的；管理員多一個「所有人」分頁）、上傳區、內容快照、schema 計畫與備份。AI 讀取任何站台都不用打開；測試站常開，可以直接寫入；正式站要 PM 在 console「打開」才能寫入、發布（預設 7 天，可選 1、4、8 小時、1 天、7 天，到時自動關閉）。這是 2026-12-14 Les 為了減少 PM 來回 console 的次數決定的；代價是連線外洩時，對方能讀到所有站的草稿、能改測試站，正式站仍要打開才寫得進去。
- AI 工具：讀取（`list_sites`、`site_overview`、`get_schema`、`read_content`、`list_media`、`list_categories`）、寫入（`write_single_draft`、`save_collection_item`、`publish`）、媒體（`upload_media_from_url`、`upload_dropped_media`、`create_category_node`）、schema（`propose_schema_change`、`propose_taxonomy`、`get_plan`、`execute_plan`）。
- 寫入預設只存草稿；寫入前先存內容快照，可在 console 還原。發布要 PM 明確同意。
- 改 schema 只能提計畫，由 PM 在 console 核准（計畫 30 分鐘內有效），執行前自動備份，備份可還原。schema 只增不減；另外可以改頁面名稱（rename，即側欄顯示的 meta.name，一樣要核准）。執行與還原時 meta 照 getcontentlist 原樣帶回（SIT 實測側欄讀的就是它）。
- 上傳區：PM 要放圖時，AI 用 `list_my_drops` 拿到上傳區連結給 PM；PM 丟完回對話說「丟好了」，AI 用 `upload_recent_drops` 把這位 PM 30 分鐘內丟、還沒傳到這個站的檔案全部上傳（2026-12-14 Les 決定，PM 不用複製代碼；更早的檔案不自動上傳，免得把沒用到的舊檔一起帶上去）。每個檔案記下已傳到哪些站台（`uploadedTo`），避免重複上傳。每個檔案仍有 6 碼代碼，PM 給代碼時 AI 用 `upload_dropped_media`。單檔上限 20MB、一次最多 10 檔，7 天後刪除。上傳區頁面仍只能在公司網路開。
- SVG 安全檢查（`layers/dcsn/server/utils/svgSafety.ts`，白名單解析）：用 saxes 嚴格解析整個檔案，不合格就整檔拒收（不改寫）。只接受 SVG 命名空間裡允許清單內的元素（圖形、結構、漸層、濾鏡、文字、clipPath／mask／pattern／symbol／use 等）與允許清單內的屬性；`href`／`xlink:href` 只能是同檔 `#id`（`<image>` 另外可以內嵌 base64 的 PNG／JPEG／GIF／WebP）；CSS 的 `url()` 只能指向 `#id`。拒收 script、foreignObject、動畫元素、`<a>`、on* 事件屬性、DOCTYPE／ENTITY、xml-stylesheet 等指令、XHTML／MathML／未知命名空間的元素、非 UTF-8。Inkscape（sodipodi、inkscape）與 metadata（rdf、cc、dc）命名空間的元素放行（瀏覽器不處理），其他命名空間的屬性忽略。CSS 先解跳脫再檢查，`<style>` 裡不能有子元素。為了不讓病態檔案卡住整個程序：SVG 單檔上限 5MB（解析前檢查）、巢狀最多 256 層、元素最多 50000 個，CSS 檢查都是線性時間。上傳區、從網址抓、送進媒體庫前各檢查一次。被擋時錯誤訊息會說是哪個元素或屬性，請轉成 PNG。
- OAuth：access token 1 小時；refresh token 30 天，每次使用都換發新的；授權碼 10 分鐘且只能用一次；只接受 PKCE S256。每條連線（grant）另有**絕對壽命 90 天**（`GRANT_MAX_AGE_MS`，`layers/dcsn/server/utils/oauth/token.ts`），從授權起算，refresh 換發不延長，到期後 claude.ai 會被要求重新連線（要在公司網路內重新按允許）。PM 可在「連線」頁中斷自己的連線，撤銷後下一次呼叫回 401。重新連線時，同一人、同一個回呼網址的舊連線會在新連線換到 token 後自動撤銷（claude.ai 每次重連都註冊新的 clientId，只能這樣認；授權頁會先提示幾條會被取代；操作紀錄記 `dcsn.oauth.revoke`、target 註明「重新連線時取代」；紀錄寫不進去就不撤，2026-12-15）。
- redirect_uri 白名單（`REDIRECT_URI_ALLOWLIST`，`layers/dcsn/server/utils/oauth/clients.ts`）：動態註冊與授權時都檢查，只接受
  - `https://claude.ai/api/mcp/auth_callback`、`https://claude.com/api/mcp/auth_callback`：**完整網址逐字相同**（claude.ai 連接器的回呼；不收其他路徑、子網域、query、結尾斜線、大小寫變形）；
  - `localhost`、`127.0.0.1`、`[::1]` 的 http 或 https、任意埠與路徑（Claude Code 等本機用戶端）。
  - 其他一律拒絕（註冊回 `invalid_redirect_uri`；白名單收緊前註冊的用戶端在授權頁直接顯示錯誤，不轉址）。
  - **要加網址**：把完整網址加進 `REDIRECT_URI_ALLOWLIST.remote`，在 `test/dcsn/oauth.test.ts` 的白名單測試補上允許與繞過案例，再請 Les 同意後部署。不要改成「任何 https」或只比主機：攻擊者能註冊任意回呼網址，自己帶 PKCE 發起流程，只要回呼網域上有一個會保留 query 的轉址，再騙 PM 按一次「允許」就能拿到 token。
- 排程：每天 04:15（容器 `TZ=Asia/Taipei`）執行 `cleanup:dcsn`，清掉超過保留天數的快照、備份與過期上傳檔。

### 環境變數與主機設定
- 環境變數見上表（`DCSN_MCP_ENABLED`、`NUXT_DCSN_SECRET_KEY`、`NUXT_DCSN_RETENTION_DAYS`、`NUXT_DCSN_ADMIN_SUBS`）。`NUXT_DCSN_SECRET_KEY` 用 `openssl rand -hex 32` 產生，只放主機 `.env`，不貼進聊天或文件。
- 專用帳號的角色：`layers/dcsn/server/utils/sites.ts` 的 `DCSN_ADMIN_ROLES`，只有 `developer`（後台顯示「開發者」，2026-12-10 SIT 實測確認）。在臘腸狗後台建專用帳號時角色要選「開發者」，其他自訂角色會被拒收。
- nginx：`deploy/nginx-console.conf` 已加上三組 `limit_req_zone` 與五個 location。**主機上的檔案已被 certbot 改過，不要整份覆蓋**，只把新的 `limit_req_zone`（server 外）與 location（加進 `listen 443` 的 server）手動加進去，`nginx -t` 通過後再 reload。
  - 對外開放：`/mcp`（20r/s、讀取逾時 120 秒、`client_max_body_size 10m`）、`/.well-known/oauth-*`、`/oauth/token`（每分鐘 30 次）、`/oauth/register`（每分鐘 5 次）。
  - 白名單內：`/oauth/authorize`（授權頁）、`/dcsn/*`、`/api/dcsn/*`。`/api/dcsn/drops` 單獨一段，`client_max_body_size 201m`（10 檔 × 20MB）。
- 上線前對 `/mcp` 的白名單外驗證：`/mcp` 沒帶 token 應回 401（不是 403）；`/oauth/authorize`、`/dcsn/sites`、`/api/dcsn/sites` 應回 403。

### PM 停用或離職時
console 沒有使用者資料庫，PM 的 SSO 帳號停用後，他之前授權的 claude.ai 連線不會自動失效（最多撐到 grant 的 90 天到期）。處理方式：
1. 停用 SSO 帳號當天，臘腸狗管理員到「臘腸狗 MCP › 連線」切到「所有人」，找到他名下的連線，逐條按「撤銷」。撤銷會記在操作紀錄（`dcsn.oauth.admin_revoke`，不含 token）。
2. 撤銷後他的 claude.ai 下一次呼叫 `/mcp` 會回 401，refresh 也會失敗。
3. 一併撤銷他的 Figma 外掛 token（見「網頁轉 Figma」）。
4. 到操作紀錄查他最近 90 天的 `dcsn.*` 操作，確認沒有異常寫入或發布。

管理員名單：`.env` 的 `NUXT_DCSN_ADMIN_SUBS`，逗號分隔的 StudioCore 使用者 id（SSO 的 sub，可從操作紀錄的 actor 查到）。沒設或空字串時沒有人是管理員，「連線」頁不顯示「所有人」分頁，`/api/dcsn/admin/*` 一律 403。改名單要重啟容器。

備援（頁面不能用時，請工程師到 console 主機的 Mongo 直接撤銷）：
`db.dcsn_oauth_tokens.updateMany({ sub: '<sub>', revokedAt: null }, { $set: { revokedAt: new Date() } })`

### 實測
部署到 SIT 後照 `docs/superpowers/plans/2026-12-08-dcsn-mcp-sit-checklist.md` 逐項檢查。**不要在正式站測 schema 改動。**

## 網站監測（`layers/monitor`）

- 每小時第 5 分（容器 `TZ=Asia/Taipei`）檢查所有啟用中的項目。異常＝連不上或狀態碼不在 200–399；警告＝憑證剩不到 30 天、超過 3 秒或轉址 3 次以上。紀錄保留 30 天。
- 狀態變成異常、或從異常恢復時發 Discord。「立即檢查」與新增後的背景檢查只留紀錄、不通知。
- Console 不能檢查內網網址：新增時會擋，匯入的會顯示「指向內網位址」。
- 看排程有沒有跑：`docker logs --since 2h es-console-app-1 | grep monitor`，每輪一行統計。
- 從 studio-core 切換用 `deploy/monitor-sync.sh`（`plan`、`compare` 唯讀；`import` 會寫 Console）。順序見設計文件「第三部分：切換」，每一步都要 Les 同意。

## 驗收清單（部署後；以下尚未執行）

**不要對 `sit` 站台換發授權碼或換金鑰**（會讓 SIT 斷線）。另外建一個 `console-test` 站台測試，測完暫停它。

- [ ] 白名單以外的網路打開 `https://console.e-s.tw` 得到 403
- [ ] StudioCore 的 admin 與一般帳號都能登入（2026-12-03 起開放一般帳號）
- [ ] 六項功能（建站台、額度、金鑰、授權碼、狀態、用量）在 `console-test` 各做一次，結果與 `deploy/admin-cli.sh get/usage`（es-ai-service）一致，每項都有操作紀錄
- [ ] 換發授權碼只顯示一次；`docker compose -p es-console logs` 與操作紀錄裡搜不到金鑰和授權碼
- [ ] 匯出 CSV 用 Excel 開啟，中文正常，數字與 `admin-cli.sh usage` 一致
- [ ] `curl https://console.e-s.tw/healthz` 從白名單內回 `ok`；9650 不對外（`ss -ltnp` 只在 127.0.0.1）
