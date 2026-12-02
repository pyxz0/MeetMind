const TOKEN_KEY = 'meetmind.token'
let revision = 0

function accountId(token: string | null): string | null {
  try {
    const payload = JSON.parse(atob((token?.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/')))
    return Number.isSafeInteger(payload.sub) ? String(payload.sub) : null
  } catch { return null }
}

export function requestContext() {
  const token = localStorage.getItem(TOKEN_KEY)
  const id = accountId(token)
  const tenantId = id ? sessionStorage.getItem(`meetmind.tenant.${id}`) : null
  return { token, tenantId, key: `${token ?? ''}:${tenantId ?? ''}:${revision}` }
}

export function selectRequestTenant(userId: number, tenantId?: string) {
  const key = `meetmind.tenant.${userId}`
  if (sessionStorage.getItem(key) === (tenantId ?? null)) return
  if (tenantId) sessionStorage.setItem(key, tenantId)
  else sessionStorage.removeItem(key)
  revision++
}

export function clearRequestContext() {
  const id = accountId(localStorage.getItem(TOKEN_KEY))
  if (id) sessionStorage.removeItem(`meetmind.tenant.${id}`)
  revision++
}
