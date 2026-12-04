// SEO 檢查歷史。欄位與集合名稱沿用 studio-core（seocheckhistories），舊資料可以直接匯入；
// checkedByUserId 在 studio-core 是 ObjectId，這裡存 SSO 的 sub（就是同一個 studio-core 使用者 _id 字串）。
import mongoose from 'mongoose'

const SeoCheckHistorySchema = new mongoose.Schema({
  targetUrl: { type: String, required: true },
  checkedByUserId: { type: String, required: true },
  checkedByName: { type: String, required: true },
  totalPages: { type: Number, required: true },
  robotsOk: { type: Boolean, required: true },
  ruleSummary: { type: mongoose.Schema.Types.Mixed, required: true },
  report: { type: mongoose.Schema.Types.Mixed, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } })
type SeoCheckHistoryDoc = mongoose.InferSchemaType<typeof SeoCheckHistorySchema>

SeoCheckHistorySchema.index({ createdAt: -1 })

export const SeoCheckHistory = (mongoose.models.SeoCheckHistory as mongoose.Model<SeoCheckHistoryDoc> | undefined)
  || mongoose.model<SeoCheckHistoryDoc>('SeoCheckHistory', SeoCheckHistorySchema, 'seocheckhistories')
