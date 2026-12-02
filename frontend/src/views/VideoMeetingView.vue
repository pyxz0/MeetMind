<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import type TRTC from 'trtc-sdk-v5'
import { getMeeting } from '../api/meeting'
import { heartbeatVideo, joinVideo, leaveVideo, videoStatus, type VideoStatus, type VideoParticipant } from '../api/video'
import { VideoConnection, videoError } from '../utils/videoConnection'
import { useSpaceLeaveGuard } from '../composables/spaceLeaveGuard'
import { authStore } from '../stores/auth'

const route = useRoute(), router = useRouter(), meetingId = Number(route.params.id)
const title = ref('视频会议'), status = ref<VideoStatus>(), error = ref(''), loading = ref(true), busy = ref(false)
const joined = ref(false), camera = ref(false), microphone = ref(false), sharing = ref(false), autoplay = ref(false)
const leaving = ref(false)
const connectionLabel = ref('尚未加入'), localView = ref<HTMLElement>(), shareView = ref<HTMLElement>()
const microphoneLevel = ref(0)
const participants = ref<VideoParticipant[]>([])
type Peer = { userId: string; video: boolean; screen: boolean; audio: boolean }
const peers = ref<Peer[]>([])
let rtc: TRTC | undefined, lifecycle: VideoConnection | undefined, sessionId: string | undefined
let timer: ReturnType<typeof setInterval> | undefined, lastHeartbeat = 0, heartbeatBusy = false, disposed = false, epoch = 0
let leavePromise: Promise<void> | undefined
const canShare = typeof navigator.mediaDevices?.getDisplayMedia === 'function'
const secure = window.isSecureContext
const nameOf = (id: string) => participants.value.find(p => p.rtcUserId === id)?.name ?? '参会成员'
const remoteId = (id: string, screen = false) => `video-${id}-${screen ? 'sub' : 'main'}`
const peer = (id: string) => {
  let item = peers.value.find(p => p.userId === id)
  if (!item) { peers.value.push({ userId: id, video: false, screen: false, audio: false }); item = peers.value.at(-1)! }
  return item
}
const hasDevices = computed(() => camera.value || microphone.value || sharing.value)

async function client() {
  if (rtc && lifecycle && !lifecycle.closed) return rtc
  const version = epoch
  const loaded = (await import('trtc-sdk-v5')).default
  const support = await loaded.isSupported()
  if (!support.result || !secure) throw new Error('Browser unsupported')
  if (disposed || version !== epoch) throw new DOMException('页面已离开', 'AbortError')
  const instance = loaded.create()
  rtc = instance; lifecycle = new VideoConnection(instance)
  instance.on(loaded.EVENT.REMOTE_USER_ENTER, ({ userId }) => { if (rtc === instance) peer(userId) })
  instance.on(loaded.EVENT.REMOTE_USER_EXIT, ({ userId }) => { if (rtc === instance) peers.value = peers.value.filter(p => p.userId !== userId) })
  instance.on(loaded.EVENT.REMOTE_AUDIO_AVAILABLE, ({ userId }) => { if (rtc === instance) peer(userId).audio = true })
  instance.on(loaded.EVENT.REMOTE_AUDIO_UNAVAILABLE, ({ userId }) => { if (rtc === instance) peer(userId).audio = false })
  instance.on(loaded.EVENT.REMOTE_VIDEO_AVAILABLE, async ({ userId, streamType }) => {
    if (rtc !== instance) return
    const screen = streamType === loaded.TYPE.STREAM_TYPE_SUB
    if (screen) peer(userId).screen = true; else peer(userId).video = true
    await nextTick()
    if (rtc !== instance) return
    try { await instance.startRemoteVideo({ userId, streamType, view: remoteId(userId, screen), option: { fillMode: 'contain' } }) }
    catch { if (rtc === instance) error.value = '部分画面未能加载，可退出后重新加入' }
  })
  instance.on(loaded.EVENT.REMOTE_VIDEO_UNAVAILABLE, ({ userId, streamType }) => {
    if (rtc !== instance) return
    if (streamType === loaded.TYPE.STREAM_TYPE_SUB) peer(userId).screen = false; else peer(userId).video = false
  })
  instance.on(loaded.EVENT.SCREEN_SHARE_STOPPED, () => { if (rtc === instance) sharing.value = false })
  instance.enableAudioVolumeEvaluation(500)
  instance.on(loaded.EVENT.AUDIO_VOLUME, ({ result }) => { if (rtc === instance) microphoneLevel.value = result.find(item => !item.userId)?.volume ?? 0 })
  instance.on(loaded.EVENT.AUTOPLAY_FAILED, () => { if (rtc === instance) autoplay.value = true })
  instance.on(loaded.EVENT.KICKED_OUT, () => { if (rtc === instance) { error.value = '本次视频连接已结束，请核对参会权限后重新加入'; void leave() } })
  instance.on(loaded.EVENT.CONNECTION_STATE_CHANGED, ({ state }) => {
    if (rtc !== instance) return
    connectionLabel.value = state === 'CONNECTED' ? '通话中' : state === 'CONNECTING' ? '正在连接' : '连接中断'
  })
  instance.on(loaded.EVENT.ERROR, () => { if (rtc === instance) error.value = '视频连接出现问题，请检查网络；持续异常时可退出后重新加入' })
  return instance
}
async function action(fn: () => Promise<void>) {
  if (busy.value || leaving.value || disposed) return
  busy.value = true; error.value = ''
  try { await fn() } catch (e) { if (!disposed) error.value = videoError(e) } finally { busy.value = false }
}
const toggleCamera = () => action(async () => {
  const instance = await client(), life = lifecycle!
  if (camera.value) { await life.run(() => instance.stopLocalVideo()); camera.value = false }
  else { await life.run(() => instance.startLocalVideo({ view: localView.value!, publish: joined.value, option: { profile: '480p', mirror: true } })); camera.value = true }
})
const toggleMicrophone = () => action(async () => {
  const instance = await client(), life = lifecycle!
  if (microphone.value) { await life.run(() => instance.stopLocalAudio()); microphone.value = false }
  else { await life.run(() => instance.startLocalAudio({ publish: joined.value })); microphone.value = true }
})
const toggleShare = () => action(async () => {
  if (!rtc || !lifecycle || !joined.value) return
  const instance = rtc
  if (sharing.value) { await lifecycle.run(() => instance.stopScreenShare()); sharing.value = false }
  else {
    await lifecycle.run(() => instance.startScreenShare({ view: shareView.value!, option: { systemAudio: true } }))
    sharing.value = true
  }
})
async function pulse() {
  if (!sessionId || heartbeatBusy) return
  const id = sessionId
  heartbeatBusy = true
  try {
    const result = await heartbeatVideo(meetingId, id)
    if (id === sessionId) { participants.value = result.participants; lastHeartbeat = Date.now() }
  } catch (e: any) {
    if (id !== sessionId) return
    if ([401,403,404,409,503].includes(e?.response?.status) || Date.now() - lastHeartbeat > 60000) {
      error.value = '无法继续确认参会权限，已停止本次连接；恢复后可重新加入'
      await leave()
    } else { error.value = '网络不稳定，正在重新确认连接' }
  } finally { heartbeatBusy = false }
}
const join = () => action(async () => {
  if (!status.value?.ready || joined.value) return
  const instance = await client(), life = lifecycle!, version = epoch
  let ticket: Awaited<ReturnType<typeof joinVideo>> | undefined
  try {
    ticket = await joinVideo(meetingId)
    if (disposed || version !== epoch) { await leaveVideo(meetingId, ticket.sessionId); return }
    sessionId = ticket.sessionId
    const { sessionId: _, ...credentials } = ticket
    await life.run(() => instance.enterRoom(credentials))
    if (camera.value) await life.run(() => instance.updateLocalVideo({ publish: true }))
    if (microphone.value) await life.run(() => instance.updateLocalAudio({ publish: true }))
    joined.value = true; connectionLabel.value = '通话中'; lastHeartbeat = Date.now()
    await pulse()
    if (joined.value) timer = setInterval(() => { void pulse() }, 20000)
  } catch (e) { await leave(); throw e }
})
function leave(): Promise<void> {
  if (leavePromise) return leavePromise
  leaving.value = true
  epoch++
  if (timer) clearInterval(timer)
  timer = undefined
  const life = lifecycle, id = sessionId
  sessionId = undefined; lifecycle = undefined; rtc = undefined
  joined.value = false; camera.value = false; microphone.value = false; sharing.value = false; autoplay.value = false
  microphoneLevel.value = 0
  peers.value = []; participants.value = []; connectionLabel.value = '已离开'
  leavePromise = Promise.allSettled([life?.close(), id ? leaveVideo(meetingId, id) : Promise.resolve()])
    .then(() => undefined).finally(() => { leaving.value = false; leavePromise = undefined })
  return leavePromise
}
const leavePage = async () => {
  if ((joined.value || busy.value || hasDevices.value) && !window.confirm('离开此页面将停止摄像头、麦克风和视频连接，确定离开？')) return false
  await leave(); return true
}
onBeforeRouteLeave(leavePage)
onBeforeRouteUpdate(async (to) => { const allowed = await leavePage(); if (allowed) window.location.assign(to.fullPath); return false })
useSpaceLeaveGuard(leavePage)
const beforeUnload = (event: BeforeUnloadEvent) => { if (joined.value || busy.value || hasDevices.value) { event.preventDefault(); event.returnValue = '' } }
const pageHide = () => { void leave() }
onMounted(async () => {
  window.addEventListener('beforeunload', beforeUnload); window.addEventListener('pagehide', pageHide)
  try {
    const [meeting, state] = await Promise.all([getMeeting(meetingId), videoStatus(meetingId)])
    if (disposed) return
    title.value = meeting.title || '视频会议'; status.value = state
  } catch (e) { error.value = videoError(e) } finally { loading.value = false }
})
onBeforeUnmount(() => {
  disposed = true; void leave()
  window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('pagehide', pageHide)
})
</script>

<template>
  <main class="video-page">
    <header class="video-heading">
      <div><el-button link @click="router.push(`/history/${meetingId}`)">← 返回会议</el-button><h1>{{ title }}</h1><p>{{ joined ? connectionLabel : '入会前可检查设备，也可关闭设备加入' }}</p></div>
      <span v-if="joined" class="live-state">{{ peers.length + 1 }} 人在会</span>
    </header>
    <p v-if="loading">正在获取参会信息…</p>
    <el-alert v-if="error" :title="error" type="warning" show-icon :closable="false" role="alert" />
    <el-alert v-if="!secure" title="请通过 HTTPS 或本机地址打开，以使用摄像头和麦克风" type="warning" :closable="false" />
    <el-alert v-if="status && !status.ready" :title="status.message" type="info" :closable="false" />
    <template v-if="status?.eligible">
      <div class="video-grid">
        <article class="video-tile">
          <div ref="localView" class="video-surface" />
          <div v-if="!camera" class="video-placeholder"><span>{{ authStore.user?.name?.slice(0,1) || '我' }}</span><p>摄像头未开启</p></div>
          <div class="video-caption">{{ authStore.user?.name || '我' }}（我） · {{ microphone ? '麦克风已开启' : '麦克风已关闭' }}</div>
        </article>
        <article v-for="person in peers" :key="person.userId" class="video-tile">
          <div :id="remoteId(person.userId)" class="video-surface" />
          <div v-if="!person.video" class="video-placeholder"><span>{{ nameOf(person.userId).slice(0,1) }}</span><p>摄像头未开启</p></div>
          <div class="video-caption">{{ nameOf(person.userId) }} · {{ person.audio ? '麦克风已开启' : '麦克风已关闭' }}</div>
        </article>
      </div>
      <section v-show="sharing" class="shared-screen"><h2>正在分享我的屏幕</h2><div ref="shareView" class="share-surface" /></section>
      <section v-for="person in peers.filter(p => p.screen)" :key="`share-${person.userId}`" class="shared-screen"><h2>{{ nameOf(person.userId) }}正在分享屏幕</h2><div :id="remoteId(person.userId, true)" class="share-surface" /></section>
      <div v-if="autoplay" class="audio-resume"><el-button @click="autoplay = false">点击播放会议声音</el-button></div>
      <div class="video-controls">
        <el-button :disabled="busy || leaving || !secure" :type="microphone ? 'primary' : 'default'" @click="toggleMicrophone">{{ microphone ? '关闭麦克风' : '开启麦克风' }}</el-button>
        <el-button :disabled="busy || leaving || !secure" :type="camera ? 'primary' : 'default'" @click="toggleCamera">{{ camera ? '关闭摄像头' : '开启摄像头' }}</el-button>
        <el-button v-if="joined" :disabled="busy || leaving || !canShare" @click="toggleShare">{{ sharing ? '停止共享' : '共享屏幕' }}</el-button>
        <el-button v-if="!joined" type="primary" :disabled="busy || leaving || !status.ready || !secure" :loading="busy || leaving" @click="join">加入视频会议</el-button>
        <el-button v-else type="danger" :disabled="busy || leaving" @click="leave">离开会议</el-button>
      </div>
      <div v-if="microphone" class="microphone-meter"><label for="microphone-level">麦克风音量</label><meter id="microphone-level" min="0" max="100" :value="microphoneLevel">{{ microphoneLevel }}</meter></div>
      <p class="video-help">{{ joined ? '摄像头、麦克风和共享画面会传送给本场会议的参会者。本版本不自动录制。' : '设备检查仅在本机预览；点击加入后，已开启的摄像头和麦克风才会传送给参会者。' }}</p>
      <p v-if="!canShare" class="video-help">当前浏览器不支持发起屏幕共享，可使用电脑端 Chrome 或 Edge。</p>
    </template>
  </main>
</template>

<style scoped>
.video-page { max-width:1280px; margin:0 auto; padding:28px; color:var(--ink); }
.video-heading { display:flex; justify-content:space-between; align-items:center; gap:16px; margin-bottom:20px; }
h1 { font-size:26px; margin:16px 0 8px; overflow-wrap:anywhere; } .video-heading p,.video-help { color:var(--ink-3); font-size:14px; line-height:1.8; }
.live-state { padding:8px 12px; border-radius:20px; color:#187149; background:#e8f5ec; white-space:nowrap; }
.el-alert { margin-bottom:16px; } .video-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:16px; margin-top:20px; }
.video-tile { position:relative; border-radius:14px; background:#17202f; overflow:hidden; aspect-ratio:16/10; min-height:200px; }
.video-surface { position:absolute; inset:0 0 40px; } .video-placeholder { position:absolute; inset:0 0 40px; display:flex; flex-direction:column; align-items:center; justify-content:center; color:#bdc8d8; }
.video-placeholder span { font-size:30px; width:66px; height:66px; line-height:66px; text-align:center; border-radius:50%; background:#334159; }.video-placeholder p { font-size:13px; }
.video-caption { position:absolute; bottom:0; left:0; right:0; padding:12px 14px; font-size:13px; color:#f5f7fc; background:#111a28; }
.video-controls { display:flex; justify-content:center; gap:12px; flex-wrap:wrap; padding:22px 0 8px; }.video-controls .el-button { margin:0; }
.video-help { text-align:center; }.shared-screen { margin-top:20px; }.shared-screen h2 { font-size:16px; }.share-surface { background:#17202f; width:100%; aspect-ratio:16/9; border-radius:12px; overflow:hidden; }.audio-resume { text-align:center; padding:14px; }
.microphone-meter { display:flex; align-items:center; justify-content:center; gap:10px; margin:12px 0; color:var(--ink-3); font-size:13px; }
@media(max-width:600px) { .video-page { padding:16px; } h1 { font-size:21px; }.video-grid { grid-template-columns:1fr; } }
</style>
