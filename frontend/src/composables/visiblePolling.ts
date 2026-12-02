import { onBeforeUnmount, onMounted } from 'vue'

/** One request at a time; background tabs and offline clients do not poll. */
export function useVisiblePolling(task: () => Promise<unknown>, interval: number, enabled: () => boolean = () => true) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let disposed = false
  const tick = async () => {
    if (disposed || running) return
    clearTimeout(timer)
    if (document.visibilityState === 'visible' && navigator.onLine && enabled()) {
      running = true
      try { await task() } catch { /* Retry on the next visible interval. */ }
      finally { running = false }
    }
    if (!disposed) timer = setTimeout(tick, interval)
  }
  onMounted(() => {
    timer = setTimeout(tick, interval)
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('focus', tick)
    window.addEventListener('online', tick)
  })
  onBeforeUnmount(() => {
    disposed = true
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', tick)
    window.removeEventListener('focus', tick)
    window.removeEventListener('online', tick)
  })
}
