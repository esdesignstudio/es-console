<!-- 全螢幕（電視）模式：時鐘、卡片牆、每 10 分鐘跑一次的狗。Esc 關閉。 -->
<template>
  <Teleport to="body">
    <Transition name="fs-fade" appear>
      <div class="health-fs" role="dialog" aria-modal="true" aria-label="網站監測全螢幕">
        <header class="fs-head">
          <div class="fs-titles">
            <h2 class="fs-title">網站監測</h2>
            <p class="fs-sub"><slot name="summary" /><span class="fs-clock">{{ clock }}</span></p>
          </div>
          <UButton variant="ghost" color="neutral" icon="i-lucide-x" size="lg" aria-label="關閉全螢幕" @click="emit('close')" />
        </header>
        <slot name="notice" />
        <div class="fs-grid"><slot /></div>
        <div class="dog-track" aria-hidden="true"><div class="dog" :class="{ 'is-running': dogRunning }" /></div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { dateText, shortTime } from '../utils/monitorView'

const props = defineProps<{ /** 詳情開著時，Esc 只關詳情 */ detailOpen: boolean }>()
const emit = defineEmits<{ close: [] }>()

const DOG_RUN_MS = 8_000
const DOG_INTERVAL_MS = 10 * 60_000
const clock = ref('')
const dogRunning = ref(false)
let clockTimer: ReturnType<typeof setInterval> | undefined
let dogTimer: ReturnType<typeof setInterval> | undefined
let dogStop: ReturnType<typeof setTimeout> | undefined

function tick() {
  const d = new Date()
  clock.value = `${dateText(d)} ${shortTime(d).slice(6)}`
}
function runDog() {
  dogRunning.value = true
  clearTimeout(dogStop)
  dogStop = setTimeout(() => { dogRunning.value = false }, DOG_RUN_MS)
}
// capture：要在詳情、選單自己處理 Esc 之前判斷它們是不是開著
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && !props.detailOpen && !document.querySelector('[role="menu"]')) emit('close')
}

let bodyOverflow = ''
onMounted(() => {
  bodyOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  window.addEventListener('keydown', onKey, true)
  document.addEventListener('visibilitychange', tick)
  tick()
  clockTimer = setInterval(tick, 30_000)
  runDog()
  dogTimer = setInterval(runDog, DOG_INTERVAL_MS)
})
onBeforeUnmount(() => {
  document.body.style.overflow = bodyOverflow
  window.removeEventListener('keydown', onKey, true)
  document.removeEventListener('visibilitychange', tick)
  clearInterval(clockTimer)
  clearInterval(dogTimer)
  clearTimeout(dogStop)
})
</script>

<style scoped>
/* 全螢幕電視模式 */
.health-fs {
  position: fixed;
  inset: 0;
  z-index: 50; /* 蓋過上方列與側欄；詳情與選單用 z-60 */
  background: var(--sc-canvas);
  display: flex;
  flex-direction: column;
  padding: 1.25rem 1.5rem;
  gap: 1rem;
  overflow: hidden;
}
.fs-head {
  display: flex;
  align-items: center;
  gap: 1rem;
}
.fs-titles { flex: 1; min-width: 0; }
.fs-title {
  font-size: 1.75rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--sc-text);
  margin: 0;
}
.fs-sub {
  font-size: 0.9375rem;
  color: var(--sc-text-3);
  margin: 0.25rem 0 0 0;
}
.fs-clock {
  margin-left: 1rem;
  font-family: var(--font-mono), 'JetBrains Mono Variable', ui-monospace, monospace;
  color: var(--sc-text-2);
}
.fs-grid {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 1rem;
  overflow-y: auto;
  padding: 3px; /* 卡片 hover 浮起、外框光暈不被裁掉 */
  margin: -3px;
  align-content: start;
}
/* 電視解析度較低時降到 5 / 4 欄 */
@media (max-width: 1600px) { .fs-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); } }
@media (max-width: 1280px) { .fs-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 900px)  { .fs-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 700px)  { .fs-grid { grid-template-columns: minmax(0, 1fr); } }

/* 淡入 / 淡出 */
.fs-fade-enter-active, .fs-fade-leave-active { transition: opacity 180ms ease; }
.fs-fade-enter-from, .fs-fade-leave-to { opacity: 0; }

/* ────────────── 狗狗跑動畫（sprite sheet） ──────────────
 * 圖：public/dogrun.png，1720 × 203px，6 frames 橫向。
 *   單 frame = 1720/6 ≈ 286.67px 寬 × 203px 高
 * 顯示尺寸縮成一半（143 × 100）較不搶戲；用 image-rendering: pixelated 保留像素風。
 * 觸發：JS 加 .is-running class 同時跑 sprite 循環 + 從左到右的位移動畫。
 */
.dog-track {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0.5rem;
  height: 100px;
  overflow: hidden;
  pointer-events: none;
  z-index: 5;
}
.dog {
  position: absolute;
  bottom: 0;
  left: -160px;
  width: 143px;
  height: 100px;
  background: url('/dogrun.png') 0 0 / auto 100% no-repeat;
  image-rendering: pixelated;
  visibility: hidden;
}
.dog.is-running {
  visibility: visible;
  animation:
    dogSprite 0.55s steps(6) infinite,
    dogRun 8s linear forwards;
}
@keyframes dogSprite {
  /* 一輪 = 6 frame，共 143 × 6 = 858px；steps(6) 讓每 frame 停留相等時間 */
  from { background-position-x: 0; }
  to   { background-position-x: -858px; }
}
@keyframes dogRun {
  from { transform: translateX(0); }
  to   { transform: translateX(calc(100vw + 200px)); }
}
@media (prefers-reduced-motion: reduce) {
  .dog.is-running { animation: none; visibility: hidden; }
}
</style>
