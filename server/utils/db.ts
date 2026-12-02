// MongoDB 連線：第一次用到才連，整個程序只連一次。
import mongoose from 'mongoose'

let connecting: Promise<typeof mongoose> | null = null

export function connectDb(): Promise<typeof mongoose> {
  if (!connecting) {
    const uri = String(useRuntimeConfig().mongodbUri || '')
    if (!uri) return Promise.reject(new Error('NUXT_MONGODB_URI 未設定'))
    connecting = mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 }).catch((e) => {
      connecting = null // 連不上就清掉，下次再試
      throw e
    })
  }
  return connecting
}
