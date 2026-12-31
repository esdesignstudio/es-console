// 最後一次從 Studio Core 讀到的客戶與專案名稱，只有一份；Studio Core 停機時沿用。
import mongoose from 'mongoose'

const MonitorDirectorySchema = new mongoose.Schema({
  _id: { type: String, required: true },
  data: { type: mongoose.Schema.Types.Mixed, required: true },
  fetchedAt: { type: Date, required: true },
}, { versionKey: false })
type MonitorDirectoryDoc = mongoose.InferSchemaType<typeof MonitorDirectorySchema>

export const MonitorDirectory = (mongoose.models.MonitorDirectory as mongoose.Model<MonitorDirectoryDoc> | undefined)
  || mongoose.model<MonitorDirectoryDoc>('MonitorDirectory', MonitorDirectorySchema, 'monitordirectories')
