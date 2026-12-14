// 路由共用：組出各 service 的依賴（Nitro 自動匯入）。
import type { H3Event } from 'h3'
import { createError } from 'h3'
import mongoose from 'mongoose'
import { connectDb } from '../../../../server/utils/db'
import { ensureAuditStore, recordAudit, requestIp } from '../../../../server/utils/audit'
import type { ConsoleUser } from '../../../../server/utils/session'
import DcsnSite from '../models/DcsnSite'
import OauthClient from '../models/OauthClient'
import OauthRequest from '../models/OauthRequest'
import OauthCode from '../models/OauthCode'
import OauthToken from '../models/OauthToken'
import MediaDrop from '../models/MediaDrop'
import DraftMark from '../models/DraftMark'
import ContentSnapshot from '../models/ContentSnapshot'
import SchemaPlan from '../models/SchemaPlan'
import SchemaBackup from '../models/SchemaBackup'
import type { DraftMarkDoc, DraftMarkRepo, SnapshotDoc, SnapshotRepo } from './content'
import type { AuthzAudit } from './oauth/authorize'
import type { ClientDoc } from './oauth/clients'
import type { CodeDoc, OauthRepo, RequestDoc, TokenDoc } from './oauth/token'
import { UNEXECUTED_PLAN_STATUSES, type CleanupStore } from './cleanup'
import { fsDropFiles, type DropDoc, type DropFiles, type DropRepo } from './media'
import type { SchemaBackupDoc, SchemaBackupRepo, SchemaPlanDoc, SchemaPlanRepo } from './schemaPlans'
import { dcsnSecretKey } from './secret'
import { verifyLoginWith, type SiteDoc, type SiteInsert, type SiteRepo, type SitesDeps } from './sites'

/** 站台依賴，加上內容寫入用的草稿標記與快照、上傳區、schema 計畫與備份的儲存層。now 只給測試注入時間（schema 計畫的期限）。 */
export type DcsnDeps = SitesDeps & {
  marks: DraftMarkRepo
  snapshots: SnapshotRepo
  drops: DropRepo
  files: DropFiles
  plans: SchemaPlanRepo
  backups: SchemaBackupRepo
  now?: () => Date
}

function toDoc(r: any): SiteDoc {
  return {
    id: String(r._id), key: r.key, name: r.name, env: r.env, backendUrl: r.backendUrl, username: r.username,
    passwordEnc: r.passwordEnc, enabledUntil: r.enabledUntil ?? null,
    createdBy: { sub: r.createdBy?.sub ?? '', name: r.createdBy?.name ?? '' },
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  }
}

export function mongoSiteRepo(): SiteRepo {
  return {
    async findById(id) {
      if (!mongoose.isValidObjectId(id)) return null
      await connectDb()
      const r = await DcsnSite.findById(id).lean()
      return r ? toDoc(r) : null
    },
    async findByKey(key) {
      await connectDb()
      const r = await DcsnSite.findOne({ key }).lean()
      return r ? toDoc(r) : null
    },
    async list() {
      await connectDb()
      return (await DcsnSite.find().sort({ createdAt: 1 }).lean()).map(toDoc)
    },
    async insert(doc: SiteInsert) {
      await connectDb()
      try {
        return toDoc((await DcsnSite.create(doc)).toObject())
      } catch (e) {
        if ((e as { code?: number })?.code === 11000) throw createError({ statusCode: 409, statusMessage: 'conflict', message: '這個站台代號已經有人用了' })
        throw e
      }
    },
    async update(id, patch) {
      if (!mongoose.isValidObjectId(id)) return null
      await connectDb()
      const r = await DcsnSite.findByIdAndUpdate(id, { $set: patch }, { new: true }).lean()
      return r ? toDoc(r) : null
    },
  }
}

const markFilter = (k: { siteId: string, kind: string, id: string, itemId?: string, lang: string }) =>
  ({ siteId: k.siteId, kind: k.kind, contentId: k.id, itemId: k.itemId ?? '', lang: k.lang })

const markOf = (r: any): DraftMarkDoc => ({
  id: String(r._id), siteId: r.siteId, kind: r.kind, contentId: r.contentId, itemId: r.itemId ?? '', lang: r.lang,
  version: r.version, hash: r.hash, sub: r.sub, updatedAt: r.updatedAt,
})

export function mongoDraftMarkRepo(): DraftMarkRepo {
  return {
    async find(key) {
      await connectDb()
      const r = await DraftMark.findOne(markFilter(key)).lean()
      return r ? markOf(r) : null
    },
    async upsert(key, value) {
      await connectDb()
      await DraftMark.updateOne(markFilter(key), { $set: value }, { upsert: true })
    },
    async remove(key) {
      await connectDb()
      await DraftMark.deleteOne(markFilter(key))
    },
  }
}

const snapshotOf = (r: any): SnapshotDoc => ({
  id: String(r._id), siteId: r.siteId, kind: r.kind, contentId: r.contentId, itemId: r.itemId ?? '', lang: r.lang,
  action: r.action, before: r.before ?? null, actor: { sub: r.actor?.sub ?? '', name: r.actor?.name ?? '' },
  afterVersion: r.afterVersion ?? null, restoredAt: r.restoredAt ?? null,
  restoredBy: r.restoredBy?.sub ? { sub: r.restoredBy.sub, name: r.restoredBy.name ?? '' } : null, createdAt: r.createdAt,
})

export function mongoSnapshotRepo(): SnapshotRepo {
  return {
    async insert(doc) {
      await connectDb()
      return snapshotOf((await ContentSnapshot.create(doc)).toObject())
    },
    async setAfterVersion(id, version) {
      if (!mongoose.isValidObjectId(id)) return
      await connectDb()
      await ContentSnapshot.updateOne({ _id: id }, { $set: { afterVersion: version } })
    },
    async findById(id) {
      if (!mongoose.isValidObjectId(id)) return null
      await connectDb()
      const r = await ContentSnapshot.findById(id).lean()
      return r ? snapshotOf(r) : null
    },
    async list({ siteId, skip, limit }) {
      await connectDb()
      const rows = await ContentSnapshot.find(siteId ? { siteId } : {}).select('-before').sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean()
      return rows.map((r) => { const { before: _b, ...rest } = snapshotOf(r); return rest })
    },
    async markRestored(id, by, at) {
      if (!mongoose.isValidObjectId(id)) return
      await connectDb()
      await ContentSnapshot.updateOne({ _id: id }, { $set: { restoredAt: at, restoredBy: by } })
    },
  }
}

const dropOf = (r: any): DropDoc => ({
  id: String(r._id), code: r.code, ownerSub: r.ownerSub, ownerName: r.ownerName ?? '', filename: r.filename, contentType: r.contentType,
  size: r.size, path: r.path, expiresAt: r.expiresAt, createdAt: r.createdAt, uploadedTo: Array.isArray(r.uploadedTo) ? r.uploadedTo.map(String) : [],
})

export function mongoDropRepo(): DropRepo {
  return {
    async insert(doc) {
      await connectDb()
      try {
        return dropOf((await MediaDrop.create(doc)).toObject())
      } catch (e) {
        if ((e as { code?: number })?.code === 11000) return null // 代碼撞號，呼叫端重新產生
        throw e
      }
    },
    async findByCode(code, now) {
      await connectDb()
      const r = await MediaDrop.findOne({ code, expiresAt: { $gt: now } }).lean()
      return r ? dropOf(r) : null
    },
    async listByOwner(sub, now) {
      await connectDb()
      return (await MediaDrop.find({ ownerSub: sub, expiresAt: { $gt: now } }).sort({ createdAt: -1 }).lean()).map(dropOf)
    },
    async listExpired(now) {
      await connectDb()
      return (await MediaDrop.find({ expiresAt: { $lte: now } }).lean()).map(dropOf)
    },
    async remove(id) {
      if (!mongoose.isValidObjectId(id)) return
      await connectDb()
      await MediaDrop.deleteOne({ _id: id })
    },
    async markUploaded(id, siteKey) {
      if (!mongoose.isValidObjectId(id)) return
      await connectDb()
      await MediaDrop.updateOne({ _id: id }, { $addToSet: { uploadedTo: siteKey } })
    },
  }
}

const planOf = (r: any): SchemaPlanDoc => ({
  id: String(r._id), planId: r.planId, siteId: r.siteId, kind: r.kind, contentId: r.contentId,
  changes: r.changes ?? null, taxonomy: r.taxonomy ?? null, beforeHash: r.beforeHash, after: r.after, meta: r.meta ?? null,
  summary: r.summary, affected: r.affected, proposer: { sub: r.proposer?.sub ?? '', name: r.proposer?.name ?? '' },
  status: r.status, approvedAt: r.approvedAt ?? null, executingAt: r.executingAt ?? null, executedAt: r.executedAt ?? null, backupId: r.backupId ?? null,
  error: r.error ?? null, createdAt: r.createdAt, expiresAt: r.expiresAt,
})

export function mongoSchemaPlanRepo(): SchemaPlanRepo {
  return {
    async insert(doc) {
      await connectDb()
      try {
        return planOf((await SchemaPlan.create(doc)).toObject())
      } catch (e) {
        if ((e as { code?: number })?.code === 11000) return null // planId 撞號，呼叫端重新產生
        throw e
      }
    },
    async findByPlanId(planId) {
      await connectDb()
      const r = await SchemaPlan.findOne({ planId: String(planId) }).lean()
      return r ? planOf(r) : null
    },
    // 條件式 findOneAndUpdate：狀態轉換是原子的（同一個計畫不會被執行兩次）
    async transition(planId, from, patch, notExpiredAt) {
      await connectDb()
      const r = await SchemaPlan.findOneAndUpdate(
        { planId: String(planId), status: { $in: from }, ...(notExpiredAt ? { expiresAt: { $gt: notExpiredAt } } : {}) },
        { $set: patch },
        { new: true },
      ).lean()
      return r ? planOf(r) : null
    },
  }
}

const backupOf = (r: any): SchemaBackupDoc => ({
  id: String(r._id), siteId: r.siteId, kind: r.kind, contentId: r.contentId, schema: r.schemaBody, meta: r.meta ?? null,
  reason: r.reason, actor: { sub: r.actor?.sub ?? '', name: r.actor?.name ?? '' }, createdAt: r.createdAt,
})

export function mongoSchemaBackupRepo(): SchemaBackupRepo {
  return {
    async insert(doc) {
      await connectDb()
      const { schema, ...rest } = doc
      return backupOf((await SchemaBackup.create({ ...rest, schemaBody: schema })).toObject())
    },
    async findById(id) {
      if (!mongoose.isValidObjectId(id)) return null
      await connectDb()
      const r = await SchemaBackup.findById(id).lean()
      return r ? backupOf(r) : null
    },
    async listRecent({ siteId, limit }) {
      await connectDb()
      const rows = await SchemaBackup.find(siteId ? { siteId } : {}).select('-schemaBody -meta').sort({ createdAt: -1 }).limit(limit).lean()
      return rows.map((r) => {
        const { schema: _s, meta: _m, ...rest } = backupOf(r)
        return rest
      })
    },
  }
}

/** 每日清理要刪的 OAuth 資料、過期快照、schema 備份與計畫。 */
export function mongoCleanupStore(): CleanupStore {
  return {
    async deleteExpiredOauthRequests(now) {
      await connectDb()
      return (await OauthRequest.deleteMany({ expiresAt: { $lt: now } })).deletedCount ?? 0
    },
    async deleteExpiredOauthCodes(now) {
      await connectDb()
      return (await OauthCode.deleteMany({ expiresAt: { $lt: now } })).deletedCount ?? 0
    },
    async deleteStaleTokens(c) {
      await connectDb()
      const r = await OauthToken.deleteMany({
        $or: [
          { kind: 'access', expiresAt: { $lt: c.accessExpiredBefore } },
          { kind: 'refresh', expiresAt: { $lt: c.refreshExpiredBefore } },
          { kind: 'refresh', revokedAt: { $lt: c.refreshRevokedBefore } },
        ],
      })
      return r.deletedCount ?? 0
    },
    async deleteSnapshotsBefore(cutoff) {
      await connectDb()
      return (await ContentSnapshot.deleteMany({ createdAt: { $lt: cutoff } })).deletedCount ?? 0
    },
    async deleteSchemaBackupsBefore(cutoff) {
      await connectDb()
      return (await SchemaBackup.deleteMany({ createdAt: { $lt: cutoff } })).deletedCount ?? 0
    },
    async deleteStaleSchemaPlans(c) {
      await connectDb()
      const r = await SchemaPlan.deleteMany({
        $or: [
          { status: { $in: UNEXECUTED_PLAN_STATUSES }, expiresAt: { $lt: c.unexecutedExpiredBefore } },
          { status: { $nin: UNEXECUTED_PLAN_STATUSES }, createdAt: { $lt: c.finishedBefore } },
        ],
      })
      return r.deletedCount ?? 0
    },
  }
}

export function dcsnDepsOf(event: H3Event, user: ConsoleUser): DcsnDeps {
  const key = dcsnSecretKey()
  return {
    repo: mongoSiteRepo(),
    marks: mongoDraftMarkRepo(),
    snapshots: mongoSnapshotRepo(),
    drops: mongoDropRepo(),
    files: fsDropFiles(),
    plans: mongoSchemaPlanRepo(),
    backups: mongoSchemaBackupRepo(),
    audit: recordAudit,
    ensureAuditStore,
    actor: { sub: user.sub, name: user.name },
    ip: requestIp(event),
    key,
    verifyLogin: cred => verifyLoginWith(key, cred),
  }
}

// ---- OAuth ----

const clientOf = (r: any): ClientDoc => ({ id: String(r._id), clientId: r.clientId, clientName: r.clientName, redirectUris: r.redirectUris, createdAt: r.createdAt })
const requestOf = (r: any): RequestDoc => ({
  id: String(r._id), requestId: r.requestId, clientId: r.clientId, redirectUri: r.redirectUri, state: r.state ?? '',
  codeChallenge: r.codeChallenge, resource: r.resource ?? '', expiresAt: r.expiresAt,
})
const codeOf = (r: any): CodeDoc => ({
  id: String(r._id), codeHash: r.codeHash, clientId: r.clientId, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge,
  ...(r.resource ? { resource: r.resource } : {}), sub: r.sub, name: r.name ?? '', grantId: r.grantId, expiresAt: r.expiresAt, usedAt: r.usedAt ?? null,
})
const tokenOf = (r: any): TokenDoc => ({
  id: String(r._id), hash: r.hash, kind: r.kind, grantId: r.grantId, clientId: r.clientId, sub: r.sub, name: r.name ?? '',
  expiresAt: r.expiresAt, grantExpiresAt: r.grantExpiresAt ?? null, rotatedAt: r.rotatedAt ?? null, revokedAt: r.revokedAt ?? null, lastUsedAt: r.lastUsedAt ?? null, createdAt: r.createdAt,
})

export function mongoOauthRepo(): OauthRepo {
  return {
    clients: {
      async insert(doc) {
        await connectDb()
        return clientOf((await OauthClient.create(doc)).toObject())
      },
      async findByClientId(clientId) {
        await connectDb()
        const r = await OauthClient.findOne({ clientId }).lean()
        return r ? clientOf(r) : null
      },
    },
    requests: {
      async insert(doc) {
        await connectDb()
        return requestOf((await OauthRequest.create(doc)).toObject())
      },
      async find(requestId, now) {
        await connectDb()
        const r = await OauthRequest.findOne({ requestId, expiresAt: { $gt: now } }).lean()
        return r ? requestOf(r) : null
      },
      async take(requestId, now) {
        await connectDb()
        const r = await OauthRequest.findOneAndDelete({ requestId, expiresAt: { $gt: now } }).lean()
        return r ? requestOf(r) : null
      },
    },
    codes: {
      async insert(doc) {
        await connectDb()
        return codeOf((await OauthCode.create(doc)).toObject())
      },
      // 條件式 findOneAndUpdate：原子取走授權碼（寫法同 figma-plugin/exchange）。
      async consume(codeHash, now) {
        await connectDb()
        const r = await OauthCode.findOneAndUpdate(
          { codeHash, usedAt: null, expiresAt: { $gt: now } },
          { $set: { usedAt: now } },
          { new: true },
        ).lean()
        return r ? codeOf(r) : null
      },
    },
    tokens: {
      async insert(doc) {
        await connectDb()
        return tokenOf((await OauthToken.create(doc)).toObject())
      },
      async findByHash(hash) {
        await connectDb()
        const r = await OauthToken.findOne({ hash }).lean()
        return r ? tokenOf(r) : null
      },
      async markRotated(hash, now) {
        await connectDb()
        const r = await OauthToken.findOneAndUpdate(
          { hash, kind: 'refresh', rotatedAt: null, revokedAt: null, expiresAt: { $gt: now } },
          { $set: { rotatedAt: now } },
          { new: true },
        ).lean()
        return r ? tokenOf(r) : null
      },
      async revokeGrant(grantId, now) {
        await connectDb()
        await OauthToken.updateMany({ grantId, revokedAt: null }, { $set: { revokedAt: now } })
      },
      async touch(hash, now) {
        await connectDb()
        await OauthToken.updateOne({ hash }, { $set: { lastUsedAt: now } })
      },
      async listBySub(sub) {
        await connectDb()
        return (await OauthToken.find({ sub, revokedAt: null }).lean()).map(tokenOf)
      },
      async listLive(now) {
        await connectDb()
        return (await OauthToken.find({ revokedAt: null, expiresAt: { $gt: now } }).lean()).map(tokenOf)
      },
      async listLiveByGrant(grantId) {
        await connectDb()
        return (await OauthToken.find({ grantId, revokedAt: null }).lean()).map(tokenOf)
      },
    },
  }
}

/** 同意頁與撤銷連線寫操作紀錄用的依賴。 */
export function oauthAuditOf(event: H3Event): AuthzAudit {
  return { audit: recordAudit, ensureAuditStore, ip: requestIp(event) }
}
