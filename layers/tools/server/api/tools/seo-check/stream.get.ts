// SEO 檢查（SSE）：讀 robots.txt → 找 sitemap → 逐頁檢查，邊做邊推進度，最後存一筆歷史。
// 移植自 studio-core；差別是所有對外連線都經過 ssrf.ts（只准連公開網路）。
import { createEventStream } from 'h3'
import { connectDb } from '../../../../../../server/utils/db'
import { SeoCheckHistory } from '../../../models/SeoCheckHistory'
import { assertPublicUrl } from '../../../utils/ssrf'
import {
  fetchText,
  collectSitemapUrls,
  extractSitemapDirectives,
  buildSitemapCandidateUrls,
  isDirectSitemapUrl,
  checkPage,
  runConcurrent,
  buildReport,
  capPageUrls,
  MAX_CRAWL_PAGES,
  type PageCheckResult,
  type SitemapCollectResult,
} from '../../../utils/seoCheck'

const CONCURRENCY = 5

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)

  const rawUrl = String(getQuery(event).url || '').trim()
  let origin: string
  let baseUrl: string
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad protocol')
    origin = parsed.origin
    // 保留使用者輸入的路徑前綴（例如 https://host/melt），sitemap.xml 要相對這個路徑抓。
    baseUrl = rawUrl.replace(/\/+$/, '')
  } catch {
    throw createError({ statusCode: 400, statusMessage: '網址格式不正確' })
  }
  try {
    await assertPublicUrl(rawUrl)
  } catch {
    throw createError({ statusCode: 400, statusMessage: '只能檢查公開網站（內網與本機位址不開放）' })
  }

  const stream = createEventStream(event)
  let aborted = false
  stream.onClosed(() => { aborted = true })

  const run = async () => {
    try {
      const robotsRes = await fetchText(`${origin}/robots.txt`)
      await stream.push({ event: 'robots', data: JSON.stringify({ ok: robotsRes.ok, status: robotsRes.status }) })
      if (aborted) return

      // 輸入精準的 sitemap 檔案路徑（.xml 結尾）就只抓那個；否則依 robots.txt 的 Sitemap: 宣告，
      // 再退回慣例路徑 <網址>/sitemap.xml。
      let candidateUrls: string[]
      if (isDirectSitemapUrl(rawUrl)) {
        candidateUrls = [rawUrl]
      } else {
        const declaredSitemaps = robotsRes.ok ? extractSitemapDirectives(robotsRes.body) : []
        candidateUrls = buildSitemapCandidateUrls(declaredSitemaps, `${baseUrl}/sitemap.xml`)
      }

      let sitemapUrl = candidateUrls[0] as string
      let sitemapResult: SitemapCollectResult = { ok: false, status: 0, urls: [] }
      for (const candidate of candidateUrls) {
        sitemapUrl = candidate
        sitemapResult = await collectSitemapUrls(candidate)
        if (sitemapResult.ok) break
      }

      if (!sitemapResult.ok) {
        await stream.push({
          event: 'fatal',
          data: JSON.stringify({ message: `sitemap 無法讀取，已嘗試：${candidateUrls.join('、')}` }),
        })
        return
      }

      const { pageUrls, truncated } = capPageUrls(sitemapResult.urls, MAX_CRAWL_PAGES)
      await stream.push({
        event: 'sitemap',
        data: JSON.stringify({ total: pageUrls.length, sitemapTotal: sitemapResult.urls.length, truncated, sitemapUrl }),
      })
      if (aborted) return

      let doneCount = 0
      const pageResults = await runConcurrent(pageUrls, CONCURRENCY, async (pageUrl): Promise<PageCheckResult | null> => {
        if (aborted) return null
        const result = await checkPage(pageUrl)
        doneCount++
        if (!aborted) {
          await stream.push({ event: 'progress', data: JSON.stringify({ done: doneCount, total: pageUrls.length, url: pageUrl }) })
        }
        return result
      })
      if (aborted) return

      const validResults = pageResults.filter((r): r is PageCheckResult => r !== null)
      const report = buildReport(sitemapUrl, robotsRes.ok, robotsRes.status, validResults)

      try {
        await connectDb()
        await SeoCheckHistory.create({
          targetUrl: rawUrl,
          checkedByUserId: user.sub,
          checkedByName: user.name,
          totalPages: report.totalPages,
          robotsOk: report.robotsOk,
          ruleSummary: report.ruleSummary,
          report,
        })
      } catch (e) {
        console.warn('[es-console] SEO 檢查歷史寫入失敗（不影響本次結果）', e instanceof Error ? e.message : 'unknown')
      }

      await stream.push({ event: 'done', data: JSON.stringify(report) })
    } catch (e) {
      if (!aborted) {
        await stream.push({ event: 'fatal', data: JSON.stringify({ message: e instanceof Error ? e.message : '未知錯誤' }) })
      }
    } finally {
      await stream.close()
    }
  }

  run()
  return stream.send()
})
