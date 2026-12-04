import mongoose from 'mongoose'

const viewportResult = new mongoose.Schema({
  ok: { type: Boolean, required: true },
  error: String,
  nodeCount: { type: Number, default: 0 },
  pageHeight: { type: Number, default: 0 },
}, { _id: false })

const uploadFile = new mongoose.Schema({
  viewport: { type: String, enum: ['desktop', 'mobile', 'auto'] },
  fileName: String,
  bytes: Number,
}, { _id: false })

const figmaCaptureSchema = new mongoose.Schema({
  url: { type: String, required: true },
  source: { type: String, enum: ['url', 'upload'], default: 'url' },
  label: String,                         // 上傳：頁面名稱；網址擷取不設
  uploadFiles: { type: [uploadFile], default: undefined },
  batchId: String,                       // 同一次上傳的擷取共用
  status: { type: String, enum: ['queued', 'running', 'done', 'failed'], default: 'queued' },
  progress: {
    step: { type: String, enum: ['queued', 'desktop', 'mobile', 'images', 'saving', 'done'], default: 'queued' },
    message: String,
  },
  error: String,
  importCode: { type: String, required: true, unique: true },
  createdByUserId: { type: String, required: true },   // StudioCore SSO 的 sub（使用者 _id 字串）
  createdByName: { type: String, required: true },
  viewports: {
    desktop: { type: viewportResult },
    mobile: { type: viewportResult },
  },
  fonts: { type: [mongoose.Schema.Types.Mixed], default: [] },
  imageCount: { type: Number, default: 0 },
  failedImageCount: { type: Number, default: 0 },
  totalBytes: { type: Number, default: 0 },
  startedAt: Date,
  finishedAt: Date,
}, { timestamps: true })

figmaCaptureSchema.index({ createdByUserId: 1, createdAt: -1 })
figmaCaptureSchema.index({ createdAt: 1 })
figmaCaptureSchema.index({ batchId: 1 })

type FigmaCaptureDoc = mongoose.InferSchemaType<typeof figmaCaptureSchema>

// 集合名稱沿用 studio-core 的預設（小寫複數），舊資料可以直接匯入。
export default (mongoose.models.FigmaCapture as mongoose.Model<FigmaCaptureDoc> | undefined)
  || mongoose.model<FigmaCaptureDoc>('FigmaCapture', figmaCaptureSchema)
