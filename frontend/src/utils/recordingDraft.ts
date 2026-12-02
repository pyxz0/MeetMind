export interface RecordingScope { userId: number; tenantId: string; meetingId: number }
export interface RecordingDraft extends RecordingScope {
  id: string; mimeType: string; content: string; durationSec: number; updatedAt: number
}
const sameScope = (a: RecordingScope, b: RecordingScope) => a.userId === b.userId && a.tenantId === b.tenantId && a.meetingId === b.meetingId
let database: Promise<IDBDatabase> | undefined
function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('meetmind-recordings', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('drafts', { keyPath: 'id' })
      const chunks = request.result.createObjectStore('chunks', { keyPath: ['id', 'index'] })
      chunks.createIndex('draft', 'id')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch(error => { database = undefined; throw error })
  return database
}
async function transaction<T>(mode: IDBTransactionMode, run: (tx: IDBTransaction, result: (value: T) => void) => void): Promise<T> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['drafts', 'chunks'], mode)
    let value: T
    tx.oncomplete = () => resolve(value)
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('录音暂存失败'))
    run(tx, result => { value = result })
  })
}
export const saveRecordingDraft = (draft: RecordingDraft, chunk?: { index: number; blob: Blob }) => transaction<void>('readwrite', tx => {
  tx.objectStore('drafts').put(draft)
  if (chunk) tx.objectStore('chunks').put({ id: draft.id, ...chunk })
})
export const findRecordingDrafts = (scope: RecordingScope) => transaction<RecordingDraft[]>('readonly', (tx, result) => {
  tx.objectStore('drafts').getAll().onsuccess = event => result(((event.target as IDBRequest).result as RecordingDraft[]).filter(draft => sameScope(draft, scope)).sort((a, b) => b.updatedAt - a.updatedAt))
})
export const readRecordingBlob = (draft: RecordingDraft) => transaction<Blob>('readonly', (tx, result) => {
  tx.objectStore('chunks').index('draft').getAll(draft.id).onsuccess = event => {
    const chunks = (event.target as IDBRequest).result as { index: number; blob: Blob }[]
    result(new Blob(chunks.sort((a, b) => a.index - b.index).map(chunk => chunk.blob), { type: draft.mimeType }))
  }
})
export const deleteRecordingDraft = (id: string) => transaction<void>('readwrite', tx => {
  tx.objectStore('drafts').delete(id)
  tx.objectStore('chunks').index('draft').openCursor(IDBKeyRange.only(id)).onsuccess = event => {
    const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result
    if (cursor) { cursor.delete(); cursor.continue() }
  }
})
