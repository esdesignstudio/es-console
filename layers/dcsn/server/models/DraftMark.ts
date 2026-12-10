import mongoose from 'mongoose'

/**
 * 草稿標記（集合 dcsn_draft_marks）：console 每次寫入草稿後，記下當時草稿的指紋（version + 內容雜湊）與寫入者。
 * 下次寫入時指紋與寫入者都相同，才視為「自己的草稿」；其他情況一律當成別人的草稿擋下。
 * itemId 沒有（single）時存空字串，讓唯一索引好用。
 */
const schema = new mongoose.Schema({
  siteId: { type: String, required: true },
  kind: { type: String, required: true, enum: ['single', 'collection'] },
  contentId: { type: String, required: true },
  itemId: { type: String, default: '' },
  lang: { type: String, required: true },
  version: { type: Number, required: true },
  hash: { type: String, required: true },
  sub: { type: String, required: true },
}, { timestamps: { createdAt: false, updatedAt: true }, collection: 'dcsn_draft_marks' })

schema.index({ siteId: 1, kind: 1, contentId: 1, itemId: 1, lang: 1 }, { unique: true })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnDraftMark as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnDraftMark', schema)
