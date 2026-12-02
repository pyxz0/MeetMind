import { authStore } from '../stores/auth'
const files = new Map<string, { expires: number; files: File[] }>()
export function stageMeetingFiles(meetingId: number, selected: File[]) {
  files.set(`${authStore.user?.id}:${meetingId}`, { expires: Date.now() + 15 * 60_000, files: selected })
}
export function takeMeetingFiles(meetingId: number): File[] {
  const key = `${authStore.user?.id}:${meetingId}`
  const value = files.get(key)
  files.delete(key)
  return value && value.expires > Date.now() ? value.files : []
}
