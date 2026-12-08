import mongoose from 'mongoose'

/** 臘腸狗站台登錄（集合 dcsn_sites）。密碼只存加密後的 passwordEnc。 */
const dcsnSiteSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, match: /^[a-z0-9-]{2,40}$/ },
  name: { type: String, required: true },
  env: { type: String, required: true, enum: ['test', 'prod'] },
  backendUrl: { type: String, required: true },
  username: { type: String, required: true },
  passwordEnc: { type: String, required: true },
  enabledUntil: { type: Date, default: null },
  createdBy: { sub: { type: String, required: true }, name: { type: String, default: '' } },
}, { timestamps: true, collection: 'dcsn_sites' })

type DcsnSiteDoc = mongoose.InferSchemaType<typeof dcsnSiteSchema>

export default (mongoose.models.DcsnSite as mongoose.Model<DcsnSiteDoc> | undefined)
  || mongoose.model<DcsnSiteDoc>('DcsnSite', dcsnSiteSchema)
