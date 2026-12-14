// 開啟 console 時查一次自己是不是臘腸狗管理員，決定「連線」頁要不要顯示「所有人」分頁。
// 登入是整頁轉址，登入後會重新跑這個 plugin。登入頁、錯誤頁等不在登入狀態的頁面查不到也沒關係（當成不是管理員）。
export default defineNuxtPlugin(() => {
  void useDcsnAdmin().refresh()
})
