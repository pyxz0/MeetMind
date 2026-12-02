<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import api from '../api/http'
import { useVisiblePolling } from '../composables/visiblePolling'
const props = defineProps<{ meetingId: number }>()
const emit = defineEmits<{ completed: [] }>()
interface State { enabled: boolean; canSync: boolean; message: string; event: { id: number; status: string; error: string | null; receivedAt: string } | null }
const state = ref<State | null>(null), error = ref(''), busy = ref(false)
const router = useRouter()
let disposed = false
let activeBefore = false
const active = computed(() => ['RECEIVED','PROCESSING'].includes(state.value?.event?.status ?? ''))
const statusLabel = computed(() => ({ RECEIVED: '等待同步', PROCESSING: '正在同步与整理', PROCESSED: '已同步并整理', FAILED: '同步未完成', NEEDS_REVIEW: '需要核对资料' }[state.value?.event?.status ?? ''] ?? '平台资料同步'))
const load = async () => {
  try {
    const result = (await api.get<State>(`/platforms/meetings/${props.meetingId}/sync`)).data
    if (disposed) return
    state.value = result; error.value = ''
    if (activeBefore && !active.value) emit('completed')
    activeBefore = active.value
  } catch { if (!disposed) error.value = '暂时无法获取同步状态，请刷新重试' }
}
const sync = async () => {
  if (busy.value || active.value || !state.value?.canSync) return
  busy.value = true
  try { await api.post(`/platforms/meetings/${props.meetingId}/sync`); await load(); ElMessage.success('已提交后台同步，可离开页面，纪要草稿完成后会收到通知') }
  catch (cause: any) { ElMessage.error(cause?.response?.data?.message ?? '同步提交失败') }
  finally { busy.value = false }
}
onMounted(load)
useVisiblePolling(load, 4000, () => active.value)
onBeforeUnmount(() => { disposed = true })
</script>
<template>
  <section class="platform-sync">
    <div><strong>{{ statusLabel }}</strong><p role="status">{{ error || state?.event?.error || state?.message }}</p><p v-if="active">后台将按录制顺序处理全部资料，请稍候。</p></div>
    <div class="sync-actions">
      <el-button v-if="state?.canSync" :disabled="active" :loading="busy" @click="sync">{{ active ? '同步中' : state.event ? '重新同步' : '同步平台资料' }}</el-button>
      <el-button v-if="error" @click="load">刷新状态</el-button>
      <el-button @click="router.push(`/history/${meetingId}/upload`)">查看或导入资料</el-button>
    </div>
  </section>
</template>
<style scoped>
.platform-sync { padding:18px 28px; display:flex; align-items:center; justify-content:space-between; gap:16px; flex-wrap:wrap; border-bottom:1px solid var(--rule); }
.platform-sync p { font-size:13px; line-height:1.7; color:var(--ink-3); margin:6px 0 0; }.sync-actions { display:flex; flex-wrap:wrap; gap:8px; }.sync-actions .el-button { margin-left:0; }
</style>
