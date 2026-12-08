import mongoose from 'mongoose'

/**
 * schema 計畫（集合 dcsn_schema_plans）：AI 提出的 schema 改動。PM 在 console 核准後，AI 才能執行。
 * after 是套用改動後的完整 schema（執行時原樣 POST），beforeHash 是提出時 schema 的雜湊（執行前比對有沒有被別人改過）。
 * 建立後 30 分鐘內有效（expiresAt）。沒執行就過期的計畫隔天清掉；執行過（executed／failed）的保留到 NUXT_DCSN_RETENTION_DAYS。
 */
const schema = new mongoose.Schema({
  planId: { type: String, required: true, unique: true },
  siteId: { type: String, required: true, index: true },
  kind: { type: String, required: true, enum: ['single', 'collection', 'category'] },
  contentId: { type: String, required: true },
  changes: { type: mongoose.Schema.Types.Mixed, default: null },
  taxonomy: { type: mongoose.Schema.Types.Mixed, default: null },
  beforeHash: { type: String, required: true },
  after: { type: mongoose.Schema.Types.Mixed, required: true },
  meta: { type: mongoose.Schema.Types.Mixed, default: null },
  summary: { type: mongoose.Schema.Types.Mixed, required: true },
  affected: { type: mongoose.Schema.Types.Mixed, required: true },
  proposer: { sub: { type: String, required: true }, name: { type: String, default: '' } },
  status: { type: String, required: true, enum: ['proposed', 'approved', 'rejected', 'executing', 'executed', 'failed'] },
  approvedAt: { type: Date, default: null },
  executingAt: { type: Date, default: null },
  executedAt: { type: Date, default: null },
  backupId: { type: String, default: null },
  error: { type: String, default: null },
  createdAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true, index: true },
}, { collection: 'dcsn_schema_plans', minimize: false })

schema.index({ status: 1, createdAt: 1 })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnSchemaPlan as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnSchemaPlan', schema)
