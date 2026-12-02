<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { useSpaceLeaveGuard } from '../composables/spaceLeaveGuard'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  confirmMinutes,
  getMinutesReview,
  getMinutesRevision,
  saveMinutes,
  type MinutesEdit,
  type MinutesReview,
  type MinutesSnapshot,
  type SourceEvidence,
} from '../api/minutes'

const props = defineProps<{ meetingId: number }>()
const emit = defineEmits<{ changed: [] }>()
const review = ref<MinutesReview | null>(null)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const editing = ref(false)
const edit = ref<MinutesEdit>({
  version: 0,
  summary: '',
  decisions: [],
  todos: [],
})
const conflict = ref(false)
const sourceVisible = ref(false)
const sourceEvidence = ref<SourceEvidence | null>(null)
const sourceTitle = ref('会议原文')
const sourceMark = ref<HTMLElement | null>(null)
const historyVisible = ref(false)
const historyLoading = ref(false)
const historyError = ref('')
const historySnapshot = ref<MinutesSnapshot | null>(null)
const selectedVersion = ref<number | null>(null)
let loadRequest = 0
let historyRequest = 0

const messageOf = (error: any) => {
  const message = error?.response?.data?.message
  return Array.isArray(message)
    ? message.join('；')
    : message || '操作未完成，请稍后重试'
}
const hasWarnings = computed(
  () => !!review.value && Object.values(review.value.warnings).some(Boolean),
)
const warningText = computed(() => {
  const w = review.value?.warnings
  return w
    ? [
        w.unassigned && `${w.unassigned} 项未关联负责人账号`,
        w.undated && `${w.undated} 项未设置具体截止日期`,
        w.unsourced && `${w.unsourced} 条未关联原文依据`,
      ]
        .filter(Boolean)
        .join('；')
    : ''
})
const time = (value: string) =>
  new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })

async function load() {
  if (editing.value) return
  const request = ++loadRequest
  loading.value = true
  error.value = ''
  try {
    const result = await getMinutesReview(props.meetingId)
    if (request === loadRequest) review.value = result
  } catch (err) {
    if (request === loadRequest) error.value = messageOf(err)
  } finally {
    if (request === loadRequest) loading.value = false
  }
}
watch(
  () => props.meetingId,
  () => {
    historyRequest++
    review.value = null
    editing.value = false
    sourceVisible.value = false
    historyVisible.value = false
    void load()
  },
  { immediate: true },
)

function startEditing() {
  if (!review.value?.canEdit || review.value.status !== 'READY' || busy.value) return
  const r = review.value
  edit.value = {
    version: r.version,
    summary: r.summary,
    decisions: r.decisions.map((d) => ({
      content: d.content,
      quote: d.evidence?.quote ?? '',
    })),
    todos: r.todos.map((t) => ({ id: t.id, quote: t.evidence?.quote ?? '' })),
  }
  editing.value = true
  conflict.value = false
}
async function discard() {
  try {
    await ElMessageBox.confirm(
      '放弃这次尚未保存的修改？已保存的版本不会受影响。',
      '放弃修改',
      { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' },
    )
  } catch {
    return false
  }
  editing.value = false
  if (conflict.value) await load()
  return true
}
const guardUnsaved = async () =>
  !busy.value && (!editing.value || (await discard()))
onBeforeRouteLeave(guardUnsaved)
useSpaceLeaveGuard(guardUnsaved)
onBeforeRouteUpdate(
  (to, from) => to.params.id === from.params.id || guardUnsaved(),
)
function guardUnload(event: BeforeUnloadEvent) {
  if (!editing.value && !busy.value) return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', guardUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', guardUnload))

async function save() {
  if (busy.value || !review.value?.canEdit || review.value.status !== 'READY') return
  busy.value = true
  try {
    review.value = await saveMinutes(props.meetingId, edit.value)
    editing.value = false
    emit('changed')
    ElMessage.success('修订已保存，等待确认')
  } catch (err: any) {
    conflict.value = err?.response?.status === 409
    ElMessage.error(messageOf(err))
  } finally {
    busy.value = false
  }
}
async function confirm() {
  if (!review.value?.canEdit || review.value.status !== 'READY' || busy.value || loading.value || editing.value) return
  busy.value = true
  try {
    review.value = await confirmMinutes(
      props.meetingId,
      review.value.version,
      // 点击确认即保留页面已列出的未明确事项，无需再弹窗勾选。
      true,
    )
    emit('changed')
    ElMessage.success('纪要已确认，确认人和版本已记录')
  } catch (err: any) {
    ElMessage.error(messageOf(err))
    if (err?.response?.status === 409) {
      await load()
    }
  } finally {
    busy.value = false
  }
}
function showSource(evidence: SourceEvidence | null, title = '会议原文') {
  sourceEvidence.value = evidence
  sourceTitle.value = title
  sourceVisible.value = true
}
function showTodoSource(id?: number) {
  const todo = review.value?.todos.find((t) => t.id === id)
  if (todo) showSource(todo.evidence, todo.content)
}
function hasTodoEvidence(id?: number) {
  return !!review.value?.todos.find((t) => t.id === id)?.evidence
}
async function sourceOpened() {
  await nextTick()
  sourceMark.value?.scrollIntoView({ block: 'center' })
}
async function showVersion(version: number) {
  const request = ++historyRequest
  selectedVersion.value = version
  historySnapshot.value = null
  historyLoading.value = true
  historyError.value = ''
  try {
    const response = await getMinutesRevision(props.meetingId, version)
    if (request === historyRequest) historySnapshot.value = response.snapshot
  } catch (err) {
    if (request === historyRequest) historyError.value = messageOf(err)
  } finally {
    if (request === historyRequest) historyLoading.value = false
  }
}
function showHistory() {
  historyVisible.value = true
  const first = review.value?.revisions[0]
  if (first) void showVersion(first.version)
}
defineExpose({ showTodoSource, hasTodoEvidence, reload: load })
</script>

<template>
  <section class="minutes-review" v-loading="loading" aria-label="纪要核对">
    <div v-if="error" class="review-error" role="alert">
      {{ error }}
      <el-button link type="primary" @click="load">重新加载</el-button>
    </div>
    <template v-else-if="review">
      <div class="review-toolbar">
        <div>
          <span
            class="review-badge"
            :class="{ confirmed: review.confirmedAt }"
            >{{
              review.status !== 'READY'
                ? '纪要尚未就绪'
                : review.confirmedAt
                  ? '纪要已确认'
                  : '纪要待确认'
            }}</span
          >
          <span class="review-version"
            >v{{ review.version
            }}<template v-if="review.confirmedAt">
              · {{ review.confirmedBy }} 确认于
              {{ time(review.confirmedAt) }}</template
            ></span
          >
        </div>
        <div class="review-actions">
          <el-button v-if="review.revisions.length" link @click="showHistory"
            >版本记录</el-button
          >
          <el-button link @click="showSource(null)">查看原文</el-button>
          <template
            v-if="review.canEdit && review.status === 'READY' && !editing"
          >
            <el-button :disabled="busy" @click="startEditing">修订纪要</el-button>
            <el-button
              v-if="!review.confirmedAt"
              type="primary"
              :loading="busy"
              :disabled="busy || loading"
              @click="confirm"
              >确认纪要</el-button
            >
          </template>
        </div>
      </div>
      <p v-if="!review.confirmedAt" class="review-hint">
        {{
          review.canEdit
            ? '核对摘要、决策与原文依据后，点击确认将记录确认人、时间和版本。行动项执行状态保持独立。'
            : '这份纪要尚待负责人核对，阅读时请结合原文。'
        }}
      </p>
      <p v-if="hasWarnings" class="review-warnings">
        需要核对：{{ warningText }}。{{ review.canEdit ? '负责人和日期可在下方行动项中编辑。' : '如需调整，请联系会议负责人。' }}
        <template v-if="review.canEdit && !review.confirmedAt && !editing">
          点击“确认纪要”将保留这些未明确事项。
        </template>
      </p>

      <template v-if="editing">
        <p class="review-hint">
          保存修订后需要重新确认，旧版内容仍可在版本记录中查看。
        </p>
        <div v-if="conflict" class="review-error" role="alert">
          其他人已更新纪要。你的输入仍在此处；请复制需要保留的内容，再放弃修改并加载最新版本。
        </div>
        <el-form
          label-position="top"
          class="review-form"
          @submit.prevent="save"
        >
          <el-form-item label="会议摘要"
            ><el-input
              v-model="edit.summary"
              type="textarea"
              :rows="5"
              maxlength="20000"
          /></el-form-item>
          <div class="section-heading">
            <h2>核心决策</h2>
            <el-button @click="edit.decisions.push({ content: '', quote: '' })"
              >添加决策</el-button
            >
          </div>
          <div
            v-for="(decision, index) in edit.decisions"
            :key="index"
            class="decision-editor"
          >
            <el-form-item :label="`决策 ${index + 1}`"
              ><el-input
                v-model="decision.content"
                type="textarea"
                :rows="2"
                maxlength="4000"
            /></el-form-item>
            <el-form-item label="原文依据（逐字复制连续片段，可留空）"
              ><el-input
                v-model="decision.quote"
                type="textarea"
                :rows="2"
                maxlength="3000"
                placeholder="从会议原文中复制支持这条决策的片段"
            /></el-form-item>
            <el-button
              link
              type="danger"
              @click="edit.decisions.splice(index, 1)"
              >移除这条决策</el-button
            >
          </div>
          <details v-if="edit.todos.length" class="todo-evidence-editor">
            <summary>核对行动项依据 · {{ edit.todos.length }} 项</summary>
            <el-form-item
              v-for="todo in edit.todos"
              :key="todo.id"
              :label="review.todos.find((t) => t.id === todo.id)?.content"
            >
              <el-input
                v-model="todo.quote"
                type="textarea"
                :rows="2"
                maxlength="3000"
                placeholder="原文中的连续片段，可留空"
              />
            </el-form-item>
          </details>
          <div class="edit-actions">
            <el-button :disabled="busy" @click="discard">放弃修改</el-button
            ><el-button
              type="primary"
              native-type="submit"
              :disabled="conflict || !review.canEdit || review.status !== 'READY'"
              :loading="busy"
              >保存修订</el-button
            >
          </div>
        </el-form>
      </template>
      <template v-else>
        <h2 class="review-section-title">会议摘要</h2>
        <p class="review-summary">
          {{ review.summary || '纪要生成完成后，摘要将显示在这里。' }}
        </p>
        <div class="section-heading">
          <h2>核心决策</h2>
          <span>{{ review.decisions.length }} 条</span>
        </div>
        <ol class="review-decisions">
          <li v-for="(decision, index) in review.decisions" :key="index">
            <span class="decision-text">{{ decision.content }}</span>
            <button
              v-if="decision.evidence"
              type="button"
              class="source-link"
              @click="showSource(decision.evidence, decision.content)"
            >
              查看依据
            </button>
            <span v-else class="no-source">未关联依据</span>
          </li>
        </ol>
        <p v-if="!review.decisions.length" class="review-hint">
          尚未记录明确决策。
        </p>
      </template>
    </template>
  </section>

  <el-dialog
    v-model="sourceVisible"
    :title="`原文依据 · ${sourceTitle}`"
    width="min(780px, 94vw)"
    @opened="sourceOpened"
  >
    <p class="review-hint">
      {{
        sourceEvidence
          ? '高亮内容为原文中的逐字引用。引用存在并不代表结论正确，仍需结合上下文核对。'
          : '尚未选择引用。可从下面复制连续原文片段，在修订纪要时关联。'
      }}
    </p>
    <div class="source-content" tabindex="0">
      <template v-if="sourceEvidence"
        >{{ review?.content.slice(0, sourceEvidence.start)
        }}<mark ref="sourceMark">{{ sourceEvidence.quote }}</mark
        >{{ review?.content.slice(sourceEvidence.end) }}</template
      ><template v-else>{{ review?.content || '没有保存会议原文。' }}</template>
    </div>
  </el-dialog>

  <el-dialog
    v-model="historyVisible"
    title="纪要版本记录"
    width="min(900px, 94vw)"
  >
    <div class="versions-layout">
      <nav class="versions-list" aria-label="纪要版本">
        <button
          v-for="revision in review?.revisions"
          :key="revision.version"
          :class="{ selected: selectedVersion === revision.version }"
          @click="showVersion(revision.version)"
        >
          <b
            >v{{ revision.version }} ·
            {{
              revision.kind === 'CONFIRMED'
                ? '已确认'
                : revision.kind === 'ORIGINAL'
                  ? '原始纪要'
                  : '修订'
            }}</b
          >
          <span>{{ revision.actorName }} · {{ time(revision.createdAt) }}</span>
        </button>
      </nav>
      <div v-loading="historyLoading" class="version-preview">
        <p v-if="historyError" role="alert">{{ historyError }}</p>
        <template v-if="historySnapshot"
          ><h3>摘要</h3>
          <p>{{ historySnapshot.summary }}</p>
          <h3>核心决策</h3>
          <ol>
            <li v-for="(decision, i) in historySnapshot.decisions" :key="i">
              {{ decision.content }}
              <blockquote v-if="decision.evidence">
                {{ decision.evidence.quote }}
              </blockquote>
            </li>
          </ol>
          <h3>行动项快照</h3>
          <ul>
            <li v-for="todo in historySnapshot.todos" :key="todo.id">
              {{ todo.content }} · {{ todo.assignee || '未指定' }} ·
              {{ todo.deadline || '无截止日期' }}
            </li>
          </ul>
        </template>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped>
.minutes-review {
  min-height: 140px;
}
.review-toolbar,
.review-actions,
.section-heading,
.edit-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.review-toolbar {
  justify-content: space-between;
  padding: 16px 0;
  border-bottom: 1px solid var(--rule-soft);
}
.review-badge {
  display: inline-block;
  padding: 4px 9px;
  background: var(--ochre-wash);
  color: var(--ochre-ink);
  border-radius: 5px;
  font-size: 14px;
  font-weight: 600;
}
.review-badge.confirmed {
  background: var(--status-done-bg);
  color: var(--status-done);
}
.review-version {
  margin-left: 10px;
  font-size: 13px;
  color: var(--ink-2);
}
.review-hint {
  color: var(--ink-2);
  font-size: 14px;
  margin: 14px 0;
  line-height: 1.7;
}
.review-warnings {
  padding: 12px 14px;
  margin: 14px 0;
  background: var(--ochre-wash);
  color: var(--ochre-ink);
  border-radius: 6px;
  font-size: 14px;
  line-height: 1.7;
}
.review-error {
  padding: 14px;
  background: var(--vermilion-wash);
  color: var(--vermilion);
  border-radius: 6px;
}
.review-section-title,
.section-heading h2 {
  font-size: 17px;
  margin: 22px 0 12px;
}
.review-summary {
  font-size: 16px;
  line-height: 1.9;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.section-heading {
  justify-content: space-between;
  margin-top: 18px;
}
.section-heading span,
.no-source {
  color: var(--ink-3);
  font-size: 13px;
}
.review-decisions {
  margin: 0;
  padding: 0;
  list-style: none;
}
.review-decisions li {
  display: flex;
  align-items: baseline;
  gap: 16px;
  padding: 15px 0;
  border-bottom: 1px solid var(--rule-soft);
}
.decision-text {
  flex: 1;
  min-width: 0;
  font-size: 16px;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.source-link {
  border: 0;
  background: none;
  color: var(--brand-strong);
  padding: 4px;
  white-space: nowrap;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.decision-editor {
  padding: 16px;
  margin-bottom: 14px;
  background: var(--paper-2);
  border-radius: 8px;
}
.todo-evidence-editor {
  margin: 20px 0;
}
.todo-evidence-editor summary {
  cursor: pointer;
  margin-bottom: 18px;
}
.edit-actions {
  justify-content: flex-end;
  position: sticky;
  bottom: 0;
  background: var(--paper);
  padding: 16px 0;
  border-top: 1px solid var(--rule);
}
.source-content {
  max-height: 58vh;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.9;
  padding: 20px;
  background: var(--paper-2);
  font-size: 16px;
  border-radius: 8px;
}
.source-content mark {
  background: #fde68a;
  color: #3f3109;
  padding: 2px 0;
}
.versions-layout {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  gap: 24px;
}
.versions-list {
  max-height: 55vh;
  overflow-y: auto;
}
.versions-list button {
  width: 100%;
  padding: 12px;
  text-align: left;
  background: none;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--ink);
  cursor: pointer;
}
.versions-list button.selected {
  background: var(--brand-wash);
  border-color: var(--brand-line);
}
.versions-list b,
.versions-list span {
  display: block;
}
.versions-list span {
  margin-top: 5px;
  font-size: 12px;
  color: var(--ink-2);
}
.version-preview {
  min-height: 180px;
  max-height: 55vh;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.version-preview h3 {
  margin: 12px 0;
  font-size: 16px;
}
.version-preview li {
  margin-bottom: 12px;
}
.version-preview blockquote {
  margin: 6px 0;
  padding-left: 12px;
  border-left: 2px solid var(--rule);
  color: var(--ink-2);
}
@media (max-width: 640px) {
  .versions-layout {
    grid-template-columns: 1fr;
  }
  .versions-list {
    max-height: 150px;
  }
  .review-version {
    display: block;
    margin: 8px 0 0;
  }
  .review-decisions li {
    flex-wrap: wrap;
    gap: 4px;
  }
  .decision-text {
    flex-basis: 100%;
  }
}
</style>
