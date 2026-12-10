import mongoose from 'mongoose'

/**
 * 內容快照（集合 dcsn_content_snapshots）：每次寫入、新增、發布前，先存一份寫入前的內容（before 是後台 GET 的原始回應；
 * 新增時為 null）。afterVersion 是寫入完成後的 version，之後還原時用來判斷「快照之後有沒有別人改過」。
 * 保留天數由 NUXT_DCSN_RETENTION_DAYS 決定，清理在每日排程（createdAt 索引）。
 */
const schema = new mongoose.Schema({
  siteId: { type: String, required: true },
  kind: { type: String, required: true, enum: ['single', 'collection'] },
  contentId: { type: String, required: true },
  itemId: { type: String, default: '' },
  lang: { type: String, required: true },
  action: { type: String, required: true, enum: ['write', 'publish', 'create'] },
  before: { type: mongoose.Schema.Types.Mixed, default: null },
  actor: { sub: { type: String, required: true }, name: { type: String, default: '' } },
  afterVersion: { type: Number, default: null },
  restoredAt: { type: Date, default: null },
  restoredBy: { sub: { type: String, default: '' }, name: { type: String, default: '' } },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: 'dcsn_content_snapshots', minimize: false })

schema.index({ siteId: 1, kind: 1, contentId: 1, itemId: 1, lang: 1, createdAt: -1 })
schema.index({ createdAt: 1 })
schema.index({ siteId: 1, createdAt: -1 })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnContentSnapshot as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnContentSnapshot', schema)
