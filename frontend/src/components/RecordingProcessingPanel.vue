<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { listAsrJobs, processMeetingRecording, retryRecordingProcessing, type AsrJob } from '../api/asr'
import { useRecordingReadiness } from '../composables/useRecordingReadiness'
import { canSubmitRecording, recordingActionLabel } from '../utils/recordingProcessing'
const props = defineProps<{ meetingId: number; hasAudio: boolean; canProcess: boolean }>()
const emit = defineEmits<{ completed: [] }>()
const router = useRouter()
const job = ref<AsrJob | null>(null)
const busy = ref(false)
const error = ref('')
const { ready, checking, message, refresh } = useRecordingReadiness()
const canStart = computed(() => props.canProcess && !error.value && canSubmitRecording(job.value, ready.value))
const requiresReadiness = computed(() => !job.value || (job.value.status === 'FAILED' && job.value.transcript === null))
let timer: ReturnType<typeof setTimeout> | undefined
let disposed = false
let observedRunning = false
const load = async () => {
  clearTimeout(timer)
  try {
    const jobs = await listAsrJobs(props.meetingId)
    if (disposed) return
    job.value = jobs.find(item => item.autoGenerate) ?? null
    error.value = ''
    if (job.value && ['PENDING', 'RUNNING'].includes(job.value.status)) {
      observedRunning = true
      timer = setTimeout(load, 3000)
    } else if (observedRunning) { observedRunning = false; emit('completed') }
  } catch { if (!disposed) error.value = '整理状态暂时无法获取，请点击刷新。' }
}
const start = async () => {
  if (busy.value || !canStart.value) return
  busy.value = true
  try {
    job.value = job.value?.status === 'FAILED' ? await retryRecordingProcessing(job.value.id) : await processMeetingRecording(props.meetingId)
    await load()
    if (job.value?.status !== 'FAILED') ElMessage.success('已提交后台整理，完成后会收到站内通知')
  } catch (cause: any) { ElMessage.error(cause?.response?.data?.message ?? '整理提交失败，请重试') }
  finally { busy.value = false }
}
onMounted(load)
onBeforeUnmount(() => { disposed = true; clearTimeout(timer) })
</script>

<template>
  <section v-if="job || error || (hasAudio && canProcess)" class="processing-panel">
    <div>
      <strong>{{ error ? '整理状态' : !job ? '录音已保存' : job.status === 'FAILED' ? '整理未完成' : job.status === 'SUCCEEDED' ? '纪要草稿已生成' : job.generationId ? '正在生成纪要草稿' : '正在转写录音' }}</strong>
      <p role="status" aria-live="polite">{{ error || (job?.status === 'FAILED' ? job.error : job?.status === 'SUCCEEDED' ? '请核对纪要，确认后再推进相关行动项。' : job ? '任务在后台继续，可离开页面；完成后会收到站内通知。' : !ready ? message : '可自动转写并生成纪要草稿，原始录音会保留。') }}</p>
      <p v-if="job?.status === 'FAILED' && hasAudio">原始录音已保留，可在本页回听。</p>
      <p v-if="job?.status === 'FAILED' && requiresReadiness && !ready">{{ message }}</p>
    </div>
    <div class="processing-actions">
      <el-button v-if="error" @click="load">刷新状态</el-button>
      <el-button v-if="job?.status === 'FAILED'" @click="router.push(`/history/${meetingId}/upload`)">{{ job.transcript !== null ? '查看转写文本' : '查看会议文件' }}</el-button>
      <el-button v-if="canProcess && requiresReadiness && !ready" :loading="checking" @click="refresh">重新检查</el-button>
      <el-button v-if="canProcess && (!job || (job.status === 'FAILED' && job.failure?.retryable !== false))" type="primary" :disabled="!canStart" :loading="busy" @click="start">{{ recordingActionLabel(job) }}</el-button>
    </div>
  </section>
</template>

<style scoped>
.processing-panel { padding:18px 28px; border-bottom:1px solid var(--rule); background:var(--paper); display:flex; gap:16px; align-items:center; justify-content:space-between; flex-wrap:wrap; }
.processing-panel p { margin:6px 0 0; color:var(--ink-3); font-size:13px; line-height:1.7; }
.processing-actions { display:flex; flex-wrap:wrap; gap:8px; }
.processing-actions .el-button + .el-button { margin-left:0; }
</style>
