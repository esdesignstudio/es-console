# schema 測資說明

這三份是依 `dcsn-cms-upload/schema-fields.md` 的文件範例組出來的（不是從 SIT 實際 GET 取得），只保留結構與 metadata 鍵，沒有任何內容值、客戶名稱或主機名稱。

**Task 14（SIT 實測）要換成真實 GET 的內容**，並重跑 `test/dcsn/schemaOps.test.ts` 確認形狀假設仍成立。

- `single-array.json`：single page，article／aside／blocks 都是陣列，欄位帶 id、頂層 blocks 帶 location。
- `collection-dict.json`：collection，article／aside 是 `{blocks:[…]}`，欄位帶 column，沒有頂層 blocks。
- `collection-array.json`：collection 的陣列形狀加頂層 blocks（和 single 同構）。
