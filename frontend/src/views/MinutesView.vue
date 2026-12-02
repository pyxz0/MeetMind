<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useSpaceLeaveGuard } from '../composables/spaceLeaveGuard'
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router'
import { ElMessage } from 'element-plus'
import { createScheduledMeeting, getPlatformStatus, type PlatformStatus } from '../api/meeting'
import { listContacts, type Contact } from '../api/auth'
import { listFriends } from '../api/friends'
import { listMyTenants, type MyTenant } from '../api/tenants'
import { authStore } from '../stores/auth'
import { parseMeetingInvitation, invitationJoinText } from '../utils/meetingInvitation'
import { builtInTemplates, listMeetingTemplates, saveMeetingTemplate, deleteMeetingTemplate, getMeetingPreparation, type MeetingTemplate, type Preparation } from '../api/preparation'
import { stageMeetingFiles } from '../utils/sourceHandoff'
import { validateMeetingFile } from '../utils/meetingFiles'

const router = useRouter()
const route = useRoute()

const form = reactive({
  title: '',
  agenda: '',
  timing: 'now',
  scheduledAt: '' as string | number | Date | '',
  /**
   * 会议归属的空间。
   *
   * 默认 = 当前浏览的空间（空串表示交给后端按当前空间处理）。
   * 只有多于一个空间时才显示选择器 —— 只有一个还让选是多余的一步。
   */
  tenantId: '',
  leaderIds: [] as number[],
  memberIds: [] as number[],
  /** 是否同时到腾讯会议建会 */
  syncToTencent: false,
  /** 手动填写的会议号 / 入会链接 / 整段邀请文本 */
  joinText: '',
})

const templates = ref<MeetingTemplate[]>([])
const templateChoice = ref('')
const templateName = ref('')
const selectedFiles = ref<File[]>([])
let creationCompleted = false
const addSource = (upload: { raw?: File }) => {
  if (!upload.raw || submitting.value) return
  const error = validateMeetingFile(upload.raw, selectedFiles.value)
  if (error) { ElMessage.warning(`${upload.raw.name}：${error}`); return }
  selectedFiles.value.push(upload.raw)
  if (!form.title.trim()) form.title = upload.raw.name.replace(/\.[^.]+$/, '').slice(0, 200)
}
const applyPreparation = async (value: Preparation) => {
  await loadContacts()
  const allowed = new Set([authStore.user?.id, ...contacts.value.map(item => item.id)])
  form.title = value.title; form.agenda = value.agenda
  if (value.agenda.length > 10000) ElMessage.warning('已保留全部议程和未完成事项，请精简至 10000 字后创建会议')
  form.leaderIds = value.leaderIds.filter(id => allowed.has(id))
  form.memberIds = value.memberIds.filter(id => allowed.has(id))
  if (form.leaderIds.length !== value.leaderIds.length || form.memberIds.length !== value.memberIds.length) ElMessage.info('已移除当前空间中不可邀请的成员，请核对名单')
}
const useTemplate = async () => {
  const item = [...builtInTemplates, ...templates.value].find(value => value.id === templateChoice.value)
  if (item) await applyPreparation(item)
}
const saveTemplate = async () => {
  if (!templateName.value.trim()) { ElMessage.warning('请填写模板名称'); return }
  try {
    await saveMeetingTemplate({ name: templateName.value.trim(), title: form.title, agenda: form.agenda, leaderIds: form.leaderIds, memberIds: form.memberIds })
    templates.value = await listMeetingTemplates(); templateName.value = ''; ElMessage.success('模板已保存，仅你在当前空间可见')
  } catch (error: any) { ElMessage.error(error?.response?.data?.message ?? '模板保存失败') }
}
const removeTemplate = async () => {
  if (!templates.value.some(item => item.id === templateChoice.value)) return
  try { await deleteMeetingTemplate(templateChoice.value); templates.value = await listMeetingTemplates(); templateChoice.value = '' }
  catch { ElMessage.error('模板删除失败') }
}
const hasInput = () => !!(form.title.trim() || form.agenda.trim() || form.joinText.trim() || form.scheduledAt || form.leaderIds.length || form.memberIds.length || form.syncToTencent || selectedFiles.value.length)
const canLeave = () => {
  if (submitting.value) { ElMessage.warning('正在创建会议，请稍候'); return false }
  return creationCompleted || !hasInput() || window.confirm('会议尚未创建，填写的内容和所选资料将被放弃，确定离开？')
}
onBeforeRouteLeave(canLeave); useSpaceLeaveGuard(canLeave)
const beforeUnload = (event: BeforeUnloadEvent) => { if (!creationCompleted && (hasInput() || submitting.value)) { event.preventDefault(); event.returnValue = '' } }
window.addEventListener('beforeunload', beforeUnload)
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
const invitationHint = ref('')
let filledTitle = ''
let filledTime = ''
watch(() => form.joinText, (text) => {
  const parsed = parseMeetingInvitation(text)
  const changed: string[] = []
  if (parsed.title && (!form.title.trim() || form.title === filledTitle)) {
    form.title = parsed.title; filledTitle = parsed.title; changed.push('主题')
  }
  if (parsed.scheduledAt && (!form.scheduledAt || form.scheduledAt === filledTime)) {
    form.timing = 'scheduled'; form.scheduledAt = parsed.scheduledAt
    filledTime = parsed.scheduledAt; changed.push('时间')
  }
  invitationHint.value = changed.length ? `已识别并填入${changed.join('、')}，请核对时间（北京时间）后创建。` : ''
})

/** 我所属的空间；只有一个时不显示选择器 */
const tenants = ref<MyTenant[]>([])

const loadTenants = async () => {
  if (!authStore.isAuthenticated.value) return

  try {
    tenants.value = await listMyTenants()

    /**
     * 默认选中当前空间，而不是留空显示 placeholder。
     *
     * 让用户一眼看到"这场会会落到哪"，比一个「请选择」更明确 ——
     * 这个选择会影响谁能在列表里看到这场会。
     */
    const active = tenants.value.find((item) => item.isActive)

    if (active && !form.tenantId) {
      form.tenantId = active.id
    }
  } catch {
    tenants.value = []
  }
}

/** 选择器的选项文案：带上类型，避免两个同名空间分不清 */
const tenantLabel = (item: MyTenant) =>
  `${item.name}（${item.type === 'COMPANY' ? '企业' : '个人'}）`

/** 当前选中的空间 */
const selectedTenant = computed(
  () => tenants.value.find((item) => item.id === form.tenantId) ?? null,
)

/* ---------- 参会人候选 ---------- */

const contacts = ref<Contact[]>([])
const contactsLoading = ref(false)

/**
 * 参会人候选跟着「保存到」的空间走。
 *
 * 企业会议只能拉本企业成员，个人会议只能拉好友（后端会拒，见文档 §2.6）。
 * 但前端不该先给出一份用不了的名单 —— 让人挑完、提交、再吃 400 是最差的体验。
 */
const loadContacts = async () => {
  if (!authStore.isAuthenticated.value) return

  contactsLoading.value = true

  try {
    contacts.value =
      selectedTenant.value?.type === 'PERSONAL'
        ? (await listFriends()).map((friend) => ({
            id: friend.id,
            name: friend.name,
            phone: friend.phone,
          }))
        : await listContacts()
    const self = authStore.user
    if (self && !contacts.value.some(contact => contact.id === self.id)) contacts.value.unshift({ id: self.id, name: self.name, phone: self.phone })
  } catch {
    contacts.value = []
  } finally {
    contactsLoading.value = false
  }
}

/**
 * 换空间就换一份候选名单。
 *
 * 已选的人一并清空：他们在新空间里多半不适用（企业同事不是好友，
 * 好友也可能不是企业成员），留着只会在提交时被后端拒掉。
 */
watch(
  () => form.tenantId,
  () => {
    form.leaderIds = []
    form.memberIds = []
    void loadContacts()
  }
)

/**
 * 会议平台接入状态。
 *
 * 没配置就不显示同步勾选框 —— 给一个勾了也没效果的选项，
 * 比不显示更让人困惑。
 */
const platform = ref<PlatformStatus | null>(null)

const loadPlatform = async () => {
  try {
    platform.value = await getPlatformStatus()
  } catch {
    platform.value = null
  }
}

const submitting = ref(false)

/** 时间与参会人都选好后才能提交 */
const canSubmit = computed(
  () => !!form.title.trim() && !!form.tenantId && (form.timing === 'now' || !!form.scheduledAt) && !submitting.value && !creationCompleted
)

const submit = async () => {
  if (!canSubmit.value) return
  if (form.agenda.length > 10000) { ElMessage.warning('请将议程精简至 10000 字以内'); return }
  if (form.timing === 'scheduled' && !form.scheduledAt) {
    ElMessage.warning('请选择开会时间')
    return
  }

  const when = form.timing === 'now' ? new Date() : new Date(form.scheduledAt)

  if (Number.isNaN(when.getTime())) {
    ElMessage.warning('开会时间格式不正确')
    return
  }

  submitting.value = true

  try {
    const meeting = await createScheduledMeeting({
      title: form.title.trim() || undefined,
      agenda: form.agenda,
      scheduledAt: when.toISOString(),
      // 空串交给后端按当前空间处理，避免这里自己猜默认值
      tenantId: form.tenantId || undefined,
      leaderIds: form.leaderIds,
      memberIds: form.memberIds,
      platform:
        form.syncToTencent && platform.value?.enabled ? 'tencent' : undefined,
      // 手填的会议号/链接：接口建会成功时后端以接口返回为准
      joinText: invitationJoinText(form.joinText)
    })

    /**
     * 同步失败不是「创建失败」：会议已经在本地建好了。
     * 用 warning 而不是 error，避免用户以为整件事没成。
     */
    if (meeting.platformSyncError) {
      ElMessage.warning(`会议已创建，但腾讯会议同步失败：${meeting.platformSyncError}`)
    } else if (meeting.externalJoinUrl) {
      ElMessage.success('会议已创建，入会链接已生成')
    } else {
      ElMessage.success('会议已创建，可在详情中开始记录或上传文件')
    }

    creationCompleted = true
    submitting.value = false
    if (selectedFiles.value.length) stageMeetingFiles(meeting.id, selectedFiles.value)
    router.push(`/history/${meeting.id}${selectedFiles.value.length ? '/upload' : ''}`)
  } catch (error: any) {
    const message = error?.response?.data?.message ?? '创建失败'
    ElMessage.error(Array.isArray(message) ? message.join('；') : message)
  } finally {
    submitting.value = false
  }
}

/**
 * 顺序有讲究：先拿到空间列表，才知道该用「企业成员」还是「好友」作候选。
 *
 * 正常情况下 loadTenants 会给 form.tenantId 赋上当前空间，watch 随即拉一次候选；
 * 只有拿不到空间（异常）时才在这里兜底拉一次。
 */
onMounted(async () => {
  await loadTenants()
  try { templates.value = await listMeetingTemplates() } catch { /* Templates are optional. */ }
  const copyId = Number(route.query.copy)
  if (Number.isInteger(copyId) && copyId > 0) {
    try { await applyPreparation(await getMeetingPreparation(copyId)); ElMessage.success('已带入议程、有效成员和未完成行动项，请设置本次时间') }
    catch (error: any) { ElMessage.warning(error?.response?.data?.message ?? '无法复制原会议，请检查权限') }
  }

  if (!form.tenantId) {
    await loadContacts()
  }
})

onMounted(loadPlatform)
</script>

<template>
  <div class="page">
    <div class="page-narrow">
      <header class="page-head">
        <div>
          <h1>新建会议</h1>

          <p class="page-desc">
            先填写会议信息，创建后即可记录、上传录音或粘贴原文。
          </p>
        </div>
      </header>

      <div class="modes sheet">
        <section class="mode mode-form">
          <el-form label-position="top" class="mode-fields">
            <el-form-item label="所属空间">
              <el-input :model-value="selectedTenant ? tenantLabel(selectedTenant) : '正在加载空间…'" readonly />
              <p class="mode-hint">会议将保存到当前空间，可在左侧切换空间后创建。</p>
            </el-form-item>

            <el-form-item label="常用模板（可选）">
              <el-select v-model="templateChoice" placeholder="周会、评审或已保存的模板" clearable>
                <el-option v-for="item in [...builtInTemplates, ...templates]" :key="item.id" :label="item.name" :value="item.id" />
              </el-select>
              <el-button :disabled="!templateChoice" @click="useTemplate">应用模板</el-button>
              <el-button v-if="templates.some(item => item.id === templateChoice)" link @click="removeTemplate">删除模板</el-button>
            </el-form-item>
            <el-form-item label="粘贴会议邀请（可选）">
              <el-input
                v-model="form.joinText"
                type="textarea"
                :rows="3"
                resize="none"
                placeholder="会议号、入会链接，或直接粘贴微信里的整段邀请"
                maxlength="1000"
              />

              <p class="mode-hint platform-hint">
                可识别会议号、链接，以及明确标注的主题和日期时间；没有链接也可创建，手动填写的内容不会被覆盖
              </p>
              <p v-if="invitationHint" class="mode-hint">{{ invitationHint }}</p>
            </el-form-item>

            <el-form-item label="会议主题" required>
              <el-input v-model="form.title" maxlength="200" placeholder="例如：产品需求评审会" />
            </el-form-item>

            <el-form-item label="会议议程">
              <el-input v-model="form.agenda" type="textarea" :rows="4" maxlength="10000" placeholder="准备讨论的议题、需要提前阅读的资料和待跟进事项" />
            </el-form-item>
            <el-form-item label="开会时间">
              <el-radio-group v-model="form.timing" class="time-options">
                <el-radio value="now">现在开始</el-radio>
                <el-radio value="scheduled">预约时间</el-radio>
              </el-radio-group>
              <el-date-picker v-if="form.timing === 'scheduled'" v-model="form.scheduledAt" type="datetime" placeholder="选择开会时间"
                format="YYYY-MM-DD HH:mm" :disabled-date="(d: Date) => d.getTime() < Date.now() - 86400000"
                style="width: 100%" />
            </el-form-item>

            <el-form-item label="负责人（不选则默认是你）">
              <el-select v-model="form.leaderIds" multiple filterable placeholder="选择负责人"
                :loading="contactsLoading" style="width: 100%">
                <el-option v-for="c in contacts" :key="c.id" :label="`${c.name}（${c.phone}）`" :value="c.id" />
              </el-select>
            </el-form-item>

            <el-form-item label="参会成员">
              <el-select v-model="form.memberIds" multiple filterable placeholder="选择参会成员"
                :loading="contactsLoading" style="width: 100%">
                <el-option v-for="c in contacts" :key="c.id" :label="`${c.name}（${c.phone}）`" :value="c.id" />
              </el-select>
            </el-form-item>

            <!-- 没接入平台时整项不显示：勾了没反应比不显示更糟 -->
            <el-form-item v-if="platform?.enabled" label="会议平台">
              <el-checkbox v-model="form.syncToTencent">
                同步创建到{{ platform.label }}
              </el-checkbox>

              <p class="mode-hint platform-hint">
                会生成入会链接；会后云端录制会自动同步回来，用于生成纪要
              </p>
            </el-form-item>

            <!--
              手动入会信息：没有 API 权限（腾讯会议需商业版）时的主路径。
              只留一个输入框 —— 微信里复制的邀请是整段文本，让人自己
              拆成「会议号」和「链接」两栏填，是把解析工作推给用户。
            -->

            <el-form-item label="录音或逐字稿（可选）">
              <el-upload drag multiple :auto-upload="false" :show-file-list="false" :on-change="addSource" :disabled="submitting" accept=".mp3,.wav,.m4a,.aac,.flac,.ogg,.amr,.mp4,.mov,.mkv,.webm,.m4v,.txt,.md,.docx,.srt,.vtt">
                拖入资料或点击选择，创建会议后自动上传
              </el-upload>
              <div v-for="(file,index) in selectedFiles" :key="index" class="selected-file">{{ file.name }} <el-button link :disabled="submitting" @click="selectedFiles.splice(index,1)">移除</el-button></div>
            </el-form-item>
            <el-form-item label="保存为我的模板（可选）">
              <el-input v-model="templateName" maxlength="80" placeholder="模板名称" />
              <el-button @click="saveTemplate">保存议程与参会人</el-button>
              <p class="mode-hint">模板不包含录音、纪要、旧会议时间或入会链接。</p>
            </el-form-item>
          </el-form>

          <el-button type="primary" size="large" class="mode-action" :loading="submitting" :disabled="!canSubmit"
            @click="submit">
            创建会议
          </el-button>

          <p class="mode-hint">
            录音、原文、纪要和行动项都保存在这场会议中
          </p>
        </section>
      </div>

    </div>
  </div>
</template>

<style scoped>
.modes { max-width: 720px; margin: 0 auto; }
.mode { padding: 26px 30px; }
.mode-action { width: 100%; margin-top: 8px; }
.mode-hint { margin: 8px 0 0; font-size: 12px; color: var(--ink-3); line-height: 1.7; }
.time-options { width: 100%; margin-bottom: 8px; }
@media (max-width: 640px) { .mode { padding: 20px; } }
</style>
