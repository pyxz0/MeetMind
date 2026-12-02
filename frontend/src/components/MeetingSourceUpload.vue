<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ElMessage } from 'element-plus'
import { uploadAsrJob, type AsrJob } from '../api/asr'
import { takeMeetingFiles } from '../utils/sourceHandoff'
import { useSpaceLeaveGuard } from '../composables/spaceLeaveGuard'
import { validateMeetingFile } from '../utils/meetingFiles'
const props = defineProps<{ meetingId: number; disabled?: boolean }>()
const emit = defineEmits<{ uploaded: [job: AsrJob]; busy: [value: boolean] }>()
type Item = { id: string; file: File; status: 'waiting' | 'uploading' | 'done' | 'failed'; progress: number; error: string }
const queue = ref<Item[]>([])
const running = ref(false)
const pending = computed(() => queue.value.some(item => item.status !== 'done'))
const select = (upload: { raw?: File }) => {
  const file = upload.raw
  if (!file || props.disabled || running.value) return
  const error = validateMeetingFile(file, queue.value.map(item => item.file))
  if (error) { ElMessage.warning(`${file.name}：${error}`); return }
  queue.value.push({ id: crypto.randomUUID(), file, status: 'waiting', progress: 0, error: '' })
}
const uploadAll = async () => {
  if (running.value || props.disabled) return
  running.value = true; emit('busy', true)
  try {
    for (const item of queue.value) {
      if (item.status === 'done') continue
      item.status = 'uploading'; item.error = ''; item.progress = 0
      try {
        const job = await uploadAsrJob(item.file, percent => { item.progress = percent }, props.meetingId)
        item.status = 'done'; emit('uploaded', job)
      } catch (error: any) {
        item.status = 'failed'
        const message = error?.response?.data?.message
        item.error = typeof message === 'string' ? message : '上传失败，可重试此文件'
      }
    }
  } finally { running.value = false; emit('busy', false) }
}
const leave = () => {
  if (running.value) { ElMessage.warning('正在上传，请等待完成'); return false }
  return !pending.value || window.confirm('还有未上传的文件，确定离开并放弃本批文件？')
}
const beforeUnload = (event: BeforeUnloadEvent) => {
  if (pending.value) { event.preventDefault(); event.returnValue = '' }
}
onBeforeRouteLeave(leave)
onBeforeRouteUpdate(leave)
useSpaceLeaveGuard(leave)
onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  takeMeetingFiles(props.meetingId).forEach(file => select({ raw: file }))
  if (queue.value.length) void uploadAll()
})
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
</script>

<template>
  <section class="source-upload">
    <el-upload drag multiple :auto-upload="false" :show-file-list="false" :on-change="select"
      :disabled="disabled || running" accept=".mp3,.wav,.m4a,.aac,.flac,.ogg,.amr,.mp4,.mov,.mkv,.webm,.m4v,.txt,.md,.docx,.srt,.vtt">
      <strong>拖入录音或逐字稿，也可点击选择</strong>
      <p>支持音视频、TXT、MD、DOCX、SRT、VTT；音视频每份 300MB，文本每份 10MB。每批最多 20 份、600MB。</p>
    </el-upload>
    <ol v-if="queue.length" class="source-queue">
      <li v-for="item in queue" :key="item.id">
        <span>{{ item.file.name }}</span>
        <span>{{ item.status === 'done' ? '已上传' : item.status === 'uploading' ? `上传 ${item.progress}%` : item.status === 'failed' ? item.error : '等待上传' }}</span>
        <el-button v-if="!running" link @click="queue = queue.filter(row => row.id !== item.id)">移出本批</el-button>
      </li>
    </ol>
    <el-button v-if="pending" type="primary" :loading="running" :disabled="disabled" @click="uploadAll">{{ queue.some(item => item.status === 'failed') ? '重试未完成文件' : '开始上传' }}</el-button>
  </section>
</template>
<style scoped>
.source-upload { padding:20px; }
.source-upload p { color:var(--ink-3); font-size:13px; line-height:1.7; }
.source-queue { padding-left:20px; }
.source-queue li { padding:8px 0; display:flex; flex-wrap:wrap; gap:12px; border-bottom:1px solid var(--rule); font-size:13px; }
.source-queue li span:first-child { flex:1; min-width:120px; overflow-wrap:anywhere; }
</style>
