import mongoose from 'mongoose'

/** 授權碼（集合 dcsn_oauth_codes）：只存雜湊，10 分鐘有效、只能用一次。 */
const schema = new mongoose.Schema({
  codeHash: { type: String, required: true, unique: true },
  clientId: { type: String, required: true },
  redirectUri: { type: String, required: true },
  codeChallenge: { type: String, required: true },
  resource: { type: String, default: '' },
  sub: { type: String, required: true },
  name: { type: String, default: '' },
  grantId: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 3600 } },
  usedAt: { type: Date, default: null },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: 'dcsn_oauth_codes' })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnOauthCode as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnOauthCode', schema)
