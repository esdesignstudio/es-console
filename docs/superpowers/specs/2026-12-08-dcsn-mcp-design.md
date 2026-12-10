# 臘腸狗 MCP（es-console 統一入口）設計

日期：2026-12-08　狀態：審查問題已由 Les 決定，待 Les 核准全文

## 1. 目的與緣由

- 2026-12-04 週會決定做「臘腸狗 MCP server」，任務轉給 Les。
- 現在要讓 AI 操作臘腸狗（dcsn CMS），靠的是 `~/.claude/skills/dcsn-cms-upload` 這個 skill：用 curl 打 API，背一長串規則（wrapper、meta、version、translation_id、slug 重複、建立要逐筆……）。只有工程師用得動。
- **目標**：讓 ES 內部的 PM 在 Claude 裡用對話就能操作各客戶的臘腸狗站，包括上稿、發布、開欄位，不用懂 API。
- 週會紀錄寫「開發者自己開啟、要懂 schema」；Les 2026-12-08 修正：使用者是 PM，門檻要低。

## 2. 範圍

### 要做
- 在 es-console 加一個新模組 `layers/dcsn`：
  - 對外提供一個遠端 MCP 端點。
  - 提供站台管理、開關、schema 確認、備份還原的頁面。
- PM 在 Claude（claude.ai 或桌面版）加入連接器網址，用 StudioCore 帳號登入後就能用。
- 能做的事：讀內容、讀 schema、上稿（single page、collection）、發布、媒體、分類、改 schema（只增不減，見第 6 節）。
- 改 schema 有兩層保護：PM 在 console 核准，加上自動備份、一鍵還原。

### 不做
- 不開放給客戶。只有能登入 console 的 ES 人員可以用。
- 不做刪除或改名既有欄位、改欄位型別、刪整個 schema type。範圍跟 skill 的 schema-fields.md 一樣。
- 不刪 collection 單筆（刪除端點還沒確認）。
- 不從 PDF 或 Word 取出圖片（遠端 MCP 碰不到 PM 電腦上的檔案，見第 7 節）。
- 不做 Discord 通知。

### 絕對不能發生
- PM 透過 AI 改壞正式站的 schema 卻救不回來。
- 操作紀錄記錯人，或看不出是誰做的。
- `/mcp` 對外開放後，沒登入也能操作。
- MCP 經由 console 連進內網或本機的其他服務（console 跟 es-ai 在同一台主機）。

## 3. 限制與既有條件

- **es-console 的現況**（見該 repo 的 CLAUDE.md）：
  - Nuxt 4.5 SPA＋Nitro API，MongoDB。
  - 已經有 StudioCore SSO 登入，角色 admin、user 都能登入。
  - 操作紀錄只能新增，不能改或刪。
  - nginx 有 IP 白名單；`/api/figma-plugin/` 是唯一對外開放的路徑，有 Bearer token 驗證和限流，這次照這個前例做。
- **claude.ai 和桌面版的遠端連接器是從 Anthropic 雲端連過來的**，所以 MCP 相關路徑必須對外開放，不能靠白名單保護。
- **臘腸狗的登入**：
  - 只能用帳號密碼登入（`POST /dcsn/login`，form-urlencoded），拿到 JWT。
  - 同一個帳號只要重新登入，舊的 token 會全部失效。
  - 連續登入失敗會鎖 30 分鐘。
- **臘腸狗沒有 API token**；各客戶站各自升級，所以不能指望先在臘腸狗加 token 功能。
- **API 細節與地雷以 skill 為準**：`SKILL.md`、`endpoints.md`、`schema-fields.md`、`long-document.md`。MCP 的價值就在把這些地雷包在工具裡，讓 AI 和 PM 都不用知道。

## 4. 考慮過的做法

### PM 怎麼連上 console
| 做法 | 內容 | 取捨 |
|---|---|---|
| **A. 遠端連接器（選定）** | console 提供 MCP 端點和 OAuth 登入（接 StudioCore SSO）；PM 貼網址、登入就能用 | 不用安裝，在家也能用；要實作 OAuth，而且 `/mcp` 要對外開放 |
| B. 本機小程式 | 像 es-tasks 的 `pnpm mcp`，PM 在電腦上裝擴充、填個人 token | console 不用對外開放；但要安裝，只能在公司網路用，門檻又回來了 |

### console 怎麼連到客戶站
| 做法 | 內容 | 取捨 |
|---|---|---|
| **每站一個專用帳號（選定）** | 每個客戶站建一個專用帳號，帳密加密存在 console，所有 PM 共用 console 登入後拿到的 token | 不用改臘腸狗；臘腸狗那邊只看到是專用帳號在操作，所以要由 console 記錄是誰 |
| 臘腸狗加 API token | 在臘腸狗做 token 功能 | 要等每個客戶站都升級；不選 |

Les 2026-12-08 選了 A＋專用帳號。

## 5. 架構

```
PM 的 Claude ──(遠端 MCP, OAuth Bearer)──▶ console.e-s.tw/mcp
                                            │  layers/dcsn
                                            │  ├─ OAuth（登入走 StudioCore SSO）
                                            │  ├─ MCP 工具
                                            │  ├─ 站台登錄＋開關
                                            │  ├─ schema 計畫／核准／備份
                                            │  └─ 操作紀錄（沿用核心）
                                            ▼
                                各客戶站的臘腸狗後端（專用帳號的 JWT）
```

### 5.1 OAuth（PM 連上 console）
- console 依照 MCP 的授權規格當授權伺服器：
  - 提供 protected resource metadata 和 authorization server metadata。
  - 支援動態註冊 client，授權碼要用 PKCE。
- 授權頁先走 StudioCore SSO 登入（沿用 `ssoClient.ts`），登入後顯示「允許 Claude 代表你操作臘腸狗」並讓 PM 按同意。
- 存取權杖記錄 SSO 的 `sub` 和名字，存雜湊值，可以撤銷。效期和 refresh token 的長短交給實作者決定，但 refresh token 要能撤銷。
- console 的「設定」頁列出我的連線，可以撤銷。帳號停用時的處理跟 Figma 外掛 token 一樣：要手動撤銷。
- nginx 只對外開放 AI 用戶端會直接呼叫的路徑：`/mcp`、`/.well-known/oauth-*`、取權杖和動態註冊的端點（例如 `/oauth/token`、`/oauth/register`），各自限流。**授權頁（例如 `/oauth/authorize`）、SSO callback 和其他所有 console 頁面維持白名單。**（Les 決定，2026-12-08）
  - 結果：第一次連線授權要在公司網路做；之後在家也能用 AI 讀寫內容、發布。
  - 打開站台、核准 schema 計畫、用上傳區、撤銷連線、還原快照，都要在公司網路做。
  - refresh token 過期就要回公司重新授權，所以 refresh token 的效期要夠長（建議至少 30 天，用了就延長），撤銷靠 console 的「我的連線」。
  - 工具回覆「站台沒開」「請到 console 核准」時，要提醒 PM 這些頁面只能在公司網路開。

### 5.2 站台登錄與開關
- 新的 Mongo 集合（建議叫 `dcsn_sites`），每筆記錄：
  - 名稱，例如「京站 正式」。
  - 環境：測試或正式。
  - 後端網址。
  - 專用帳號，密碼加密存放，金鑰用新的環境變數 `NUXT_DCSN_SECRET_KEY`。
  - 開到什麼時候（`enabledUntil`）。
- 「打開」預設 4 小時，可以選 1、4、8 小時，時間到自動關閉。關閉的站，工具一律拒絕，並回傳「請到 console 打開」。
- 總開關用環境變數 `DCSN_MCP_ENABLED`；關閉時 `/mcp` 一律拒絕。
- 誰能新增站台、誰能開關：能登入 console 的人都可以，每次開關都記操作紀錄。
- 後端網址要通過 `layers/tools/server/utils/ssrf.ts` 的公開網址檢查，避免連到內網。不設例外清單：目前的客戶站和 SIT（`dcsncms.e-s.tw`，從 ss-uat 走公網回連已測過可通）都是公開網址。
- 專用帳號由 Les（或 admin）到各站後台手動建立，用管理員角色。新增站台時，console 先試登入，再打 `GET /dcsn/get_login_user` 確認角色，通過才存檔。（我的決定）
- **token 共用**：
  - 每個站同時只允許一個登入動作（加鎖），拿到的 JWT 存著共用。
  - 收到 401 才重新登入一次；再失敗就停下回報，不要連續重試，避免帳號被鎖 30 分鐘。
  - 專用帳號不能給人登入後台用，否則會把 console 的 token 擠掉。新增站台的畫面要寫明這點。

### 5.3 MCP 工具
工具名稱和參數交給實作者決定，但要涵蓋下面的能力。每個工具的說明要讓 AI 不看 skill 也能用對。

| 能力 | 備註 |
|---|---|
| 列出可用的站 | 包含開關狀態、到期時間 |
| 站台概況 | 語系清單（`/dcsn/settings/language`，不能寫死）、內容類型清單（`getcontentlist`） |
| 讀 schema | single 或 collection |
| 讀內容 | single、collection 列表（自動翻頁）、單筆，包含草稿 |
| 寫 single page 草稿 | 自動帶 version |
| 新增或修改 collection 單筆 | 新增要三步（create 空殼→寫入→發布另外做）、逐筆、slug 自動避開重複；自動判斷要用 `translation_id` 還是 `language_relation` |
| 發布 | single 或 collection 單筆 |
| 媒體 | 列出；從公開網址上傳；從 console 上傳區取用（第 7 節） |
| 分類 | 列出分類樹 |
| 提出 schema 改動 | 回傳計畫，見第 6 節 |
| 查計畫狀態、執行已核准的計畫 | 見第 6 節 |

- **覆蓋別人草稿要先擋**：要寫入的對象已經有草稿時，工具回傳「已有草稿」和草稿摘要，AI 要問 PM；PM 同意後，AI 帶 `overwrite_draft: true` 再呼叫一次。
  - 草稿如果是同一位 PM 透過 console 剛寫的，就不擋。console 記下每次寫入後草稿的指紋（例如 version 加內容雜湊）和寫入者的 sub；目前草稿的指紋相同、寫入者也是同一人，就直接寫。指紋不同（有人在後台改過）或寫入者不同，就要擋。（我的決定）
- **內容寫入前存快照**：每次寫入或發布前，console 先存一份寫入前的內容，可以在 console 查看並還原。這是我加的，理由是 PM 讓 AI 直接發布，改錯時要有路回去。還原的規則（我的決定）：
  - 「還原」只寫回草稿；另外有一個「還原並發布」按鈕，用在寫入前是已發布狀態的情況。兩者都要記操作紀錄。
  - 快照之後如果有別人改過（version 不同），先顯示目前內容和快照的差異，要再確認一次才能還原。
  - 新增的 collection 單筆沒有「寫入前的內容」，只標示「這筆是 AI 新增的，要刪除請到後台處理」。
- **分類**：除了列出分類樹，也可以建立分類節點，當成一般寫入。註冊新的 taxonomy（`POST /dcsn/schema/category/{id}`，整份覆蓋）走第 6 節的計畫、核准、備份流程。（我的決定）
- MCP 伺服器說明（instructions）和 1～3 份 prompts（例如「上稿」、「一份長文件拆成多筆」）由 skill 的內容改寫，包含先讀 schema、先問語系、多筆要先列計畫等流程。

## 6. 改 schema 的兩層保護

1. **提出計畫**：AI 呼叫「提出 schema 改動」，送出想要的改動（新增欄位或區塊、同層重排）。console 會：
   - 讀目前的 schema，在副本上套用改動，檢查只增不減（不能刪或改既有 key、type、validation；single 的每個 block 要有 `location`）。違反就直接拒絕。
   - 產生改動摘要：新增了哪些 key、各 block 的欄位數前後對照、重排前後的順序，以及可能受影響的頁面（用這個 schema 的 single page，或這個 collection 的筆數）。
   - 回傳計畫編號、摘要，以及 console 的核准連結。
2. **PM 核准**：PM 點連結，在 console 看到摘要後按「核准」或「拒絕」。**核准只能在 console 按**，AI 在對話裡不能代替 PM 核准。理由是只在對話裡確認的話，AI 可能自己就往下執行。
   - 由提出計畫的 PM 自己核准：console 檢查按核准的人（console 登入的 SSO `sub`）跟提出計畫的 OAuth 權杖記錄的 `sub` 相同，不同就不能按。不需要另一個人核准。（Les 決定，2026-12-08）
   - 這擋得住 AI 自己往下執行，擋不住 PM 沒看懂就按；這部分靠第 3 步的自動備份和第 4 步的一鍵還原補救。
   - 核准頁在白名單後面，只能在公司網路按。
3. **執行**：AI 呼叫「執行計畫」，console 檢查：
   - 計畫已核准、沒過期（建議 30 分鐘內）。
   - 目前的 schema 跟提出計畫時一樣；被別人改過就拒絕，要重新提。
   - 都通過才執行：備份目前 schema（存在 console 的 Mongo）→ 重建 meta → POST 完整的 wrapper → 重讀驗證只增不減。驗證失敗就自動用備份還原，並回報。
4. **還原**：console 的「schema 備份」頁列出每次備份，可以一鍵還原。還原前也要先備份一次現況。

## 7. 媒體（遠端 MCP 碰不到 PM 的檔案）

- PM 在對話裡附的 PDF 或圖片，Claude 讀得到內容，但不能把檔案原樣交給遠端工具。
- 第一版提供兩條路：
  1. 圖片已經在網路上（客戶官網、雲端硬碟的公開連結）：工具從網址下載後上傳到臘腸狗，要經過 SSRF 檢查。
  2. console 提供「上傳區」頁面：PM 把圖片拖進去，拿到一組短代碼，再告訴 AI「用代碼 X 的圖」，工具就從 console 取檔上傳。上傳區的檔案 7 天後自動刪除。
- 從 PDF 裡取出圖片不在第一版範圍。

## 8. 操作紀錄

- 每個寫入類工具（寫草稿、新增、發布、上傳、提出計畫、執行、還原）和每次站台開關，都寫進核心的操作紀錄。內容包括：誰（SSO 名字）、哪個站、哪個工具、對象（type／id／itemId／語系）、結果。
- 不記內容全文、不記帳密或 token。
- 唯讀工具不寫紀錄。

## 9. 交給實作者決定的事

- 工具的實際名稱、參數格式、回傳格式。
- MCP SDK 的選擇，以及怎麼掛在 Nitro 上（Streamable HTTP）。
- OAuth 權杖的效期與格式。
- 快照、備份要保留多久（建議至少 90 天）。
- 頁面的排版，要照 CLAUDE.md 的 `.sc-*` 樣式。
- 測試：臘腸狗後端用假伺服器模擬，最後在 SIT（`sit` 站台）實測。不要在正式站測 schema 改動。
