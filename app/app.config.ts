import type { ConsoleModule } from './utils/nav'

const BUTTON_COLORS = ['primary', 'secondary', 'success', 'info', 'warning', 'error', 'neutral']
const BUTTON_VARIANTS = ['solid', 'outline', 'soft', 'subtle', 'ghost', 'link']

// 主題對齊 studio-core 與臘腸狗後台（es-tasks 同一份）：primary 是 brand 綠（hue 142）、neutral 用暖色的 stone，
// 表單與按鈕預設 lg。solid primary 的 hover 改成更深的 brand-700（原本變淺，對白字只有 2.95:1）。
// 核心自己的「系統」群組；各 layer 在自己的 app.config.ts 加 consoleModules，Nuxt 會把陣列合併。
export default defineAppConfig({
  ui: {
    colors: { primary: 'brand', neutral: 'stone', error: 'rose', warning: 'amber', info: 'sky', success: 'brand' },
    input: { defaultVariants: { size: 'lg' } },
    select: { defaultVariants: { size: 'lg' } },
    selectMenu: { defaultVariants: { size: 'lg' } },
    textarea: { defaultVariants: { size: 'lg' } },
    inputNumber: { defaultVariants: { size: 'lg' } },
    inputDate: { defaultVariants: { size: 'md' } },
    button: {
      defaultVariants: { size: 'lg' },
      compoundVariants: [
        {
          color: 'primary',
          variant: 'solid',
          class: 'hover:not-disabled:not-aria-disabled:bg-(--color-brand-700)! active:not-disabled:not-aria-disabled:bg-(--color-brand-700)!',
        },
        {
          color: BUTTON_COLORS,
          variant: BUTTON_VARIANTS,
          class: 'focus-visible:outline-(--color-brand-500)! focus-visible:ring-(--color-brand-500)!',
        },
      ],
    },
  },
  consoleModules: [
    { id: 'system', label: '系統', icon: 'i-lucide-settings', order: 1000, items: [{ label: '操作紀錄', to: '/audit', icon: 'i-lucide-scroll-text' }] },
  ] satisfies ConsoleModule[],
})
