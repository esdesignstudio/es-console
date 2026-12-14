import mongoose from 'mongoose'

/**
 * 上傳區（集合 dcsn_media_drops）：PM 把檔案丟到 console 頁面，之後在 AI 對話裡用 6 碼代碼引用。
 * 檔案本體存在 uploads/dcsn-drops/<檔案 id>（不是使用者給的檔名）；紀錄與檔案 7 天後由每日排程刪除。
 */
const schema = new mongoose.Schema({
  code: { type: String, required: true, unique: true },
  ownerSub: { type: String, required: true, index: true },
  ownerName: { type: String, default: '' },
  filename: { type: String, required: true },
  contentType: { type: String, required: true },
  size: { type: Number, required: true },
  path: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: true },
  /** 已經用這個檔案上傳過的站台代號（AI 用來判斷哪些是新丟的，避免重複上傳）。 */
  uploadedTo: { type: [String], default: [] },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: 'dcsn_media_drops' })

type Doc = mongoose.InferSchemaType<typeof schema>

export default (mongoose.models.DcsnMediaDrop as mongoose.Model<Doc> | undefined)
  || mongoose.model<Doc>('DcsnMediaDrop', schema)
