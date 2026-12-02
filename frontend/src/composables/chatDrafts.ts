import { reactive } from 'vue'

// Files stay in memory; no private message content is written to browser storage.
const drafts = reactive(new Map<string, { text: string; file: File | null }>())
export function chatDraft(userId: number, conversationId: number) {
  const key = `${userId}:${conversationId}`
  if (!drafts.has(key)) drafts.set(key, { text: '', file: null })
  return drafts.get(key)!
}
export const clearChatDrafts = () => drafts.clear()
