import mongoose from 'mongoose'

/** access／refresh token（集合 dcsn_oauth_tokens）：只存雜湊；同一次同意（grantId）發出的 token 共用 grantId。 */
const schema = new mongoose.Schema({
  hash: { type: String, required: true, unique: true },
  kind: { type: String, required: true, enum: ['access', 'refresh'] },
  grantId: { type: String, required: true, index: true },
  clientId: { type: String, required: true },
  sub: { type: String, required: true, index: true },
  name: { type: String, default: '' },
  expiresAt: { type: Date, required: true },
  /** 整條連線的絕對到期時間（GRANT_MAX_AGE_MS） */
  grantExpiresAt: { type: Date, default: null },
  rotatedAt: { type: Date, default: null },
  revokedAt: { type: Date, default: null },
  lastUsedAt: { type: Date, default: null },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: 'dcsn_oauth_tokens' })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnOauthToken as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnOauthToken', schema)
