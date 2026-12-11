# schema 測資說明

這三份是依 `dcsn-cms-upload/schema-fields.md` 的文件範例組出來的（不是從 SIT 實際 GET 取得），只保留結構與 metadata 鍵，沒有任何內容值、客戶名稱或主機名稱。

**Task 14（SIT 實測）要換成真實 GET 的內容**，並重跑 `test/dcsn/schemaOps.test.ts` 確認形狀假設仍成立。

- `single-array.json`：single page，article／aside／blocks 都是陣列，欄位帶 id、頂層 blocks 帶 location。
- `collection-dict.json`：collection，article／aside 是 `{blocks:[…]}`，欄位帶 column，沒有頂層 blocks。
- `collection-array.json`：collection 的陣列形狀加頂層 blocks（和 single 同構）。

## SIT 實際 GET（2026-12-11）

- `sit-collection-post.json`：SIT `GET /dcsn/schema/collection/post` 的原樣回應，所有 `value` 清空（字串 → `""`、陣列 → `[]`、多語 map → `{}`）。形狀是陣列＋頂層 blocks 帶 `location`（跟 single 同構，`detectShape` 要帶 `kind: 'collection'`）；`default`、`language`、`post_status`、`seo` 等區塊沒有 `id`，部分區塊沒有 `devShow`。`schemaOps.test.ts` 的「SIT 實際 schema」用它驗證形狀假設。
- 上面三份文件組出來的測資保留，既有測試仍依它們的區塊 key 寫斷言。
