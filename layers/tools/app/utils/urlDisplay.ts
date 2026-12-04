// 把網址裡的百分比編碼還原成看得懂的文字（純顯示用；實際要送出的網址一律用原字串）。

/**
 * 有些網站的 sitemap 會把已經編碼過的路徑再編一次（`%e5` 變成 `%25e5`），
 * 單跑一次 decodeURIComponent 只會剝掉一層，畫面上還是一堆 `%e5%be%b5`。
 * 所以要重複解到不再變化為止，並設上限避免病態輸入無限繞。
 */
const MAX_DECODE_PASSES = 3

/**
 * 逐段解碼：只把「連續且合法的 %XX 序列」丟給 decodeURIComponent。
 * 這樣網址裡出現一個壞掉的 `%`（例如 `/100%-off`）時，只有那一段維持原樣，
 * 不會像整串 decodeURIComponent 那樣一 throw 就全部放棄解碼。
 */
function decodePercentRuns(text: string): string {
  return text.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run)
    } catch {
      return run
    }
  })
}

/** 網址的顯示字串：還原百分比編碼（含多層），失敗的片段保持原樣。 */
export function decodeUrlForDisplay(url: string): string {
  let current = url
  for (let i = 0; i < MAX_DECODE_PASSES; i++) {
    const next = decodePercentRuns(current)
    if (next === current) break
    current = next
  }
  return current
}
