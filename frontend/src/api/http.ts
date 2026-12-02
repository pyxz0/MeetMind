import axios, { CanceledError } from 'axios'
import { clearRequestContext, requestContext } from './request-context'

declare module 'axios' {
  export interface InternalAxiosRequestConfig { contextKey?: string }
}

const TOKEN_KEY = 'meetmind.token'
const responseContextKey = (url?: string) => {
  const context = requestContext()
  return /^\/(messages|friends)(\/|$)/.test(url ?? '') ? context.token ?? '' : context.key
}

/**
 * 统一的 axios 实例。
 *
 * 所有请求自动带上 JWT；收到 401 时清理登录态并跳登录页。
 * token 直接读 localStorage 而不是 import authStore，
 * 是为了避免 api ← → stores 的循环依赖。
 */
const api = axios.create({
  baseURL:
    import.meta.env.VITE_API_BASE_URL ||
    'http://127.0.0.1:3000/api',
  timeout: 60000,
  headers: {
    'Content-Type': 'application/json'
  }
})

api.interceptors.request.use((config) => {
  const { token, tenantId } = requestContext()
  config.contextKey = responseContextKey(config.url)
  if (tenantId) config.headers['X-Tenant-Id'] = tenantId

  if (token) {
    config.headers = config.headers ?? {}
    config.headers.Authorization = `Bearer ${token}`
  }

  return config
})

api.interceptors.response.use(
  (response) => {
    if (response.config.contextKey !== responseContextKey(response.config.url)) throw new CanceledError('请求空间已改变')
    return response
  },
  (error) => {
    if (error?.config?.contextKey !== undefined && error.config.contextKey !== responseContextKey(error.config.url)) return Promise.reject(new CanceledError('请求空间已改变'))
    const status = error?.response?.status
    if (error?.response?.data?.code === 'TENANT_ACCESS_REVOKED') window.dispatchEvent(new Event('meetmind:space-unavailable'))

    /**
     * 401 表示登录失效：清理本地 token 并回登录页。
     *
     * 登录 / 注册接口本身返回 401 时不跳转，
     * 否则用户输错密码会被整页刷新，看不到错误提示。
     */
    const url: string = error?.config?.url ?? ''
    const isAuthEndpoint = url.includes('/auth/login') || url.includes('/auth/register')

    if (status === 401 && !isAuthEndpoint) {
      clearRequestContext()
      localStorage.removeItem(TOKEN_KEY)

      const current = window.location.pathname + window.location.search

      if (!current.startsWith('/login')) {
        window.location.href = `/login?redirect=${encodeURIComponent(current)}`
      }
    }

    return Promise.reject(error)
  }
)

export default api
