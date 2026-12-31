import type { MonitorDirectoryResponse } from '../../../shared/types'
import { syncDirectory } from '../../utils/monitorStore'

// 新增、編輯視窗的客戶與專案下拉選項。
export default defineEventHandler(async (event): Promise<MonitorDirectoryResponse> => {
  await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { data, fresh } = await syncDirectory()
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'zh-Hant')
  return { customers: [...(data?.customers ?? [])].sort(byName), projects: [...(data?.projects ?? [])].sort(byName), fresh }
})
