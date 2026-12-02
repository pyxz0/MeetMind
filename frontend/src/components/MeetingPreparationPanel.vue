<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from 'vue'
import { useRouter, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { useSpaceLeaveGuard } from '../composables/spaceLeaveGuard'
import { ElMessage } from 'element-plus'
import type { MeetingRecord } from '../api/meeting'
import { saveMeetingAgenda } from '../api/preparation'
import { downloadMeetingCalendar } from '../utils/meetingCalendar'
import PhoneUploadDialog from './PhoneUploadDialog.vue'
const props = defineProps<{ meeting: MeetingRecord }>()
const emit = defineEmits<{ updated: [] }>()
const router = useRouter()
const editing = ref(false), saving = ref(false), phone = ref(false)
const agenda = ref('')
const dirty = () => editing.value && agenda.value !== (props.meeting.agenda ?? '')
const canLeave = () => !saving.value && (!dirty() || window.confirm('议程修改尚未保存，确定放弃？'))
onBeforeRouteLeave(canLeave); onBeforeRouteUpdate(canLeave); useSpaceLeaveGuard(canLeave)
const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty() || saving.value) { event.preventDefault(); event.returnValue = '' } }
window.addEventListener('beforeunload', beforeUnload)
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
watch(() => props.meeting.agenda, value => { if (!editing.value) agenda.value = value ?? '' }, { immediate: true })
const save = async () => {
  if (!props.meeting.canEdit || saving.value) return
  saving.value = true
  try { await saveMeetingAgenda(props.meeting.id, agenda.value); editing.value = false; emit('updated'); ElMessage.success('议程已保存') }
  catch (error: any) { ElMessage.error(error?.response?.data?.message ?? '议程保存失败') }
  finally { saving.value = false }
}
const calendar = () => { try { downloadMeetingCalendar(props.meeting); ElMessage.success('日历文件已下载，默认时长为一小时') } catch (error: any) { ElMessage.error(error.message) } }
</script>
<template>
  <section class="preparation-panel">
    <div class="preparation-tools">
      <strong>会前准备</strong>
      <el-button v-if="meeting.scheduledAt" @click="calendar">添加到日历</el-button>
      <el-button @click="router.push({ path:'/minutes', query:{ copy:meeting.id } })">复制为新会议</el-button>
      <el-button v-if="meeting.canEdit" @click="phone = true">手机上传</el-button>
      <el-button @click="router.push(`/history/${meeting.id}/upload`)">会议资料</el-button>
    </div>
    <div v-if="editing">
      <el-input v-model="agenda" type="textarea" :rows="5" maxlength="10000" placeholder="讨论议题、准备事项和上次未完成的行动项" />
      <el-button :loading="saving" @click="save">保存议程</el-button>
      <el-button :disabled="saving" @click="editing=false; agenda=meeting.agenda ?? ''">取消</el-button>
    </div>
    <template v-else>
      <p class="agenda">{{ meeting.agenda || '尚未填写议程' }}</p>
      <el-button v-if="meeting.canEdit" link @click="editing = true">{{ meeting.agenda ? '编辑议程' : '填写议程' }}</el-button>
    </template>
    <PhoneUploadDialog v-model="phone" :meeting-id="meeting.id" />
  </section>
</template>
<style scoped>
.preparation-panel { padding:20px 28px; border-bottom:1px solid var(--rule); background:var(--paper); }
.preparation-tools { display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
.preparation-tools strong { margin-right:auto; }.preparation-tools .el-button { margin-left:0; }
.agenda { white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.8; font-size:14px; color:var(--ink-3); margin:14px 0 4px; }
</style>
