import { onBeforeUnmount } from 'vue'

const guards = new Set<() => boolean | Promise<boolean>>()
export function useSpaceLeaveGuard(guard: () => boolean | Promise<boolean>) {
  guards.add(guard)
  onBeforeUnmount(() => guards.delete(guard))
}
export async function canLeaveSpace() {
  for (const guard of guards) if (!(await guard())) return false
  return true
}
