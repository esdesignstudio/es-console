# 臘腸狗 MCP：SIT 實測清單

部署到 ss-uat 後，由 Les 照著做。部署、改 nginx、開總開關（`DCSN_MCP_ENABLED`）都要 Les 同意後才做。

**不要在正式站測 schema 改動。** 以下所有寫入與 schema 測試只對 SIT 站台（`dcsncms.e-s.tw`）與測試用內容做，標題加 `[TEST DOC #01]`。

測試資料夾：`test/dcsn/fixtures/` 的三份 schema 是推論出來的形狀，第 14 項要用 SIT 實際回應校正。

## A. 部署前（build + curl）

- [x] 1. `pnpm build` 後 `.output` 的 Nitro 設定裡，`scheduledTasks` 的 `15 4 * * *` 有 `cleanup:dcsn`，且與 tools 的 `30 3 * * *`（`cleanup:figma-captures`）並存。（2026-12-10 build 時確認）
- [x] 2. 真實 h3 對 `/oauth/token` 的 `application/x-www-form-urlencoded` 解析正確（用 curl 送 `grant_type=...&code=...`，單元測試用的是替身）。（2026-12-10：curl 送表單回 invalid_client／unsupported_grant_type，解析正確）
- [ ] 3. nginx（SIT／ss-uat，`nginx -t` 後 reload），從白名單外的網路（手機行動網路）：（2026-12-10：403、429、`/mcp` 5MB→401／11MB→413 已確認；**drops 接近 200MB 還沒測**）
  - `/mcp`、`/.well-known/oauth-authorization-server`、`/.well-known/oauth-protected-resource`、`/oauth/token`、`/oauth/register` 可以到達（`/mcp` 沒帶 token 回 401，不是 403）。
  - `/oauth/authorize`、`/dcsn/sites`、`/api/dcsn/sites`、`/api/dcsn/drops` 回 403。
  - 限流：連打 `/oauth/register` 超過每分鐘 5 次後回 429。
  - body 上限：`/api/dcsn/drops` 一次上傳接近 200MB（例如 10 個約 19MB 的檔）不會被 nginx 回 413（`client_max_body_size 201m`）；`/mcp` 送一個約 5MB 的 JSON（例如長文件的 `write_single_draft`）不會 413，超過 10MB 才回 413（`client_max_body_size 10m`）。

## B. 站台與連線

- [x] 4. 用 `dcsncms.e-s.tw` 建站台，驗證管理員角色的判斷（`/dcsn/get_login_user` 回傳的角色字串），把確認到的角色字串補回 `DCSN_ADMIN_ROLES`（`layers/dcsn/server/utils/sites.ts`）。（2026-12-10／11：角色字串是 `developer`，畫面顯示「開發者」，已改 `DCSN_ADMIN_ROLES`；站台 `dcsn-sit` 建立成功）
- [ ] 5. 在公司網路用 claude.ai 加連接器 `https://console.e-s.tw/mcp`，完成授權。（2026-12-11：claude.ai 網頁版通過，回呼是 `https://claude.ai/api/mcp/auth_callback`，惡意回呼回 400，授權到期日 = 當天 + 90 天（查 Mongo）；**桌面版、「我的連線」頁畫面還沒看**）
  - redirect_uri 白名單：claude.ai 的動態註冊與授權都要通過。白名單只收完整網址 `https://claude.ai/api/mcp/auth_callback`、`https://claude.com/api/mcp/auth_callback`（逐字相同，不能有 query 或結尾斜線）與本機回環位址。如果註冊回 `invalid_redirect_uri`，到 Mongo `dcsn_oauth_clients` 或 console log 看 claude.ai 實際送的回呼網址，回報給工程師調整 `REDIRECT_URI_ALLOWLIST`，不要自行放寬。桌面版 Claude 也照樣連一次，確認走的是同一個回呼。
  - 用 curl 從白名單外註冊 `{"redirect_uris":["https://attacker.example/cb"]}` 應回 400 `invalid_redirect_uri`。
  - 「我的連線」頁的到期日是授權當下加 90 天。
- [ ] 6. 在家（白名單外）呼叫 `list_sites`、`read_content`、`write_single_draft`，確認可以用；打開 `/dcsn/sites` 應該被擋（403）。
- [x] 7. 有人用專用帳號登入 SIT 後台時，工具只重登一次，不會鎖帳號。（2026-12-11：Les 用無痕視窗以 `ss_mcp` 登入 SIT 後台 → 工具呼叫 `site_overview` 正常 → Les 的無痕視窗被登出（SIT 同帳號只留一個登入，工具重登一次就成功）；帳號沒被鎖。console 沒有重登的 log，這點只能從被踢掉反推）
- [x] 8. 撤銷連線後，Claude 下一次呼叫拿到 401。（2026-12-11：Les 撤銷後 Claude Code 呼叫 `list_sites`，連接器回「連線已失效，需要重新連線」（401 後 refresh 也失敗）；Mongo 裡沒有未撤銷的 token）
- [ ] 8a. admin「所有連線」頁：先在主機 `.env` 設 `NUXT_DCSN_ADMIN_SUBS`（管理員的 StudioCore 使用者 id，逗號分隔）並重啟。管理員側欄看得到「臘腸狗 › 所有連線」，非管理員看不到、直接開 `/dcsn/all-connections` 顯示沒有權限、`/api/dcsn/admin/connections` 回 403。用另一個帳號建立連線，管理員在「所有連線」撤銷那一條後，claude.ai 端下一次呼叫被要求重新連線（401 後 refresh 也失敗）；操作紀錄有 `dcsn.oauth.admin_revoke`，不含 token。（2026-12-11 部分：ss-uat 已設管理員名單（只有 Les）。管理員側欄看得到「所有連線」、列得出自己的連線；Les 從「所有連線」撤銷，操作紀錄是 `dcsn.oauth.admin_revoke`、target「帥 Les／Claude」、不含 token，claude 端下一次呼叫被要求重新連線。**非管理員看不到入口、頁面與 API 回 403 沒實測（沒有第二個帳號），靠單元測試**）

## C. 唯讀工具的真實回應形狀

- [x] 9. `site_overview`：`getcontentlist?type=all` 的分組與 `name`（字串或多語 map）。（2026-12-11：`site_overview` 正常，name 是字串）
- [x] 10. `read_content` collection 列表：`data.contentList` 的位置、有沒有 `total`、每筆的 `itemId`／`title`／`slug`／`draft` 位置（目前推論在 article 的 default block）。（2026-12-11：contentList 每筆是 `_id`、`article.default.{title,slug}`（dict），從沒發布過的只有 `draft.article.default`，沒草稿時沒有 `draft` key；有 `total`、`currentPage`、`totalPages`。原本解析抓不到，標題與 slug 全空、slug 去重失效 → 已修，去重收已發布與草稿兩種 slug）
- [x] 11. `get_schema` 的 category 路徑、`list_media`、`list_categories` 的回應形狀。（2026-12-11：category schema 是陣列＋頂層 blocks；`list_media` 有 `_id`／`name`／`path`／`alt`，total 316；`list_categories` 回 `{data:[…], layerLimit, success}`，每個節點有 id／name／slug／order／children）
- [x] 12. 確認 `draft` 欄位在 GET 回應裡的實際形狀，指紋要比對的是正確的欄位。（2026-12-11：GET 單筆的 `draft` 是頂層物件 `{article, aside, blocks, language, visible}`，沒有草稿時沒有這個 key；指紋比對 `get.draft` 正確）
- [x] 13. 草稿最後修改時間的欄位名（草稿摘要用）。（2026-12-11：SIT 的草稿沒有修改時間欄位，`lastModified` 只在後台有給時才帶；摘要改成只取欄位填的值，不含下拉選項、flexible 範本與 post_meta／post_status 等設定）
- [ ] 14. 把 `test/dcsn/fixtures/` 三份 schema 換成 SIT 實際 GET（去掉內容）後重跑 `pnpm test`。（2026-12-11：加了 `sit-collection-post.json`（SIT 實際 GET，value 清空）與對應測試，形狀假設成立；single 的實際 schema 還沒換）

## D. 寫入與草稿

- [x] 15. 草稿指紋：存草稿後 `version` 是否變、`draft` 裡有沒有每次都變的欄位（時間戳）；同一位 PM 連續操作不會被誤擋。（2026-12-11：每存一次草稿 version 加 1，草稿裡沒有時間戳記；但後台會把草稿跟完整 schema 合併，整份比對永遠不等，同一位 PM 連續寫入被誤擋 → 改成只比送出的欄位值（2d4dc8f），重測通過；Les 在後台改過後再寫會擋下）
- [x] 16. 寫入後讀回的 `draft` 跟送出的 article／aside／blocks 一致（後台若補 `blocks:[]` 等欄位，草稿標記會一直被移除）。（2026-12-11：不一致：後台補上沒送的區塊、空字串存成 null、多 language／visible；已用欄位值子集比對處理）
- [ ] 17. 新版站台的 single：GET 若帶 `language_relation` map，原樣帶回不會 400（目前沒有退路）。
- [ ] 18. 舊版站台的 single：帶回 `language_relation` 後再 GET，關聯有保留。
- [x] 19. collection：新版用 `translation_id`、舊版用 `language_relation` 都能寫入；發布後語系關聯沒被清掉。（2026-12-11：SIT 是新版（GET 同時有 `translation_id` 與 `language_relation` map），collection 新增與改寫草稿都成功；發布後（Les 同意，2026-12-11）：`translation_id` 與 `language_relation` 都還在，草稿清掉、version 3。）
- [x] 20. aside 分類的實際形狀（陣列、dict、`{blocks:[]}`）；寫入與發布後分類都還在。（2026-12-11：SIT 的分類是 aside 陣列裡的簡寫元素 `{category_post_category:{selected:[…]}}`；寫入草稿後再寫入沒被擋，代表草稿的分類跟送出的一致；發布後分類兩個都還在（產業觀點、活動花絮）。）
- [x] 21. collection 新增一筆，確認 slug 去重和分類完整區塊都正確；再到後台看分類沒有被洗掉。（2026-12-11：在「文章」新增「MCP SIT 分類與 slug 測試」，slug `new-office` 撞到既有的自動改成 `new-office-2`；發布後 Les 在後台確認分類有顯示「產業觀點、活動花絮」）
- [x] 22. 內容快照還原：改一筆、發布、從 console 還原，後台內容回到修改前。（2026-12-11：測試文章改 v3 並發布 → Les 在 console 對「發布」快照按「還原並發布」→ 上線標題回到 v2、沒有草稿、分類與語系關聯都在；快照標記已還原，還原前另存一份目前內容，操作紀錄 `dcsn.content.restore` 只記快照 id）

## E. 媒體

- [x] 23. 上傳區上傳一張圖 → 用 `upload_dropped_media` 上到 SIT 的媒體庫。（2026-12-11：第一次測出 SIT 上傳回應不是單一 media 物件，工具誤報「格式不認得」但檔案已上傳；29dbe95 改成照後台前端的方式解析、只有 id 時查媒體列表，部署後重測成功。SIT 的媒體 `_id` 是檔名，PNG 會轉成 WebP；alt 只放在回傳物件裡）
- [x] 24. `create_category_node` 不給 `order` 時後台的行為（目前送 1）。（2026-12-11：在 SIT「文章分類」新增「MCP SIT 分類測試」（`mcp-sit-test`，id `6b1bb4ba7bc483d358e671b8`），後台照送出的 order 1 存，跟「公司新聞」同號，列表排在第 2 個（同號依建立時間）；後台不會自己排到最後。Les 決定不給順序時排到同一層最後，已改成讀分類樹取最大 order + 1（f745624）；部署後新增「MCP SIT 分類測試 2」（`mcp-sit-test-2`，id `6b1bb6207bc483d358e671bb`）拿到 order 4、排在最後）
- [ ] 25. SVG 白名單（Les 決定：白名單解析，不合格整檔拒收）：（2026-12-11 部分：Les 的 5 個真實 SVG 都拿到代碼、沒有誤擋，其中 Frame_87.svg（72KB）與社群符號.svg 已上傳到 SIT；6 個壞 SVG 在上傳區都沒拿到代碼；`upload_media_from_url` 抓內網網址被擋。**抓公開網址上的壞 SVG 還沒測（需要一個公開放壞 SVG 的網址）**）
  - 找 5～10 個客戶真實的 SVG（Figma 匯出、Illustrator「匯出為」與「另存新檔」、Inkscape 存檔、網路上下載的 icon、客戶給的 logo），逐一丟上傳區：應該都能拿到代碼並用 `upload_dropped_media` 上傳成功。被擋的記下錯誤訊息（哪個元素／屬性），回報工程師判斷要不要加進允許清單，不要自行放寬。
  - 上傳區丟含 `<script>`、`onload=`、`<foreignObject>`、`<animate>`、外部 `href`、`<?xml-stylesheet?>` 的 SVG：console 顯示中文原因（指出元素或屬性）、沒有拿到代碼。
  - 用 `upload_media_from_url` 抓同樣的壞 SVG：AI 拿到中文錯誤、媒體庫沒有新增檔案。

## F. schema

- [x] 26. 對一個測試用的 single 走 schema 計畫：加欄位 → 核准 → 執行 → 到後台看得到新欄位 → 從備份還原。 執行中重新整理計畫頁應該顯示「執行中」，不顯示還原按鈕；停在執行中超過 5 分鐘才顯示「可能中斷」與還原。（2026-12-11：Les 決定改用 collection「ESG 測試頁」（esg_test）測，SIT 唯一的 single 是前台在用的選單設定。計畫 WH9XNHJ3 在 article.default 加 `mcp_sit_note` → Les 核准 → 執行、讀回驗證通過（備份 `6b1bb75367f5d1dbff346080`）→ Les 在後台看到新欄位 → console 還原成功（還原前另存 `6b1bb80b67f5d1dbff3460ba`）。執行只花幾秒，「執行中」與「可能中斷」的畫面沒有實測，靠單元測試）
- [x] 27. 巢狀 flexible 實例是否都有 `id`（沒有 `id` 時同 key 實例換順序會被誤擋）。（2026-12-11：esg_test 的 flexible 每一層（含第三層 timeline_point）都有 `id`）
- [x] 28. collection-array 新欄位要不要 `column`。（2026-12-11：SIT 的 article 欄位都有 `column`（50／100），aside 欄位沒有；這次新欄位明確帶 `column: 100`。名稱送純字串、validation 補 `{}`，Les 確認後台看得到新欄位；編輯存檔沒有另外確認）
- [x] 29. collection 第一筆 `post_meta.name` 是否就是側欄名稱。（2026-12-11：不是。側欄顯示的是 schema 的 `meta.name`（getcontentlist 讀的也是它）；schema 裡 `post_meta.name` 是建立時的舊值「內容頁」。console 原本照技能文件用 post_meta.name 重建 meta，第 26 項執行計畫與還原時把 esg_test 的側欄名「ESG 測試頁」改成「內容頁」（Les 確認側欄變了）。已改成 meta 名稱原樣帶回 getcontentlist 的值（5ae05cd）。另加 schema 計畫的「改頁面名稱」（rename，a59e053），用計畫 EQPGZXYD（Les 核准）把 esg_test 改回「ESG 測試頁／ESG test page」，getcontentlist 讀回一致，備份 `6b1bd4c6a82f410b8b12074d`）
- [ ] 30. 真實 GET 讀回的 schema 是否與 POST 完全一致（taxonomy 驗證、自動還原、還原都用精確 hash 比對）。（2026-12-11 部分：schema 還原用精確 hash 比對讀回內容，SIT 上通過，代表 POST 送出與 GET 讀回完全一致；**taxonomy 路徑沒測**）

## 最後

- 以上全部通過、`DCSN_ADMIN_ROLES` 補好之後，才討論正式站要不要開總開關。
- **不要在正式站測 schema 改動。**
