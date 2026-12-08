import mongoose from 'mongoose'

/** 授權請求（集合 dcsn_oauth_requests）：/oauth/authorize 收到後暫存，使用者同意前有效 10 分鐘。 */
const schema = new mongoose.Schema({
  requestId: { type: String, required: true, unique: true },
  clientId: { type: String, required: true },
  redirectUri: { type: String, required: true },
  state: { type: String, default: '' },
  codeChallenge: { type: String, required: true },
  resource: { type: String, default: '' },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 3600 } },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: 'dcsn_oauth_requests' })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnOauthRequest as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnOauthRequest', schema)
