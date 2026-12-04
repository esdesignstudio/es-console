import mongoose from 'mongoose'

/**
 * Figma 外掛的長效 token（網頁轉 Figma）。
 *
 * - token 本身是 JWT（`signPluginToken`），用衍生金鑰簽，**DB 不存 token 字串**，只存 `tokenId`。
 * - JWT 沒有過期時間；撤銷靠 `revokedAt`——`verifyPluginToken` 每次都查這筆紀錄。
 */
const figmaPluginTokenSchema = new mongoose.Schema({
  tokenId: { type: String, required: true, unique: true },
  userId: { type: String, required: true },   // StudioCore SSO 的 sub（使用者 _id 字串）
  userName: { type: String, default: '' },   // console 沒有使用者資料庫，連結時記下名字給外掛顯示
  label: { type: String, required: true, default: 'Figma 外掛' },
  lastUsedAt: { type: Date, default: null },
  revokedAt: { type: Date, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } })

figmaPluginTokenSchema.index({ userId: 1, createdAt: -1 })

type FigmaPluginTokenDoc = mongoose.InferSchemaType<typeof figmaPluginTokenSchema>

// 集合名稱沿用 studio-core 的預設（小寫複數），舊資料可以直接匯入。
export default (mongoose.models.FigmaPluginToken as mongoose.Model<FigmaPluginTokenDoc> | undefined)
  || mongoose.model<FigmaPluginTokenDoc>('FigmaPluginToken', figmaPluginTokenSchema)
