<!-- 臘腸狗 MCP › 使用說明：PM 第一次連線與日常使用的圖解說明（2026-12-14 Les 決定用說明頁簡化第一次連線，不改授權流程） -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">使用說明</h1>
        <span class="sc-soft">在 Claude 對話裡讀寫臘腸狗網站的內容</span>
      </div>
    </div>

    <!-- 第一次連線 -->
    <section class="sc-card">
      <div class="sc-card-head">
        <h2 class="sc-card-title">第一次連線</h2>
        <span class="sc-badge sc-badge-amber">約 2 分鐘・要在公司網路</span>
      </div>
      <div class="sc-card-body">
        <ol class="g-steps">
          <li class="g-step">
            <div class="g-step-text">
              <span class="g-num">1</span>
              <div>
                <p class="sc-name-main">複製連接器網址</p>
                <p class="sc-soft">下一步會貼到 claude.ai。</p>
              </div>
            </div>
            <div class="g-url">
              <code class="g-url-text">{{ mcpUrl }}</code>
              <UButton size="sm" icon="i-lucide-copy" label="複製網址" @click="copyUrl" />
            </div>
          </li>

          <li class="g-step">
            <div class="g-step-text">
              <span class="g-num">2</span>
              <div>
                <p class="sc-name-main">在 claude.ai 新增自訂連接器</p>
                <p class="sc-soft">打開 claude.ai，左下角頭像 › <b>設定</b> › <b>連接器</b> › <b>新增自訂連接器</b>。名稱填「臘腸狗」，網址貼上剛剛複製的，按<b>新增</b>。</p>
                <p class="sc-muted">示意圖，實際畫面會依 claude.ai 版本略有不同。</p>
              </div>
            </div>
            <div class="g-mock" aria-hidden="true">
              <div class="g-mock-bar"><span /><span /><span /><em>claude.ai › 設定 › 連接器</em></div>
              <div class="g-mock-body">
                <p class="g-mock-title">新增自訂連接器</p>
                <label class="g-mock-label">名稱</label>
                <div class="g-mock-input">臘腸狗</div>
                <label class="g-mock-label">遠端 MCP 伺服器網址</label>
                <div class="g-mock-input g-mock-hl">{{ mcpUrl }}</div>
                <div class="g-mock-actions"><span class="g-mock-btn-ghost">取消</span><span class="g-mock-btn">新增</span></div>
              </div>
            </div>
          </li>

          <li class="g-step">
            <div class="g-step-text">
              <span class="g-num">3</span>
              <div>
                <p class="sc-name-main">按「連接」，在跳出的頁面按「允許」</p>
                <p class="sc-soft">claude.ai 會帶你到 console 的授權頁。還沒登入會先走 StudioCore 登入，確認畫面寫的是你的名字，按<b>允許</b>，就會回到 claude.ai。</p>
                <p class="sc-muted">這一步只能在公司網路做。在外面看到打不開的頁面，就是這個原因。</p>
              </div>
            </div>
            <div class="g-mock" aria-hidden="true">
              <div class="g-mock-bar"><span /><span /><span /><em>console.e-s.tw › 授權</em></div>
              <div class="g-mock-body">
                <p class="g-mock-title">連線臘腸狗</p>
                <p class="g-mock-small">允許 <b>Claude</b> 代表你（<b>你的名字</b>）操作臘腸狗？</p>
                <div class="g-mock-actions g-mock-actions-start"><span class="g-mock-btn">允許</span><span class="g-mock-btn-ghost">拒絕</span></div>
              </div>
            </div>
          </li>

          <li class="g-step">
            <div class="g-step-text">
              <span class="g-num">4</span>
              <div>
                <p class="sc-name-main">在對話裡試一句</p>
                <p class="sc-soft">開新對話，確認輸入框下方的工具選單裡「臘腸狗」是打開的，然後問它有哪些站台。</p>
              </div>
            </div>
            <div class="g-chat" aria-hidden="true">
              <div class="g-bubble g-me">臘腸狗有哪些站台？</div>
              <div class="g-bubble g-ai">目前可以管理 2 個站台：<br>・官網測試站（測試站，可以直接寫入）<br>・官網（正式站，目前只能讀取）</div>
            </div>
          </li>
        </ol>
        <p class="sc-soft g-foot">
          連線 90 天後要重新授權一次（一樣在公司網路做步驟 3）。目前的連線與到期日在
          <NuxtLink to="/dcsn/connections" class="g-link">連線</NuxtLink>。
        </p>
      </div>
    </section>

    <!-- 日常使用 -->
    <section>
      <h2 class="g-h2">日常使用</h2>
      <div class="g-grid">
        <div v-for="u in uses" :key="u.title" class="sc-card g-use">
          <div class="g-use-head">
            <UIcon :name="u.icon" class="size-5 g-brand" />
            <p class="sc-name-main">{{ u.title }}</p>
            <span v-if="u.badge" class="sc-badge" :class="u.badgeClass">{{ u.badge }}</span>
          </div>
          <p class="sc-soft">{{ u.text }}</p>
          <div class="g-chat g-chat-sm" aria-hidden="true">
            <div v-for="(m, i) in u.chat" :key="i" class="g-bubble" :class="m.me ? 'g-me' : 'g-ai'">{{ m.t }}</div>
          </div>
          <NuxtLink v-if="u.link" :to="u.link.to" class="g-link sc-muted">{{ u.link.label }} →</NuxtLink>
        </div>
      </div>
    </section>

    <!-- 新增站台（2026-12-15 Les 要求補上逐步說明） -->
    <section id="add-site" class="sc-card">
      <div class="sc-card-head">
        <h2 class="sc-card-title">新增站台</h2>
        <span class="sc-badge sc-badge-amber">約 5 分鐘・要在公司網路</span>
      </div>
      <div class="sc-card-body">
        <p class="sc-soft g-intro">每個臘腸狗網站要先在這裡登記一次，AI 才找得到它。一個網站登記一個站台；同一個網站的測試機與正式機各登記一個。</p>
        <ol class="g-steps">
          <li class="g-step">
            <div class="g-step-text">
              <span class="g-num">1</span>
              <div>
                <p class="sc-name-main">在那個網站的臘腸狗後台，建一個專用帳號</p>
                <p class="sc-soft">用管理員登入後台，到使用者管理新增一個帳號。帳號取一個看得出用途的名字，例如 <span class="sc-code">ss_mcp</span>；角色一定要選<b>「開發者」</b>，其他角色 console 會拒收。密碼自己設、自己保管，下一步會用到。</p>
                <p class="sc-muted">一個站台用一個專用帳號，不要跟別的站台共用，也不要拿去登入後台：同一個帳號同時只能有一個登入，會把 AI 的連線擠掉，重複失敗還會鎖帳號。</p>
              </div>
            </div>
            <div class="g-mock" aria-hidden="true">
              <div class="g-mock-bar"><span /><span /><span /><em>臘腸狗後台 › 使用者 › 新增</em></div>
              <div class="g-mock-body">
                <p class="g-mock-title">新增使用者</p>
                <label class="g-mock-label">帳號</label>
                <div class="g-mock-input">ss_mcp</div>
                <label class="g-mock-label">密碼</label>
                <div class="g-mock-input">••••••••••••</div>
                <label class="g-mock-label">角色</label>
                <div class="g-mock-input g-mock-hl">開發者</div>
                <div class="g-mock-actions"><span class="g-mock-btn">儲存</span></div>
              </div>
            </div>
          </li>

          <li class="g-step">
            <div class="g-step-text">
              <span class="g-num">2</span>
              <div>
                <p class="sc-name-main">到「站台」按「新增站台」，填五個欄位</p>
                <ul class="g-list">
                  <li><b>站台代號</b>：AI 用它指定站台。小寫英文、數字與 -，例如 <span class="sc-code">acme-prod</span>。建立後不能改。</li>
                  <li><b>名稱</b>：給人看的，例如「ACME 官網」。</li>
                  <li><b>環境</b>：<b>測試</b>隨時可以寫入；<b>正式</b>平常只能讀，要寫入時再到站台頁打開（最長 7 天）。不確定就選正式。</li>
                  <li><b>後端網址</b>：後台 API 的網域，只填到網域，例如 <span class="sc-code">https://cms.acme.com</span>，後面的路徑不用。</li>
                  <li><b>專用帳號與密碼</b>：步驟 1 建的那組。密碼加密存放，之後不會再顯示。</li>
                </ul>
              </div>
            </div>
            <div class="g-mock" aria-hidden="true">
              <div class="g-mock-bar"><span /><span /><span /><em>console › 臘腸狗 MCP › 站台 › 新增站台</em></div>
              <div class="g-mock-body g-mock-grid">
                <div><label class="g-mock-label">站台代號（key）</label><div class="g-mock-input">acme-prod</div></div>
                <div><label class="g-mock-label">名稱</label><div class="g-mock-input">ACME 官網</div></div>
                <div><label class="g-mock-label">環境</label><div class="g-mock-input g-mock-hl">正式</div></div>
                <div><label class="g-mock-label">後端網址</label><div class="g-mock-input">https://cms.acme.com</div></div>
                <div><label class="g-mock-label">專用帳號</label><div class="g-mock-input">ss_mcp</div></div>
                <div><label class="g-mock-label">密碼</label><div class="g-mock-input">••••••••••••</div></div>
                <div class="g-mock-actions g-mock-span"><span class="g-mock-btn-ghost">取消</span><span class="g-mock-btn">新增</span></div>
              </div>
            </div>
          </li>

          <li class="g-step g-step-stack">
            <div class="g-step-text">
              <span class="g-num">3</span>
              <div>
                <p class="sc-name-main">按「新增」，console 會用專用帳號試登入一次</p>
                <p class="sc-soft">登入成功、角色是開發者才會建立。沒成功時看畫面上的訊息：</p>
              </div>
            </div>
            <div class="sc-table-wrap">
              <table class="sc-table">
                <thead><tr><th>訊息</th><th>怎麼處理</th></tr></thead>
                <tbody>
                  <tr v-for="e in createErrors" :key="e.msg">
                    <td class="sc-nowrap"><span class="sc-name-main">{{ e.msg }}</span></td>
                    <td class="sc-soft">{{ e.fix }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </li>

          <li class="g-step">
            <div class="g-step-text">
              <span class="g-num">4</span>
              <div>
                <p class="sc-name-main">確認站台出現在列表，再到對話裡問一次</p>
                <p class="sc-soft">測試站顯示「常開」；正式站顯示「只能讀取」，要寫入時按<b>打開</b>。接著在 Claude 對話裡問「有哪些站台」，新站台應該在清單裡，AI 也讀得到它的內容。</p>
              </div>
            </div>
            <div class="g-chat" aria-hidden="true">
              <div class="g-bubble g-me">臘腸狗有哪些站台？</div>
              <div class="g-bubble g-ai">目前可以管理 2 個站台：<br>・官網測試站（測試站，可以直接寫入）<br>・ACME 官網（正式站，目前只能讀取）</div>
              <div class="g-bubble g-me">ACME 官網有哪些頁面？</div>
            </div>
          </li>
        </ol>
        <p class="sc-soft g-foot">
          專用帳號的密碼改了、後台網址搬了，到站台的詳細頁修改，一樣會先試登入一次。
          <NuxtLink to="/dcsn/sites" class="g-link">到站台頁</NuxtLink>
        </p>
      </div>
    </section>

    <!-- 要知道的事 -->
    <section class="sc-card">
      <div class="sc-card-head"><h2 class="sc-card-title">要知道的事</h2></div>
      <div class="sc-card-body">
        <div class="g-where">
          <div>
            <p class="sc-name-main"><UIcon name="i-lucide-globe" class="size-4 align-[-2px]" /> 哪裡都能做</p>
            <ul class="g-list">
              <li>在 Claude 對話裡讀內容、寫草稿</li>
              <li>寫入測試站、發布已打開的正式站</li>
              <li>說「丟好了」讓 AI 上傳圖片</li>
            </ul>
          </div>
          <div>
            <p class="sc-name-main"><UIcon name="i-lucide-building-2" class="size-4 align-[-2px]" /> 只能在公司網路</p>
            <ul class="g-list">
              <li>第一次連線、90 天重新授權</li>
              <li>打開正式站（站台頁）</li>
              <li>上傳區丟檔、核准欄位計畫</li>
              <li>備份與還原</li>
            </ul>
          </div>
        </div>
        <div class="g-faq">
          <details v-for="f in faqs" :key="f.q">
            <summary class="sc-name-main">{{ f.q }}</summary>
            <p class="sc-soft">{{ f.a }}</p>
          </details>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
const toast = useToast()
const route = useRoute()

// 外框的捲動容器不是 window，路由預設的 #錨點捲動不會生效，要自己捲（例如新增站台視窗連到 #add-site）
onMounted(() => {
  if (route.hash) nextTick(() => document.querySelector(route.hash)?.scrollIntoView({ block: 'start' }))
})
const mcpUrl = computed(() => `${import.meta.client ? window.location.origin : 'https://console.e-s.tw'}/mcp`)

async function copyUrl() {
  try {
    await navigator.clipboard.writeText(mcpUrl.value)
    toast.add({ title: '已複製網址', color: 'success' })
  }
  catch {
    toast.add({ title: '複製失敗，請手動選取網址', color: 'error' })
  }
}

const uses = [
  {
    icon: 'i-lucide-book-open', title: '讀內容', badge: '不用打開站台', badgeClass: 'sc-badge-brand',
    text: '直接問。AI 讀得到所有站台的頁面、文章、媒體庫與分類。',
    chat: [{ me: true, t: '官網首頁的 banner 現在寫什麼？' }, { me: false, t: '首頁 banner 目前的標題是…' }],
  },
  {
    icon: 'i-lucide-pen-line', title: '寫草稿、發布', badge: '正式站要先打開', badgeClass: 'sc-badge-amber',
    text: '測試站隨時可以寫。正式站要先到「站台」按打開（預設 7 天，到時自動關）。AI 發布前一定會先問你。',
    chat: [{ me: true, t: '把這段新聞稿上到官網的最新消息' }, { me: false, t: '草稿已存好，要發布嗎？' }, { me: true, t: '發布' }],
    link: { to: '/dcsn/sites', label: '到站台頁打開正式站' },
  },
  {
    icon: 'i-lucide-image-up', title: '放圖片', badge: '不用複製代碼', badgeClass: 'sc-badge-brand',
    text: 'AI 會給你上傳區的連結。把檔案丟上去，回來說「丟好了」，AI 會把你 30 分鐘內丟的檔案傳到站台。',
    chat: [{ me: true, t: '這篇要放兩張圖' }, { me: false, t: '請到上傳區丟檔，丟完跟我說「丟好了」。' }, { me: true, t: '丟好了' }, { me: false, t: '已上傳 cover.jpg、photo.png。' }],
    link: { to: '/dcsn/uploads', label: '打開上傳區' },
  },
  {
    icon: 'i-lucide-table-properties', title: '加欄位、加區塊', badge: '要你核准', badgeClass: 'sc-badge-violet',
    text: 'AI 只能提計畫並給你核准連結。在 console 看過改動後按核准，30 分鐘內回對話說「已核准」。執行前會自動備份。',
    chat: [{ me: true, t: '最新消息幫我加一個「作者」欄位' }, { me: false, t: '計畫已建立，請到這個連結核准。' }, { me: true, t: '已核准' }],
  },
]

const createErrors = [
  { msg: '專用帳號登入失敗', fix: '帳號或密碼打錯，或後端網址不是這個網站的後台。先核對再按，連續失敗太多次後台會鎖帳號；忘了密碼就請後台管理員重設。' },
  { msg: '站台後台開了兩步驟驗證，專用帳號無法登入', fix: '這個網站的後台要求登入時收信輸入驗證碼，專用帳號做不到。請聯絡 ES 處理，不要再重按新增。' },
  { msg: '專用帳號已被後台鎖定，請稍後再試', fix: '連續登入失敗太多次，後台暫時鎖住這個帳號。等 30 分鐘或請後台管理員解鎖，核對好帳密再按一次。' },
  { msg: '專用帳號不是管理員', fix: '帳號的角色不是「開發者」。到後台把角色改成開發者再按一次新增。' },
  { msg: '後端網址必須是公開網址', fix: '網址打錯，或填了公司內網、本機的位址。console 只連得到公開網址。' },
  { msg: '這個站台代號已經有人用了', fix: '換一個代號。' },
]

const faqs = [
  { q: 'AI 說站台「只能讀取、不能寫入」？', a: '那是正式站還沒打開。到「臘腸狗 MCP › 站台」按打開（要在公司網路），再請 AI 繼續。' },
  { q: '找不到臘腸狗的工具，或 AI 說連接器失效？', a: '可能過了 90 天或連線被中斷。到 claude.ai 的連接器重新按「連接」，在公司網路按允許即可。舊的連線會自動換成新的，不用自己去撤銷。' },
  { q: '內容改錯了怎麼辦？', a: '每次寫入前都會留快照，到「備份與還原」可以還原文章或欄位設定。' },
  { q: '不想讓 AI 再動我的帳號？', a: '到「連線」按中斷連線，之後 AI 的任何操作都會失敗。' },
  { q: '專用帳號可以拿來登入後台嗎？', a: '不行。站台的專用帳號只給 AI 工具用，拿去登入會把工具踢下線，重複失敗還會鎖帳號。' },
]
</script>

<style scoped>
.g-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--sc-space-7); }
.g-step { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--sc-space-6); align-items: center; }
.g-step-text { display: flex; gap: var(--sc-space-4); align-items: flex-start; }
.g-step-text p + p { margin-top: var(--sc-space-1); }
.g-num {
  flex: none; width: 28px; height: 28px; border-radius: 999px; display: grid; place-items: center;
  background: var(--color-brand-500); color: #fff; font-weight: 600; font-size: var(--sc-fs-sm);
}
.g-brand { color: var(--color-brand-600); }
.g-url {
  display: flex; align-items: center; gap: var(--sc-space-3); padding: var(--sc-space-3) var(--sc-space-4);
  border: 1px solid var(--sc-border); border-radius: var(--sc-radius); background: var(--sc-surface-2);
}
.g-url-text { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: var(--sc-fs-base); color: var(--sc-text); }

.g-mock { border: 1px solid var(--sc-border); border-radius: var(--sc-radius-lg); overflow: hidden; background: var(--sc-surface); box-shadow: var(--sc-shadow-sm); }
.g-mock-bar { display: flex; align-items: center; gap: 6px; padding: 8px 12px; background: var(--sc-surface-3); border-bottom: 1px solid var(--sc-border); }
.g-mock-bar span { width: 8px; height: 8px; border-radius: 999px; background: var(--sc-border-2); }
.g-mock-bar em { margin-left: 8px; font-style: normal; font-size: var(--sc-fs-xs); color: var(--sc-text-3); }
.g-mock-body { padding: var(--sc-space-5); display: flex; flex-direction: column; gap: 6px; }
.g-mock-title { font-weight: 600; color: var(--sc-text); }
.g-mock-small { font-size: var(--sc-fs-sm); color: var(--sc-text-3); }
.g-mock-label { font-size: var(--sc-fs-xs); color: var(--sc-text-3); margin-top: 4px; }
.g-mock-input { border: 1px solid var(--sc-border-2); border-radius: 6px; padding: 6px 10px; font-size: var(--sc-fs-sm); color: var(--sc-text-2); overflow-wrap: anywhere; }
.g-mock-hl { border-color: var(--color-brand-500); background: var(--color-brand-50); color: var(--color-brand-700); }
.g-mock-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
.g-mock-actions-start { justify-content: flex-start; }
.g-mock-btn, .g-mock-btn-ghost { font-size: var(--sc-fs-sm); padding: 4px 14px; border-radius: 6px; }
.g-mock-btn { background: var(--color-brand-500); color: #fff; }
.g-mock-btn-ghost { border: 1px solid var(--sc-border-2); color: var(--sc-text-2); }

.g-chat { display: flex; flex-direction: column; gap: 8px; padding: var(--sc-space-4); border-radius: var(--sc-radius-lg); background: var(--sc-surface-2); border: 1px solid var(--sc-border); }
.g-chat-sm { padding: var(--sc-space-3); margin-top: var(--sc-space-2); }
.g-bubble { max-width: 85%; padding: 8px 12px; border-radius: 12px; font-size: var(--sc-fs-sm); line-height: 1.5; }
.g-me { align-self: flex-end; background: var(--color-brand-500); color: #fff; border-bottom-right-radius: 4px; }
.g-ai { align-self: flex-start; background: var(--sc-surface); color: var(--sc-text-2); border: 1px solid var(--sc-border); border-bottom-left-radius: 4px; }

#add-site { scroll-margin-top: 112px; }
.g-step-stack { grid-template-columns: minmax(0, 1fr); gap: var(--sc-space-4); }
.g-intro { margin-bottom: var(--sc-space-6); }
.g-mock-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 12px; }
.g-mock-span { grid-column: 1 / -1; }
.g-foot { margin-top: var(--sc-space-6); padding-top: var(--sc-space-5); border-top: 1px solid var(--sc-border); }
.g-link { color: var(--color-brand-700); text-decoration: underline; text-underline-offset: 2px; }
.g-h2 { font-size: var(--sc-fs-lg); font-weight: 600; color: var(--sc-text); margin-bottom: var(--sc-space-4); }
.g-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); gap: var(--sc-space-5); }
.g-use { padding: var(--sc-space-6); display: flex; flex-direction: column; gap: var(--sc-space-2); }
.g-use-head { display: flex; align-items: center; gap: var(--sc-space-2); flex-wrap: wrap; }
.g-use-head .sc-badge { margin-left: auto; }

.g-where { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: var(--sc-space-6); }
.g-list { margin-top: var(--sc-space-2); padding-left: 1.2em; list-style: disc; color: var(--sc-text-2); font-size: var(--sc-fs-base); }
.g-list li { margin: 4px 0; }
.g-faq { margin-top: var(--sc-space-6); border-top: 1px solid var(--sc-border); }
.g-faq details { border-bottom: 1px solid var(--sc-border); padding: var(--sc-space-4) 0; }
.g-faq summary { cursor: pointer; }
.g-faq details p { margin-top: var(--sc-space-2); }

@media (max-width: 860px) {
  .g-step { grid-template-columns: minmax(0, 1fr); }
}
</style>
