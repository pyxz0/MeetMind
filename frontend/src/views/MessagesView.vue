<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import {
  listConversations,
  listMessages,
  openConversation,
  sendMessage,
  type ConversationSummary,
  type MessageView,
} from '../api/message'
import { listContacts, type Contact } from '../api/auth'
import { authStore } from '../stores/auth'
import { useMessageStore } from '../composables/messageStore'
import { useVisiblePolling } from '../composables/visiblePolling'
import { chatDraft } from '../composables/chatDrafts'
import axios from 'axios'

const route = useRoute()
const router = useRouter()
const props = defineProps<{ embedded?: boolean; active?: boolean }>()
const messageStore = useMessageStore()
const requestedConversationId = computed(() => {
  const value = route.query.conversation
  const id = typeof value === 'string' ? Number(value) : NaN
  return Number.isSafeInteger(id) && id > 0 ? id : null
})

const currentUser = computed(() => authStore.user)

const conversations = ref<ConversationSummary[]>([])
const contacts = ref<Contact[]>([])
const loading = ref(false)

/** 当前打开的会话 */
const activeConversationId = ref<number | null>(null)
const activePeer = ref<ConversationSummary | null>(null)
const messages = ref<MessageView[]>([])
const messagesLoading = ref(false)

/** 输入区 */
const currentDraft = computed(() => chatDraft(currentUser.value?.id ?? 0, activeConversationId.value ?? 0))
const draft = computed({ get: () => currentDraft.value.text, set: (value: string) => { currentDraft.value.text = value } })
const pendingFile = computed({ get: () => currentDraft.value.file, set: (value: File | null) => { currentDraft.value.file = value } })
const sendingIds = ref(new Set<number>())
const sending = computed(() => sendingIds.value.has(activeConversationId.value ?? 0))
let chatSequence = 0
let listSequence = 0
let disposed = false
onBeforeUnmount(() => { disposed = true; chatSequence++; listSequence++ })

/** 发起新会话弹窗 */
const newChatVisible = ref(false)
const newChatPeerId = ref<number | null>(null)
const newChatLoading = ref(false)

const messagesEnd = ref<HTMLElement | null>(null)

const scrollToBottom = async () => {
  await nextTick()
  const body = messagesEnd.value?.parentElement
  if (body) body.scrollTop = body.scrollHeight
}

/** 会话列表（已按后端排序） */
const loadConversations = async (quiet = false) => {
  const sequence = ++listSequence
  if (!quiet) loading.value = true
  try {
    const rows = await listConversations()
    if (disposed || sequence !== listSequence) return
    conversations.value = rows
  } catch (error: any) {
    if (!quiet && !axios.isCancel(error) && !disposed) ElMessage.error(error?.response?.data?.message ?? '会话列表加载失败')
  } finally {
    if (sequence === listSequence) loading.value = false
  }
}

const refreshUnread = async () => {
  await Promise.all([loadConversations(true), messageStore.refresh()])
}

/** Only the latest selected conversation may replace the visible messages. */
const readChat = async (conversationId: number, quiet = false) => {
  const sequence = ++chatSequence
  if (!quiet) messagesLoading.value = true
  const body = messagesEnd.value?.parentElement
  const nearBottom = !body || body.scrollHeight - body.scrollTop - body.clientHeight < 80
  try {
    const rows = await listMessages(conversationId)
    if (disposed || sequence !== chatSequence || conversationId !== activeConversationId.value) return
    messages.value = rows
    if (!quiet || nearBottom) await scrollToBottom()
    await refreshUnread()
  } catch (error: any) {
    if (!quiet && !axios.isCancel(error) && !disposed && sequence === chatSequence) ElMessage.error(error?.response?.data?.message ?? '消息加载失败')
  } finally {
    if (sequence === chatSequence) messagesLoading.value = false
  }
}

const openChat = async (conversationId: number) => {
  const sequence = ++chatSequence
  activeConversationId.value = conversationId
  messages.value = []
  activePeer.value = conversations.value.find((c) => c.id === conversationId) ?? null
  await router.replace({ path: '/inbox', query: { ...route.query, tab: 'messages', conversation: String(conversationId) } })
  if (!activePeer.value) await loadConversations(true)
  if (disposed || sequence !== chatSequence) return
  activePeer.value = conversations.value.find((c) => c.id === conversationId) ?? null
  await readChat(conversationId)
}

const refreshChat = async () => {
  if (messagesLoading.value || sending.value) return
  if (activeConversationId.value) await readChat(activeConversationId.value)
  else await refreshUnread()
}

useVisiblePolling(async () => {
  if (activeConversationId.value) await readChat(activeConversationId.value, true)
  else await refreshUnread()
}, 5000, () => props.active !== false && !messagesLoading.value && !sending.value && !newChatVisible.value)

watch(() => props.active, (active) => { if (active) void refreshChat() })

/** Capture the recipient and draft before awaiting; switching chats never redirects a send. */
const handleSend = async () => {
  const conversationId = activeConversationId.value
  if (!conversationId || sendingIds.value.has(conversationId)) return
  const buffer = currentDraft.value
  const originalText = buffer.text
  const text = originalText.trim()
  const file = buffer.file ?? undefined
  if (!text && !file) { ElMessage.warning('请输入消息内容'); return }
  sendingIds.value.add(conversationId)
  try {
    const sent = await sendMessage(conversationId, {
      content: text || undefined,
      kind: file ? (isImageFile(file) ? 'IMAGE' : 'FILE') : 'TEXT',
      file,
    })
    if (buffer.text === originalText) buffer.text = ''
    if (buffer.file === (file ?? null)) buffer.file = null
    if (!disposed && activeConversationId.value === conversationId) {
      chatSequence++
      messagesLoading.value = false
      if (!messages.value.some((message) => message.id === sent.id)) messages.value.push(sent)
      await scrollToBottom()
    }
    if (!disposed) await refreshUnread()
  } catch (error: any) {
    if (!axios.isCancel(error) && !disposed) ElMessage.error(error?.response?.data?.message ?? '发送失败，草稿已保留')
  } finally {
    sendingIds.value.delete(conversationId)
  }
}

const isImageFile = (file: File) => file.type.startsWith('image/')

/** 选择文件（图片或普通文件） */
const onPickFile = (event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]

  if (!file) return

  if (file.size > 20 * 1024 * 1024) {
    ElMessage.warning('文件不能超过 20MB')
    input.value = ''
    return
  }

  pendingFile.value = file
  input.value = ''
}

const clearPendingFile = () => {
  pendingFile.value = null
}

/** 发起新会话 */
const openNewChat = () => {
  newChatPeerId.value = null
  newChatVisible.value = true

  if (!contacts.value.length) void loadContacts()
}

const loadContacts = async () => {
  try {
    contacts.value = (await listContacts()).filter(
      (c) => c.id !== currentUser.value?.id,
    )
  } catch {
    contacts.value = []
  }
}

const startNewChat = async () => {
  if (!newChatPeerId.value) {
    ElMessage.warning('请选择要聊天的同事')
    return
  }

  newChatLoading.value = true

  try {
    const { conversationId } = await openConversation(newChatPeerId.value)
    newChatVisible.value = false
    await loadConversations()
    await openChat(conversationId)
  } catch (error: any) {
    const message = error?.response?.data?.message ?? '发起会话失败'
    ElMessage.error(Array.isArray(message) ? message.join('；') : message)
  } finally {
    newChatLoading.value = false
  }
}

/** 时间格式化：今天只显时分，否则显月日时分 */
const formatTime = (iso: string) => {
  const date = new Date(iso)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')

  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`

  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()

  return sameDay ? hm : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}`
}

/** 会话列表的时间（简短） */
const shortTime = (iso: string) => {
  const date = new Date(iso)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')

  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()

  return sameDay
    ? `${pad(date.getHours())}:${pad(date.getMinutes())}`
    : `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 头像首字 */
const peerInitial = (name?: string | null) => name?.slice(0, 1) ?? '·'

/** 文件名/大小 */
const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 下载附件（带鉴权，直接走 window 打开） */
const downloadAttachment = (url: string, fileName: string) => {
  const base = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:3000/api'
  const token = localStorage.getItem('meetmind.token')

  // 用隐藏表单 + 链接的方式带 token 下载，避免 axios 处理二进制
  const link = document.createElement('a')
  link.href = `${base}${url}`
  link.download = fileName

  // 鉴权下载走 URL 无法带 Bearer，改为 fetch 拿到 blob
  void (async () => {
    try {
      const res = await fetch(`${base}${url}`, {
        headers: { Authorization: `Bearer ${token ?? ''}` },
      })

      if (!res.ok) throw new Error()

      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = fileName
      a.click()
      URL.revokeObjectURL(objectUrl)
    } catch {
      ElMessage.error('下载失败，请重试')
    }
  })()
}

/** 图片附件预览地址（同样带鉴权，用 fetch 转 blob 太重，这里直接内联显示） */
const imageSrc = (url: string) => {
  const base = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:3000/api'
  return `${base}${url}`
}

/** 从通知中心的会话直链打开聊天。 */
watch(
  requestedConversationId,
  async (conversationId) => {
    if (conversationId && conversationId !== activeConversationId.value) {
      await openChat(conversationId)
    }
  },
)

onMounted(async () => {
  await loadConversations()
  await messageStore.refresh()

  if (requestedConversationId.value) {
    await openChat(requestedConversationId.value)
  }
})
</script>

<template>
  <div class="messages-page" :class="embedded ? 'messages-embedded' : 'page'">
    <div class="page-inner">
      <header :class="embedded ? 'messages-toolbar' : 'page-head'">
        <div v-if="!embedded">
          <h1>私信</h1>
          <p class="page-desc">一对一的站内聊天。文字、图片与文件都能发。</p>
        </div>
        <p v-else class="messages-tip">一对一聊天，支持文字、图片和文件。</p>

        <div class="messages-actions">
          <el-button :loading="loading || messagesLoading" @click="refreshChat">刷新</el-button>
          <el-button type="primary" @click="openNewChat">发起会话</el-button>
        </div>
      </header>

      <div class="chat-shell sheet">
        <!-- 左：会话列表 -->
        <aside class="chat-list" :class="{ 'chat-list--empty': !conversations.length }">
          <div v-loading="loading" class="chat-list-inner">
            <el-empty
              v-if="!loading && !conversations.length"
              description="还没有会话，点右上角「发起会话」"
              :image-size="80"
            />

            <button
              v-for="conv in conversations"
              :key="conv.id"
              type="button"
              class="conv-item"
              :class="{ 'conv-item--active': conv.id === activeConversationId }"
              @click="openChat(conv.id)"
            >
              <span class="conv-avatar">
                <img v-if="conv.peerAvatar" :src="conv.peerAvatar" alt="" class="conv-avatar-img" />
                <template v-else>{{ peerInitial(conv.peerName) }}</template>
              </span>

              <span class="conv-main">
                <span class="conv-head">
                  <b class="conv-name">{{ conv.peerName }}</b>
                  <i class="conv-time num">{{ shortTime(conv.lastMessageAt) }}</i>
                </span>

                <span class="conv-last">{{ conv.lastMessage }}</span>
              </span>

              <span v-if="conv.unreadCount > 0" class="conv-badge">
                {{ conv.unreadCount > 99 ? '99+' : conv.unreadCount }}
              </span>
            </button>
          </div>
        </aside>

        <!-- 右：聊天窗口 -->
        <section class="chat-main">
          <template v-if="activeConversationId">
            <header class="chat-head">
              <span class="chat-peer">
                <b>{{ activePeer?.peerName ?? '会话' }}</b>
                <i v-if="activePeer?.peerPhone" class="num">{{ activePeer.peerPhone }}</i>
              </span>
            </header>

            <div v-loading="messagesLoading" class="chat-body">
              <p v-if="!messagesLoading && !messages.length" class="chat-empty">
                和 {{ activePeer?.peerName ?? '对方' }} 打个招呼吧。
              </p>

              <div v-for="msg in messages" :key="msg.id" class="msg" :class="msg.mine ? 'msg--mine' : 'msg--peer'">
                <div class="msg-bubble">
                  <template v-if="msg.kind === 'TEXT'">
                    <p class="msg-text">{{ msg.content }}</p>
                  </template>

                  <template v-else>
                    <div v-for="att in msg.attachments" :key="att.id" class="msg-att">
                      <img
                        v-if="att.isImage"
                        :src="imageSrc(att.url)"
                        alt=""
                        class="msg-image"
                        @click="downloadAttachment(att.url, att.fileName)"
                      />

                      <button v-else type="button" class="msg-file" @click="downloadAttachment(att.url, att.fileName)">
                        <span class="msg-file-name">{{ att.fileName }}</span>
                        <span class="msg-file-size num">{{ formatSize(att.sizeBytes) }}</span>
                      </button>
                    </div>

                    <p v-if="msg.content" class="msg-text">{{ msg.content }}</p>
                  </template>

                  <span class="msg-time num">{{ formatTime(msg.createdAt) }}</span>
                </div>
              </div>

              <div ref="messagesEnd" />
            </div>

            <footer class="chat-input">
              <div v-if="pendingFile" class="chat-pending">
                <span class="chat-pending-name">{{ pendingFile.name }}</span>
                <span class="chat-pending-size num">{{ formatSize(pendingFile.size) }}</span>
                <el-button link @click="clearPendingFile">移除</el-button>
              </div>

              <div class="chat-input-row">
                <input
                  v-model="draft"
                  type="text"
                  class="chat-text"
                  placeholder="输入消息，回车发送"
                  @keydown.enter.prevent="handleSend"
                />

                <label class="chat-file-btn" title="发送图片或文件">
                  <input type="file" class="chat-file-input" @change="onPickFile" />
                  ＋
                </label>

                <el-button type="primary" :loading="sending" @click="handleSend">
                  发送
                </el-button>
              </div>
            </footer>
          </template>

          <div v-else class="chat-placeholder">
            <el-empty description="选择左侧会话开始聊天，或发起一个新会话" :image-size="120" />
          </div>
        </section>
      </div>
    </div>

    <!-- 发起会话弹窗 -->
    <el-dialog v-model="newChatVisible" title="发起会话" width="min(440px, 92vw)">
      <el-form label-width="0">
        <el-form-item>
          <el-select
            v-model="newChatPeerId"
            placeholder="选择要聊天的同事"
            filterable
            :loading="newChatLoading"
            style="width: 100%"
          >
            <el-option
              v-for="c in contacts"
              :key="c.id"
              :label="`${c.name}（${c.phone}）`"
              :value="c.id"
            />
          </el-select>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="newChatVisible = false">取消</el-button>
        <el-button type="primary" :loading="newChatLoading" @click="startNewChat">
          开始聊天
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.messages-page {
  display: flex;
  flex-direction: column;
}

.messages-embedded .page-inner { max-width: none; width: 100%; margin: 0; }
.messages-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin: 4px 0 16px; }
.messages-tip { margin: 0; flex: 1; font-size: 13px; color: var(--ink-3); }
.messages-actions { display: flex; flex-shrink: 0; margin-left: auto; }
.messages-embedded .chat-shell { flex: none; height: 60vh; min-height: 400px; max-height: 640px; }

.page-inner {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.chat-shell {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
  padding: 0;
}

/* ---------- 左：会话列表 ---------- */
.chat-list {
  border-right: 1px solid var(--rule);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.chat-list-inner {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
}

.conv-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.15s;
}

.conv-item:hover {
  background: var(--paper-2);
}

.conv-item--active {
  background: var(--brand-wash);
}

.conv-avatar {
  flex-shrink: 0;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: var(--paper-3);
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--song);
  font-size: 15px;
  color: var(--ink-2);
  overflow: hidden;
}

.conv-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.conv-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.conv-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.conv-name {
  font-size: 13.5px;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.conv-time {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--ink-3);
}

.conv-last {
  font-size: 12px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.conv-badge {
  flex-shrink: 0;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--brand);
  color: #fff;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}

/* ---------- 右：聊天窗口 ---------- */
.chat-main {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}

.chat-head {
  flex-shrink: 0;
  padding: 12px 18px;
  border-bottom: 1px solid var(--rule);
}

.chat-peer {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.chat-peer b {
  font-family: var(--song);
  font-size: 15px;
  color: var(--ink);
}

.chat-peer i {
  font-size: 12px;
  color: var(--ink-3);
}

.chat-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: var(--paper);
}

.chat-empty {
  margin: auto;
  font-size: 13px;
  color: var(--ink-3);
}

.msg {
  display: flex;
}

.msg--mine {
  justify-content: flex-end;
}

.msg--peer {
  justify-content: flex-start;
}

.msg-bubble {
  max-width: 68%;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 12px;
  border-radius: 10px;
}

.msg--mine .msg-bubble {
  background: var(--brand);
  color: #fff;
}

.msg--peer .msg-bubble {
  background: #fff;
  border: 1px solid var(--rule);
  color: var(--ink);
}

.msg-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.msg--mine .msg-text {
  color: #fff;
}

.msg-time {
  font-size: 10.5px;
  color: var(--ink-3);
  align-self: flex-end;
}

.msg--mine .msg-time {
  color: rgba(255, 255, 255, 0.7);
}

.msg-att {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.msg-image {
  max-width: 240px;
  max-height: 200px;
  border-radius: 6px;
  cursor: pointer;
  display: block;
}

.msg-file {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--rule);
  border-radius: 6px;
  background: var(--paper-2);
  cursor: pointer;
  text-align: left;
}

.msg--mine .msg-file {
  background: rgba(255, 255, 255, 0.15);
  border-color: rgba(255, 255, 255, 0.3);
}

.msg-file-name {
  font-size: 13px;
  color: var(--ink);
  max-width: 200px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.msg--mine .msg-file-name {
  color: #fff;
}

.msg-file-size {
  font-size: 11px;
  color: var(--ink-3);
}

.msg--mine .msg-file-size {
  color: rgba(255, 255, 255, 0.7);
}

/* ---------- 输入区 ---------- */
.chat-input {
  flex-shrink: 0;
  padding: 12px 16px;
  border-top: 1px solid var(--rule);
  background: #fff;
}

.chat-pending {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  margin-bottom: 8px;
  background: var(--brand-wash);
  border: 1px solid var(--brand-line);
  border-radius: 6px;
  font-size: 12.5px;
}

.chat-pending-name {
  color: var(--ink);
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.chat-pending-size {
  color: var(--ink-3);
}

.chat-input-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.chat-text {
  flex: 1;
  min-width: 0;
  height: 38px;
  padding: 0 12px;
  border: 1px solid var(--rule);
  border-radius: 8px;
  font-size: 14px;
  color: var(--ink);
  outline: none;
}

.chat-text:focus {
  border-color: var(--brand);
}

.chat-file-btn {
  flex-shrink: 0;
  width: 38px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--rule);
  border-radius: 8px;
  font-size: 20px;
  color: var(--ink-2);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
}

.chat-file-btn:hover {
  border-color: var(--brand);
  color: var(--brand);
}

.chat-file-input {
  display: none;
}

.chat-placeholder {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

@media (max-width: 720px) {
  .chat-shell {
    grid-template-columns: 1fr;
  }

  .messages-embedded .chat-shell {
    grid-template-rows: 140px minmax(0, 1fr);
    min-height: 500px;
  }

  .messages-toolbar { align-items: flex-start; }
  .messages-tip { flex-basis: 100%; }

  .chat-list {
    border-right: none;
    border-bottom: 1px solid var(--rule);
    max-height: 200px;
  }

  .chat-main {
    min-height: 320px;
  }
}
</style>
