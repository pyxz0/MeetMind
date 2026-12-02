import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
// 设计系统放在组件库样式之后，主题变量与组件覆盖才能生效
import './style.css'

import App from './App.vue'
import router from './router'
import { authStore } from './stores/auth'
import { fetchMe } from './api/auth'
import { clearRequestContext } from './api/request-context'
import { verifySession } from './utils/sessionRecovery'
import StartupRecovery from './components/StartupRecovery.vue'

/**
 * 先恢复登录态再挂载应用。
 *
 * 顺序很重要：路由守卫会读取 authStore.isAuthenticated，
 * 如果先挂载再异步恢复，首屏会被守卫误判为未登录而跳到 /login。
 */
let booting = false
let recovery: ReturnType<typeof createApp> | undefined
const bootstrap = async (): Promise<void> => {
  if (booting) return
  booting = true
  recovery?.unmount()
  recovery = undefined
  const root = document.getElementById('app')!
  root.textContent = '正在连接会议服务…'
  root.setAttribute('aria-busy', 'true')
  const token = authStore.restore()

  if (token) {
    const result = await verifySession(fetchMe, clearRequestContext)
    if (localStorage.getItem('meetmind.token') !== token) {
      booting = false
      return bootstrap()
    }
    if (result.state === 'ready') authStore.setUser(result.user)
    else if (result.state === 'expired') authStore.clear()
    else {
      root.removeAttribute('aria-busy')
      booting = false
      recovery = createApp(StartupRecovery, {
        retry: bootstrap, onOnline: bootstrap,
        signIn: () => { authStore.clear(); void bootstrap() },
      })
      recovery.mount(root)
      return
    }
  }

  root.removeAttribute('aria-busy')
  const app = createApp(App)

  // 将 Element Plus 的内置按钮、空状态和日期文案统一设为简体中文。
  app.use(ElementPlus, { locale: zhCn })
  app.use(router)

  app.mount('#app')
}

void bootstrap()
