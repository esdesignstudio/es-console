// SEO 檢查報告的前端型別。與 server/utils/seoCheck.ts 的定義對應（SSE 傳過來的 JSON 形狀），
// 抽成獨立檔案讓報告表格與預覽彈窗共用同一份定義，不用互相 import .vue 檔。

export type RuleStatus = 'pass' | 'warn' | 'fail'

export interface PageRuleResults {
  h1: RuleStatus
  title: RuleStatus
  metaDescription: RuleStatus
  canonical: RuleStatus
  htmlLang: RuleStatus
  openGraph: RuleStatus
  favicon: RuleStatus
  analytics: RuleStatus
}

export type PageRuleReasons = Partial<Record<keyof PageRuleResults, string>>

/** 單一 <script type="application/ld+json"> 區塊的摘要。 */
export interface JsonLdBlock {
  types: string[]
  /** 空字串代表解析成功；有值代表這塊 JSON 壞了（Google 會整塊忽略）。 */
  parseError: string
  raw: string
  rawTruncated: boolean
}

export interface StructuredDataSummary {
  blocks: JsonLdBlock[]
  /** BreadcrumbList 的名稱序列，Google 會用它取代搜尋結果裡的網址路徑。 */
  breadcrumb: string[]
  totalBlocks: number
}

/** 頁面實際抓到的 meta 內容，用來畫 Google 搜尋結果／社群分享卡預覽。 */
export interface PagePreviewMeta {
  title: string
  description: string
  canonical: string
  faviconUrl: string
  ogTitle: string
  ogDescription: string
  ogImage: string
  ogSiteName: string
  ogUrl: string
  ogType: string
  /** 加入這個欄位之前存的歷史記錄讀回來會是 undefined。 */
  structuredData?: StructuredDataSummary
}

export interface PageCheckResult {
  url: string
  fetchOk: boolean
  rawTitle: string
  rules: PageRuleResults
  reasons: PageRuleReasons
  /** 舊的歷史記錄是在這個欄位加入前存的，讀回來時會是 undefined。 */
  preview?: PagePreviewMeta
}

export interface SeoReport {
  sitemapUrl: string
  totalPages: number
  robotsOk: boolean
  robotsStatus: number
  ruleSummary: Record<keyof PageRuleResults, number>
  pages: PageCheckResult[]
}
