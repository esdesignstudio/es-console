import mongoose from 'mongoose'

/** OAuth 動態註冊的用戶端（集合 dcsn_oauth_clients）。只收公開用戶端（不用 secret，靠 PKCE）。 */
const schema = new mongoose.Schema({
  clientId: { type: String, required: true, unique: true },
  clientName: { type: String, required: true },
  redirectUris: { type: [String], required: true },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: 'dcsn_oauth_clients' })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnOauthClient as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnOauthClient', schema)
