// 操作紀錄：只新增，不提供修改與刪除。
import mongoose from 'mongoose'

const AuditEntrySchema = new mongoose.Schema(
  {
    at: { type: Date, required: true, default: () => new Date() },
    actor: { sub: { type: String, required: true }, name: { type: String, required: true } },
    module: { type: String, required: true },
    action: { type: String, required: true },
    target: { type: String, required: true },
    changes: { type: mongoose.Schema.Types.Mixed },
    result: { type: String, enum: ['ok', 'error'], required: true },
    errorCode: { type: String },
    ip: { type: String, default: '' },
  },
  { versionKey: false },
)
type AuditDoc = mongoose.InferSchemaType<typeof AuditEntrySchema>

AuditEntrySchema.index({ at: -1 })
AuditEntrySchema.index({ target: 1, at: -1 })
AuditEntrySchema.index({ 'actor.sub': 1, at: -1 })

export const AuditEntry = (mongoose.models.AuditEntry as mongoose.Model<AuditDoc> | undefined)
  || mongoose.model<AuditDoc>('AuditEntry', AuditEntrySchema, 'audit_entries')
