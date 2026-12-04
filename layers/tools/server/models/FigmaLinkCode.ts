import mongoose from 'mongoose'

/**
 * Figma 外掛的一次性連結碼。
 *
 * - `codeHash` 是 sha256（`hashCode`），DB 裡沒有明碼。
 * - `usedAt` 讓碼只能換一次 token：exchange 端點用條件式 `findOneAndUpdate({ codeHash, usedAt: null, … })`
 *   原子地取走它，兩個同時到達的請求只有一個會成功。
 * - `expiresAt` 上有 TTL 索引讓 Mongo 自己清；TTL 清理會慢最多 60 秒，所以查詢時也比對時間。
 */
const figmaLinkCodeSchema = new mongoose.Schema({
  codeHash: { type: String, required: true, unique: true },
  userId: { type: String, required: true },   // StudioCore SSO 的 sub（使用者 _id 字串）
  userName: { type: String, default: '' },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } })

figmaLinkCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

type FigmaLinkCodeDoc = mongoose.InferSchemaType<typeof figmaLinkCodeSchema>

// 集合名稱沿用 studio-core 的預設（小寫複數），舊資料可以直接匯入。
export default (mongoose.models.FigmaLinkCode as mongoose.Model<FigmaLinkCodeDoc> | undefined)
  || mongoose.model<FigmaLinkCodeDoc>('FigmaLinkCode', figmaLinkCodeSchema)
