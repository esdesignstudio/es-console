// 監控項目。集合名稱與 _id 沿用 studio-core，資料可以直接匯入；關聯只存 Studio Core 的 id 字串。
import mongoose from 'mongoose'
import { MONITOR_CATEGORIES } from '../../shared/types'

const MonitoredSiteSchema = new mongoose.Schema({
  name: { type: String, required: true },
  url: { type: String, required: true },
  enabled: { type: Boolean, required: true, default: true },
  category: { type: String, enum: MONITOR_CATEGORIES, required: true, default: 'other' },
  projectId: { type: String, default: null },
  customerId: { type: String, default: null },
  notes: { type: String, default: '' },
  /** SSO 的 sub（studio-core 的使用者 id） */
  createdBy: { type: String, default: null },
}, { timestamps: true, versionKey: false })
export type MonitoredSiteDoc = mongoose.InferSchemaType<typeof MonitoredSiteSchema>

export const MonitoredSite = (mongoose.models.MonitoredSite as mongoose.Model<MonitoredSiteDoc> | undefined)
  || mongoose.model<MonitoredSiteDoc>('MonitoredSite', MonitoredSiteSchema, 'monitoredsites')
