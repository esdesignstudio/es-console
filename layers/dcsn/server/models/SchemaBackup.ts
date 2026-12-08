import mongoose from 'mongoose'

/**
 * schema 備份（集合 dcsn_schema_backups）：執行計畫或還原前，先存一份當下 GET 到的完整 schema。
 * schemaBody 就是備份的 schema 本體。reason 是 `plan:<planId>` 或 `restore`。meta 是當時重建的 meta（參考用；還原時會重新從 getcontentlist 重建）。
 * 保留天數由 NUXT_DCSN_RETENTION_DAYS 決定，清理在每日排程（createdAt 索引）。
 */
const schema = new mongoose.Schema({
  siteId: { type: String, required: true },
  kind: { type: String, required: true, enum: ['single', 'collection', 'category'] },
  contentId: { type: String, required: true },
  // mongoose 的 Document 自己有 schema 屬性，欄位名稱不能叫 schema，repo 讀寫時再對應成 schema。
  schemaBody: { type: mongoose.Schema.Types.Mixed, required: true },
  meta: { type: mongoose.Schema.Types.Mixed, default: null },
  reason: { type: String, required: true },
  actor: { sub: { type: String, required: true }, name: { type: String, default: '' } },
  createdAt: { type: Date, required: true },
}, { collection: 'dcsn_schema_backups', minimize: false })

schema.index({ siteId: 1, createdAt: -1 })
schema.index({ createdAt: 1 })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnSchemaBackup as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnSchemaBackup', schema)
