<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter, useRoute, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { useSpaceLeaveGuard } from '../composables/spaceLeaveGuard'
import { canCaptureMeeting } from '../utils/meetingCapture'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  deleteAsrJob,
  getAsrJob,
  listAsrJobs,
  retryRecordingProcessing,
  type AsrJob
} from '../api/asr'
import { generateMeeting, getMeeting, saveMeetingContent, type MeetingResult } from '../api/meeting'
import { authStore } from '../stores/auth'
import MeetingSourceUpload from '../components/MeetingSourceUpload.vue'
import PhoneUploadDialog from '../components/PhoneUploadDialog.vue'
import { composeMeetingSources } from '../api/asr'
import { hasSavedTranscript } from '../utils/recordingProcessing'

const router = useRouter()
const meetingId = Number(useRoute().params.id)
const meeting = ref<MeetingResult | null>(null)
const canEdit = computed(() => meeting.value?.canEdit === true)
const canCapture = computed(() => canCaptureMeeting(meeting.value))
const savedTranscript = ref('')
const phoneUpload = ref(false)
const selectedSources = ref<number[]>([])
const mergedSources = ref(false)
const composing = ref(false)
const saving = ref(false)

const current = ref<AsrJob | null>(null)
const playbackUrl = computed(() => current.value?.fileUrl
  ? `${import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:3000/api'}${current.value.fileUrl}?token=${encodeURIComponent(authStore.token ?? '')}`
  : '')
const recent = ref<AsrJob[]>([])
const uploading = ref(false)

const generating = ref(false)
const transcript = ref('')
const pollingError = ref('')
let disposed = false
const downloadTranscript = () => {
  if (!transcript.value.trim()) return
  const url = URL.createObjectURL(new Blob([transcript.value], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `会议转写-${meetingId}.txt`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 轮询句柄：任务结束时必须清掉，否则离开页面还在打接口 */
let timer: number | null = null
let pollingSequence = 0

const stopPolling = () => {
  pollingSequence++
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
}

const isBusy = computed(
  () => current.value?.status === 'PENDING' || current.value?.status === 'RUNNING'
)

const statusText = (status: AsrJob['status']) => {
  switch (status) {
    case 'PENDING':
      return '排队中'
    case 'RUNNING':
      return '转写中'
    case 'SUCCEEDED':
      return '已转写'
    case 'FAILED':
      return '失败'
    default:
      return status
  }
}

const statusTone = (status: AsrJob['status']) => {
  switch (status) {
    case 'PENDING':
      return 'wait'
    case 'RUNNING':
      return 'live'
    case 'SUCCEEDED':
      return 'done'
    default:
      return 'cancel'
  }
}

const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`

  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const formatDuration = (seconds?: number | null) => {
  if (!seconds) return ''

  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60

  return `${minutes} 分 ${String(rest).padStart(2, '0')} 秒`
}

const applyJob = (job: AsrJob) => {
  if (disposed) return
  current.value = job
  mergedSources.value = false
  pollingError.value = ''
  transcript.value = job.transcript ?? ''
  savedTranscript.value = transcript.value

  if (job.status === 'PENDING' || job.status === 'RUNNING') {
    startPolling(job.id)
  } else {
    stopPolling()
  }
}

const startPolling = (jobId: number) => {
  stopPolling()
  if (disposed) return
  const sequence = pollingSequence

  timer = window.setInterval(async () => {
    try {
      const job = await getAsrJob(jobId)

      // 用户可能已经切到别的任务，晚到的旧结果不能覆盖当前页面
      if (disposed || sequence !== pollingSequence || current.value?.id !== job.id) {
        return
      }
      if (current.value.status === 'SUCCEEDED' || current.value.status === 'FAILED') return

      current.value = job
      transcript.value = job.transcript ?? ''
      savedTranscript.value = transcript.value

      if (job.status === 'SUCCEEDED' || job.status === 'FAILED') {
        stopPolling()

        if (job.status === 'SUCCEEDED') {
          ElMessage.success('转写完成，可以生成纪要了')
          await loadRecent()
        } else {
          ElMessage.error(job.error ?? '转写失败')
        }
      }
    } catch {
      if (disposed || sequence !== pollingSequence || current.value?.id !== jobId) return
      stopPolling()
      if (!disposed) pollingError.value = '暂时无法获取整理进度，后台任务仍可能继续。恢复网络后可刷新状态。'
    }
  }, 2500)
}

const refreshCurrent = async () => {
  if (!current.value || !pollingError.value) return
  const id = current.value.id
  try {
    const job = await getAsrJob(id)
    if (current.value?.id === id && pollingError.value) applyJob(job)
  } catch {
    if (!disposed && current.value?.id === id && pollingError.value) pollingError.value = '仍无法获取整理进度，请检查网络后再刷新。'
  }
}

const onUploaded = async (job: AsrJob) => { applyJob(job); await loadRecent() }
const retrying = ref(false)
const retryCurrent = async () => {
  if (!current.value || !canCapture.value || retrying.value || !canDiscardEdits()) return
  retrying.value = true
  try { applyJob(await retryRecordingProcessing(current.value.id)); await loadRecent() }
  catch (error: any) { ElMessage.error(error?.response?.data?.message ?? '重试失败，请稍后再试') }
  finally { retrying.value = false }
}
const moveSource = (index: number, direction: number) => {
  const target = index + direction
  if (target < 0 || target >= selectedSources.value.length) return
  const items = [...selectedSources.value]
  ;[items[index], items[target]] = [items[target]!, items[index]!]
  selectedSources.value = items
}
const composeSources = async () => {
  if (!canCapture.value || uploading.value || composing.value || !canDiscardEdits()) return
  composing.value = true
  try {
    const result = await composeMeetingSources(meetingId, selectedSources.value)
    const first = recent.value.find(item => item.id === selectedSources.value[0])
    if (!first) return
    stopPolling(); current.value = first; transcript.value = result.content; savedTranscript.value = ''; mergedSources.value = true
    ElMessage.success(result.requiresEditing ? '已合并完整文本，请精简至 10000 字后生成纪要' : '已按顺序合并，请核对后生成纪要')
  } catch (error: any) { ElMessage.error(error?.response?.data?.message ?? '资料合并失败') }
  finally { composing.value = false }
}

const loadRecent = async () => {
  try {
    recent.value = await listAsrJobs(meetingId)
  } catch {
    recent.value = []
  }
}

const openJob = async (job: AsrJob) => {
  if (uploading.value || generating.value || saving.value || !canDiscardEdits()) return
  try {
    applyJob(await getAsrJob(job.id))
  } catch {
    ElMessage.error('任务已不存在')
  }
}

const removeJob = async (job: AsrJob) => {
  if (!canEdit.value || uploading.value || generating.value || saving.value) return
  try {
    await ElMessageBox.confirm(
      `删除「${job.filename}」？磁盘上的文件也会一起清理。`,
      '删除上传记录',
      { confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }

  try {
    await deleteAsrJob(job.id)

    if (current.value?.id === job.id) {
      stopPolling()
      current.value = null
      transcript.value = ''
      savedTranscript.value = ''
    }

    await loadRecent()
    ElMessage.success('已删除')
  } catch {
    ElMessage.error('删除失败')
  }
}

const saveTranscript = async () => {
  if (!canCapture.value || generating.value || saving.value || uploading.value || isBusy.value || !transcript.value.trim()) return
  saving.value = true
  try {
    await saveMeetingContent(meetingId, transcript.value.trim())
    savedTranscript.value = transcript.value
    ElMessage.success('原文已保存到当前会议')
  } catch (error: any) { ElMessage.error(error?.response?.data?.message ?? '保存失败') }
  finally { saving.value = false }
}

const generate = async () => {
  if (!canCapture.value || generating.value || saving.value || uploading.value || isBusy.value) return
  const content = transcript.value.trim()

  if (!content) {
    ElMessage.warning('转写内容为空，无法生成纪要')
    return
  }

  generating.value = true

  try {
    const result = await generateMeeting({ meetingId, content })
    savedTranscript.value = transcript.value
    generating.value = false

    ElMessage.success('纪要已生成')
    router.push(`/history/${result.id}`)
  } catch (error: any) {
    ElMessage.error(error?.message ?? '生成失败，请稍后重试')
  } finally {
    generating.value = false
  }
}

const canDiscardEdits = () => transcript.value === savedTranscript.value || window.confirm('转写文本的修改尚未保存，确定放弃？')
const canLeave = () => {
  if (uploading.value || generating.value || saving.value) { ElMessage.warning('正在处理，请稍候'); return false }
  return canDiscardEdits()
}
onBeforeRouteLeave(canLeave)
onBeforeRouteUpdate((to, from) => to.params.id === from.params.id || canLeave())
useSpaceLeaveGuard(canLeave)
const beforeUnload = (event: BeforeUnloadEvent) => {
  if (uploading.value || generating.value || saving.value || transcript.value !== savedTranscript.value) { event.preventDefault(); event.returnValue = '' }
}
onMounted(async () => {
  window.addEventListener('beforeunload', beforeUnload)
  try { meeting.value = await getMeeting(meetingId) }
  catch { ElMessage.error('会议不存在或没有权限'); await router.replace('/history'); return }
  await loadRecent()

  const latest = recent.value[0]

  if (latest) {
    await openJob(latest)
  }
})

onBeforeUnmount(() => { disposed = true; stopPolling(); window.removeEventListener('beforeunload', beforeUnload) })
</script>

<template>
  <div class="page">
    <div class="page-narrow">
      <header class="page-head">
        <div>
          <h1>会议文件</h1>

          <p class="page-desc">
            {{ meeting?.title }} · 文件及转写结果归属于当前会议
          </p>
        </div>
        <el-button @click="router.push(`/history/${meetingId}`)">返回会议</el-button>
      </header>

      <p v-if="$route.query.from === 'phone'" class="page-desc">手机上传：请核对上方会议主题，文件将保存到这场会议。上传完成后可回到电脑刷新资料列表。</p>
      <el-button v-if="canEdit" @click="phoneUpload = true">手机上传</el-button>
      <PhoneUploadDialog v-model="phoneUpload" :meeting-id="meetingId" />
      <section v-if="canEdit" class="sheet up-sheet">
        <MeetingSourceUpload :meeting-id="meetingId" :disabled="generating || saving || composing || transcript !== savedTranscript" @uploaded="onUploaded" @busy="uploading = $event" />
      </section>

      <!-- 当前任务 -->
      <section v-if="current" class="sheet job-sheet">
        <header class="job-head">
          <div class="job-id">
            <span class="m-status" :class="`m-status--${statusTone(current.status)}`">
              {{ statusText(current.status) }}
            </span>

            <strong class="job-name">{{ mergedSources ? '多份资料合并文本' : current.filename }}</strong>
            <span class="job-meta">{{ formatSize(current.sizeBytes) }}</span>
            <span v-if="current.durationSec" class="job-meta">
              {{ formatDuration(current.durationSec) }}
            </span>
          </div>

          <el-button v-if="canEdit && !mergedSources" :disabled="uploading || generating || saving" link class="job-del" @click="removeJob(current)">
            删除
          </el-button>
        </header>

        <p v-if="current.provider === 'mock'" class="job-warn">
          当前使用的是本地占位转写通道（mock），文本是固定示例。配置腾讯云 ASR 凭据后才是真实转写。
        </p>

        <div v-if="pollingError" class="job-error" role="status">
          {{ pollingError }}
          <el-button @click="refreshCurrent">刷新状态</el-button>
        </div>

        <p v-if="isBusy && !pollingError" class="job-busy">
          正在服务端转写，一小时的录音通常需要几分钟；这个页面可以留着，也可以稍后回来查看。
        </p>

        <p v-else-if="current.status === 'FAILED'" class="job-error">
          {{ current.error || '转写失败' }}
          <el-button v-if="canCapture && !mergedSources && current.provider !== 'mock' && current.failure?.retryable !== false" :disabled="uploading || generating || saving" :loading="retrying" @click="retryCurrent">重试处理</el-button>
        </p>

        <audio v-if="!mergedSources && meeting?.canListenAudio && current.fileUrl && current.filename.match(/\.(mp3|wav|m4a|aac|flac|ogg|amr|mp4|webm|mov|mkv|m4v)$/i)"
          class="job-audio" :src="playbackUrl" controls preload="metadata" />

        <template v-if="hasSavedTranscript(current)">
          <div class="job-label">
            {{ canCapture ? '转写文本（可修改后保存或生成纪要）' : '转写文本' }}
          </div>

          <el-input v-model="transcript" :readonly="!canCapture || generating || saving || uploading" class="job-text" type="textarea" :rows="12" resize="vertical"
            placeholder="这里是会议原文" />

          <el-button :disabled="!transcript.trim()" @click="downloadTranscript">下载转写文本</el-button>

          <div v-if="canCapture" class="job-actions">
            <el-button :loading="saving" :disabled="generating || uploading || !transcript.trim() || transcript.length > 10000" @click="saveTranscript">保存原文</el-button>
            <el-button type="primary" :loading="generating" :disabled="saving || uploading || !transcript.trim() || transcript.length > 10000" @click="generate">
              生成纪要
            </el-button>

            <span class="job-hint">
              {{ transcript.length > 10000 ? '原文超过 10000 字，请精简后保存或生成' : '纪要将保存到当前会议，不会新建另一场会议' }}
            </span>
          </div>
        </template>
      </section>

      <!-- 最近上传 -->
      <section v-if="recent.length" class="sheet recent-sheet">
        <div class="recent-head">本会议资料 <el-button :disabled="uploading" @click="loadRecent">刷新列表</el-button></div>
        <div v-if="canCapture && selectedSources.length" class="source-order">
          <p>将按以下顺序合并（最多 20 份），原资料保留：</p>
          <div v-for="(id, index) in selectedSources" :key="id">
            {{ index + 1 }}. {{ recent.find(item => item.id === id)?.filename }}
            <el-button link :disabled="index === 0" @click="moveSource(index, -1)">上移</el-button>
            <el-button link :disabled="index === selectedSources.length - 1" @click="moveSource(index, 1)">下移</el-button>
          </div>
          <el-button type="primary" :loading="composing" :disabled="uploading || generating || saving || selectedSources.length > 20" @click="composeSources">按顺序合并整理</el-button>
        </div>

        <ul class="recent-list">
          <li v-for="job in recent" :key="job.id">
            <el-checkbox v-if="canCapture" v-model="selectedSources" :value="job.id" :disabled="!job.transcript?.trim() || !['SUCCEEDED','FAILED'].includes(job.status) || uploading || composing" :aria-label="'选择 ' + job.filename" />
            <button class="recent-row" type="button" @click="openJob(job)">
              <span class="m-status" :class="`m-status--${statusTone(job.status)}`">
                {{ statusText(job.status) }}
              </span>

              <span class="recent-name">{{ job.filename }}</span>
              <span class="recent-meta">{{ formatSize(job.sizeBytes) }}</span>
            </button>
          </li>
        </ul>
      </section>

      <p class="page-foot">
        提醒：录音属于敏感信息，转写完成并生成纪要后建议删除原文件；删除上传记录会一起清掉磁盘文件。
      </p>
    </div>
  </div>
</template>

<style scoped>
.source-order { padding:16px; background:var(--paper); font-size:13px; line-height:2; }
.recent-list li { display:flex; align-items:center; gap:10px; }
.recent-row { flex:1; min-width:0; }
.up-sheet {
  padding: 0;
  border: 1px dashed var(--rule);
  background: transparent;
}

.up-zone :deep(.el-upload-dragger) {
  padding: 34px 24px;
  background: var(--paper);
  border: none;
}

.up-main {
  display: grid;
  gap: 8px;
  justify-items: center;
}

.up-title {
  font-size: 15px;
  color: var(--ink);
}

.up-sub {
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--ink-3);
  max-width: 520px;
}

.job-sheet {
  margin-top: 18px;
  padding: 20px 22px 22px;
}

.job-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--rule);
}

.job-id {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.job-name {
  font-size: 14px;
  font-weight: 500;
  color: var(--ink);
}

.job-meta {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  color: var(--ink-3);
}

.job-warn {
  margin: 14px 0 0;
  padding: 9px 12px;
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--vermilion);
  background: var(--vermilion-wash);
  border-left: 2px solid var(--vermilion);
}

.job-busy,
.job-error {
  margin: 14px 0 0;
  font-size: 13px;
  line-height: 1.8;
  color: var(--ink-2);
}

.job-error {
  color: var(--vermilion);
}

.job-audio {
  width: 100%;
  margin-top: 14px;
}

.job-label {
  margin: 18px 0 8px;
  font-size: 12.5px;
  color: var(--ink-2);
}

.job-text :deep(textarea) {
  font-family: var(--font-serif, inherit);
  font-size: 14px;
  line-height: 1.9;
}

.job-actions {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: 14px;
  flex-wrap: wrap;
}

.job-hint {
  font-size: 12.5px;
  color: var(--ink-3);
}

.recent-sheet {
  margin-top: 18px;
  padding: 16px 22px 10px;
}

.recent-head {
  font-size: 12.5px;
  color: var(--ink-2);
  padding-bottom: 10px;
  border-bottom: 1px solid var(--rule);
}

.recent-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.recent-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--rule-soft);
  cursor: pointer;
  text-align: left;
}

.recent-row:last-child {
  border-bottom: none;
}

.recent-row:hover .recent-name {
  color: var(--brand);
}

.recent-name {
  flex: 1;
  font-size: 13.5px;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-meta {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  color: var(--ink-3);
}

.page-foot {
  margin: 18px 0 0;
  font-size: 12px;
  line-height: 1.8;
  color: var(--ink-3);
}
</style>
