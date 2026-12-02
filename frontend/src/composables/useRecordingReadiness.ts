import { computed, onMounted, ref } from 'vue'
import { getRecordingReadiness, type RecordingReadiness } from '../api/asr'

export function useRecordingReadiness() {
  const status = ref<RecordingReadiness | null>(null)
  const checking = ref(false)
  const error = ref('')
  const refresh = async () => {
    if (checking.value) return
    checking.value = true
    try { status.value = await getRecordingReadiness(); error.value = '' }
    catch { status.value = null; error.value = '暂时无法检查录音整理服务，可先保存录音，稍后重新检查。' }
    finally { checking.value = false }
  }
  onMounted(refresh)
  return {
    ready: computed(() => status.value?.ready === true), checking, refresh,
    message: computed(() => error.value || status.value?.message || '正在检查录音整理服务…'),
  }
}
