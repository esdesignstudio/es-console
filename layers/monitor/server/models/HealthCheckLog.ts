// 檢查紀錄：只新增，1 年後由 TTL 索引自動刪除。
// 改期限時，已經存在的索引不會跟著變，要另外用 collMod 改（deploy/monitor-sync.sh history 會改）。
import mongoose from 'mongoose'

const HealthCheckLogSchema = new mongoose.Schema({
  siteId: { type: mongoose.Schema.Types.ObjectId, required: true },
  url: { type: String, required: true },
  checkedAt: { type: Date, required: true },
  /** scheduled 才拿來判斷要不要通知 */
  source: { type: String, enum: ['scheduled', 'manual'], required: true },
  status: { type: String, enum: ['up', 'warning', 'down'], required: true },
  httpStatus: { type: Number },
  responseMs: { type: Number },
  redirectCount: { type: Number },
  finalUrl: { type: String },
  tlsIssuer: { type: String },
  tlsExpiresAt: { type: Date },
  tlsDaysUntilExpiry: { type: Number },
  server: { type: String },
  title: { type: String },
  error: { type: String },
}, { versionKey: false })
export type HealthCheckLogDoc = mongoose.InferSchemaType<typeof HealthCheckLogSchema>

HealthCheckLogSchema.index({ checkedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 365 })
HealthCheckLogSchema.index({ siteId: 1, checkedAt: -1 })

export const HealthCheckLog = (mongoose.models.HealthCheckLog as mongoose.Model<HealthCheckLogDoc> | undefined)
  || mongoose.model<HealthCheckLogDoc>('HealthCheckLog', HealthCheckLogSchema, 'healthchecklogs')
