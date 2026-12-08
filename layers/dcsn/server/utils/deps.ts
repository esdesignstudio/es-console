// 路由共用：組出各 service 的依賴（Nitro 自動匯入）。
import type { H3Event } from 'h3'
import { createError } from 'h3'
import mongoose from 'mongoose'
import { connectDb } from '../../../../server/utils/db'
import { ensureAuditStore, recordAudit, requestIp } from '../../../../server/utils/audit'
import type { ConsoleUser } from '../../../../server/utils/session'
import DcsnSite from '../models/DcsnSite'
import { dcsnSecretKey } from './secret'
import { verifyLoginWith, type SiteDoc, type SiteInsert, type SiteRepo, type SitesDeps } from './sites'

/** 目前只有站台；之後的 OAuth、快照、計畫等 service 依賴加在這裡。 */
export type DcsnDeps = SitesDeps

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

export function dcsnDepsOf(event: H3Event, user: ConsoleUser): DcsnDeps {
  const key = dcsnSecretKey()
  return {
    repo: mongoSiteRepo(),
    audit: recordAudit,
    ensureAuditStore,
    actor: { sub: user.sub, name: user.name },
    ip: requestIp(event),
    key,
    verifyLogin: cred => verifyLoginWith(key, cred),
  }
}
