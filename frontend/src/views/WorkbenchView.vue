<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  Plus,
  Calendar,
  DocumentChecked,
  Clock,
  CircleCheck,
} from '@element-plus/icons-vue'
import { minutesStatusLabel } from '../utils/meetingStatus'
import { authStore } from '../stores/auth'
import { getWorkbench, type WorkbenchData } from '../api/minutes'
import { getInbox, type InboxData } from '../api/inbox'
import InboxTodoDrawer from '../components/InboxTodoDrawer.vue'

const router = useRouter()
const work = ref<WorkbenchData | null>(null)
const inbox = ref<InboxData | null>(null)
const loading = ref(false)
const workError = ref(false)
const inboxError = ref(false)
const taskFilter = ref<'all' | 'review' | 'todo'>('all')
const drawerVisible = ref(false)
const drawerTodoId = ref<number | null>(null)
const drawerMeetingId = ref<number | null>(null)
const dateLabel = new Intl.DateTimeFormat('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'long',
}).format(new Date())
const reviewCount = computed(() => inbox.value?.reviews?.length ?? 0)
const overdueCount = computed(
  () => inbox.value?.todos.filter((t) => t.overdue).length ?? 0,
)
const allTasks = computed(() => {
  if (!inbox.value) return []
  const reviews = (inbox.value.reviews ?? []).map((t) => ({
    key: `review-${t.todoId}`,
    id: t.todoId,
    meetingId: t.meetingId,
    title: t.todoContent,
    meetingTitle: t.meetingTitle,
    kind: 'review',
    label: '待我验收',
    note: `${t.submitterName} 已提交第 ${t.attemptNo} 次交付`,
    overdue: t.overdue,
  }))
  const rejected = (inbox.value.rejected ?? []).map((t) => ({
    key: `rejected-${t.todoId}`,
    id: t.todoId,
    meetingId: t.meetingId,
    title: t.todoContent,
    meetingTitle: t.meetingTitle,
    kind: 'todo',
    label: '需重新提交',
    note: t.rejectReason || '请查看验收反馈',
    overdue: t.overdue,
  }))
  const handledIds = new Set([...reviews, ...rejected].map((t) => t.id))
  const todos = inbox.value.todos
    .filter((t) => !handledIds.has(t.id))
    .map((t) => ({
      key: `todo-${t.id}`,
      id: t.id,
      meetingId: t.meetingId,
      title: t.content,
      meetingTitle: t.meetingTitle,
      kind: 'todo',
      label: t.overdue ? '已逾期' : t.mine ? '指派给我' : '我负责的会议',
      note: t.deadlineAt
        ? `截止 ${formatDate(t.deadlineAt)}`
        : '尚未设置具体截止日期',
      overdue: t.overdue,
    }))
  return [
    ...reviews,
    ...rejected,
    ...todos.sort((a, b) => Number(b.overdue) - Number(a.overdue)),
  ]
})
const taskCount = computed(() => allTasks.value.length)
const followupCount = computed(
  () => allTasks.value.filter((t) => t.kind === 'todo').length,
)
const tasks = computed(() =>
  allTasks.value.filter(
    (t) => taskFilter.value === 'all' || t.kind === taskFilter.value,
  ),
)
function formatDate(value: string) {
  return new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}
function time(value: string) {
  return new Date(value).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  })
}
function day(value: string) {
  const date = new Date(value)
  return date.toDateString() === new Date().toDateString()
    ? '今天'
    : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}
function openMeeting(id: number) {
  void router.push(`/history/${id}`)
}
function openTask(task: { id: number; meetingId: number }) {
  drawerTodoId.value = task.id
  drawerMeetingId.value = task.meetingId
  drawerVisible.value = true
}
async function load() {
  if (loading.value) return
  loading.value = true
  const [meetings, actions] = await Promise.allSettled([
    getWorkbench(),
    getInbox(),
  ])
  workError.value = meetings.status === 'rejected'
  inboxError.value = actions.status === 'rejected'
  if (meetings.status === 'fulfilled') work.value = meetings.value
  if (actions.status === 'fulfilled') inbox.value = actions.value
  loading.value = false
}
onMounted(load)
</script>

<template>
  <div class="page workbench">
    <div class="page-inner">
      <header class="workbench-header">
        <div>
          <p class="eyebrow">{{ dateLabel }}</p>
          <h1>工作台</h1>
          <p class="welcome">
            {{ authStore.user?.name }}，从今天需要推进的事开始。
          </p>
        </div>
        <div class="header-actions">
          <el-button
            type="primary"
            :icon="Plus"
            @click="router.push('/minutes')"
            >新建会议</el-button
          >
        </div>
      </header>

      <div v-if="workError || inboxError" class="workbench-alert" role="alert">
        {{ workError ? '会议工作区暂未加载成功。' : ''
        }}{{
          inboxError ? '行动项暂未加载成功。' : ''
        }}
        已显示的数据可能不是最新状态。<el-button
          link
          type="primary"
          :loading="loading"
          @click="load"
          >重新加载</el-button
        >
      </div>

      <div class="overview-strip" aria-label="工作概览" :aria-busy="loading">
        <button
          class="overview-item"
          @click="router.push('/history?review=pending')"
        >
          <span class="overview-icon"
            ><el-icon><DocumentChecked /></el-icon></span
          ><span
            ><span class="metric-label">待确认纪要</span
            ><strong>{{
              work && !workError ? work.pendingCount : '—'
            }}</strong></span
          ><span class="metric-hint">核对后留档</span>
        </button>
        <button
          class="overview-item"
          @click="router.push('/actions?tab=reviews')"
        >
          <span class="overview-icon"
            ><el-icon><CircleCheck /></el-icon></span
          ><span
            ><span class="metric-label">待我验收</span
            ><strong>{{
              inbox && !inboxError ? reviewCount : '—'
            }}</strong></span
          ><span class="metric-hint">给交付一个结论</span>
        </button>
        <button class="overview-item" @click="router.push('/actions')">
          <span class="overview-icon"
            ><el-icon><Clock /></el-icon></span
          ><span
            ><span class="metric-label">待跟进行动项</span
            ><strong>{{
              inbox && !inboxError ? followupCount : '—'
            }}</strong></span
          ><span class="metric-hint">{{
            overdueCount ? `${overdueCount} 项已逾期` : '逐项推进'
          }}</span>
        </button>
      </div>

      <div class="workbench-columns">
        <div class="primary-column">
          <section class="work-panel" aria-labelledby="my-actions">
            <div class="panel-heading">
              <h2 id="my-actions">
                待我处理
                <span v-if="inbox && !inboxError" class="heading-count">{{
                  taskCount
                }}</span>
              </h2>
              <router-link to="/actions" class="text-link"
                >全部行动项</router-link
              >
            </div>
            <div class="task-tabs" role="group" aria-label="筛选待处理事项">
              <button
                v-for="tab in [
                  { key: 'all', label: '全部' },
                  { key: 'review', label: '待验收' },
                  { key: 'todo', label: '待跟进' },
                ] as const"
                :key="tab.key"
                :aria-pressed="taskFilter === tab.key"
                :class="{ active: taskFilter === tab.key }"
                @click="taskFilter = tab.key"
              >
                {{ tab.label }}
              </button>
            </div>
            <el-skeleton
              v-if="loading && !inbox"
              :rows="4"
              animated
              class="panel-placeholder"
            />
            <div v-else-if="inboxError" class="empty-work">
              行动项加载失败，重试后即可继续处理。
            </div>
            <div v-else-if="!tasks.length" class="empty-work">
              <el-icon><CircleCheck /></el-icon>
              <h3>当前没有需要处理的事项</h3>
              <p>分配给你的任务和待验收交付会出现在这里。</p>
            </div>
            <div v-else class="task-list">
              <button
                v-for="task in tasks.slice(0, 6)"
                :key="task.key"
                class="task-row"
                @click="openTask(task)"
              >
                <span
                  class="task-check"
                  :class="{ review: task.kind === 'review' }"
                  ><el-icon
                    ><DocumentChecked
                      v-if="task.kind === 'review'" /><CircleCheck
                      v-else /></el-icon></span
                ><span class="task-main"
                  ><strong>{{ task.title }}</strong
                  ><span>{{ task.meetingTitle }}</span
                  ><small>{{ task.note }}</small></span
                ><span
                  class="task-label"
                  :class="{
                    late: task.overdue,
                    review: task.kind === 'review',
                  }"
                  >{{ task.label }}</span
                >
              </button>
            </div>
            <router-link
              v-if="tasks.length > 6"
              to="/actions"
              class="panel-footer"
              >还有 {{ tasks.length - 6 }} 项，查看全部</router-link
            >
          </section>

          <section class="work-panel" aria-labelledby="pending-minutes">
            <div class="panel-heading">
              <h2 id="pending-minutes">待确认纪要</h2>
              <span class="panel-caption">把 AI 草稿变成可靠的记录</span>
            </div>
            <el-skeleton
              v-if="loading && !work"
              :rows="3"
              animated
              class="panel-placeholder"
            />
            <p v-else-if="workError" class="empty-work">
              纪要列表暂不可用，请重新加载。
            </p>
            <div
              v-else-if="!work?.pendingMeetings.length"
              class="empty-work compact"
            >
              <h3>纪要已核对完毕</h3>
              <p>新生成的纪要将在这里等待你确认。</p>
            </div>
            <button
              v-for="meeting in work?.pendingMeetings ?? []"
              v-else
              :key="meeting.id"
              class="minutes-row"
              @click="openMeeting(meeting.id)"
            >
              <span class="meeting-symbol"
                ><el-icon><DocumentChecked /></el-icon></span
              ><span class="task-main"
                ><strong>{{ meeting.title }}</strong
                ><span>{{ meeting.summary }}</span
                ><small
                  >{{ formatDate(meeting.createdAt) }} ·
                  {{ meeting._count.decisions }} 条决策 ·
                  {{ meeting._count.todos }} 项行动</small
                ></span
              ><span class="review-entry">核对纪要</span>
            </button>
            <router-link
              v-if="work && work.pendingCount > 6"
              to="/history?review=pending"
              class="panel-footer"
              >查看全部 {{ work.pendingCount }} 份待确认纪要</router-link
            >
          </section>
        </div>

        <aside class="secondary-column">
          <section class="work-panel schedule-panel">
            <div class="panel-heading">
              <h2>
                <el-icon><Calendar /></el-icon> 接下来的会议
              </h2>
              <router-link to="/minutes" class="text-link">预约</router-link>
            </div>
            <p v-if="workError" class="empty-work compact">日程暂不可用</p>
            <p v-else-if="!work?.upcoming.length" class="empty-work compact">
              {{ loading ? '正在加载日程…' : '暂无已预约的会议' }}
            </p>
            <button
              v-for="meeting in work?.upcoming ?? []"
              :key="meeting.id"
              class="schedule-row"
              @click="openMeeting(meeting.id)"
            >
              <span class="schedule-time"
                ><b>{{
                  meeting.scheduledAt ? time(meeting.scheduledAt) : '—'
                }}</b
                ><small>{{
                  meeting.scheduledAt ? day(meeting.scheduledAt) : ''
                }}</small></span
              ><span class="schedule-title">{{ meeting.title }}</span>
            </button>
          </section>
          <section class="work-panel">
            <div class="panel-heading">
              <h2>最近会议</h2>
              <router-link to="/history" class="text-link"
                >全部会议</router-link
              >
            </div>
            <p v-if="workError" class="empty-work compact">最近会议暂不可用</p>
            <p v-else-if="!work?.recent.length" class="empty-work compact">
              {{
                loading ? '正在加载会议…' : '记录第一场会议，从一份原文开始。'
              }}
            </p>
            <button
              v-for="meeting in work?.recent ?? []"
              :key="meeting.id"
              class="recent-work"
              @click="openMeeting(meeting.id)"
            >
              <strong>{{ meeting.title }}</strong
              ><span
                >{{
                  minutesStatusLabel(meeting)
                }}<small>{{ formatDate(meeting.createdAt) }}</small></span
              >
            </button>
          </section>
          <div class="workbench-note">
            会议留下结论，行动推动结果。<router-link to="/drafts"
              >继续整理草稿</router-link
            >
          </div>
        </aside>
      </div>
    </div>
    <InboxTodoDrawer
      v-model="drawerVisible"
      :todo-id="drawerTodoId"
      :meeting-id="drawerMeetingId"
      @changed="load"
      @open-meeting="openMeeting"
    />
  </div>
</template>

<style scoped>
.workbench {
  padding-top: 34px;
}
.workbench-header {
  display: flex;
  justify-content: space-between;
  gap: 24px;
  align-items: center;
  margin-bottom: 28px;
}
.eyebrow {
  font-size: 13px;
  color: var(--ink-2);
  margin-bottom: 8px;
}
.workbench-header h1 {
  font-size: 28px;
  letter-spacing: -0.02em;
}
.welcome {
  color: var(--ink-2);
  font-size: 15px;
  margin-top: 10px;
}
.header-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.header-actions .el-button {
  margin: 0;
}
.overview-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  background: var(--paper);
  border: 1px solid var(--rule);
  border-radius: 10px;
  margin-bottom: 26px;
}
.overview-item {
  display: flex;
  align-items: center;
  gap: 14px;
  text-align: left;
  padding: 22px;
  color: var(--ink);
  background: none;
  border: 0;
  border-right: 1px solid var(--rule-soft);
  font: inherit;
  cursor: pointer;
}
.overview-item:last-child {
  border: 0;
}
.overview-item:hover {
  background: var(--brand-soft);
}
.overview-icon {
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  background: var(--brand-wash);
  color: var(--brand-strong);
  border-radius: 9px;
  font-size: 20px;
}
.metric-label {
  display: block;
  font-size: 14px;
  color: var(--ink-2);
}
.overview-item strong {
  display: block;
  font-size: 30px;
  line-height: 1.2;
  margin-top: 7px;
  font-variant-numeric: tabular-nums;
}
.metric-hint {
  margin-left: auto;
  align-self: flex-end;
  font-size: 12px;
  color: var(--ink-2);
}
.workbench-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 24px;
  align-items: start;
}
.primary-column,
.secondary-column {
  min-width: 0;
  display: grid;
  gap: 24px;
}
.work-panel {
  background: var(--paper);
  border: 1px solid var(--rule);
  border-radius: 10px;
  overflow: hidden;
}
.panel-heading {
  min-height: 65px;
  padding: 18px 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.panel-heading h2 {
  font-size: 17px;
  letter-spacing: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
.heading-count {
  color: var(--ink-2);
  font-size: 13px;
  background: var(--paper-2);
  padding: 2px 7px;
  border-radius: 5px;
}
.text-link {
  font-size: 13px;
  color: var(--brand-strong);
  white-space: nowrap;
}
.text-link:hover {
  text-decoration: underline;
}
.panel-caption {
  color: var(--ink-2);
  font-size: 12px;
}
.task-tabs {
  display: flex;
  padding: 0 22px 14px;
  gap: 8px;
  border-bottom: 1px solid var(--rule-soft);
}
.task-tabs button {
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  padding: 5px 12px;
  border: 0;
  border-radius: 5px;
  color: var(--ink-2);
  background: none;
}
.task-tabs button.active {
  background: var(--brand-wash);
  color: var(--brand-strong);
  font-weight: 600;
}
.task-row,
.minutes-row {
  display: flex;
  gap: 14px;
  width: 100%;
  text-align: left;
  background: none;
  border: 0;
  border-bottom: 1px solid var(--rule-soft);
  padding: 19px 22px;
  font: inherit;
  cursor: pointer;
  align-items: flex-start;
}
.task-row:last-child,
.minutes-row:last-child {
  border: 0;
}
.task-row:hover,
.minutes-row:hover,
.schedule-row:hover,
.recent-work:hover {
  background: var(--paper-2);
}
.task-check {
  font-size: 19px;
  color: var(--ink-3);
  margin-top: 3px;
}
.task-check.review {
  color: var(--brand);
}
.task-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.task-main strong {
  font-size: 15px;
  color: var(--ink);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.task-main > span {
  font-size: 13px;
  color: var(--ink-2);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.task-main small {
  font-size: 12px;
  color: var(--ink-3);
}
.task-label {
  font-size: 12px;
  border-radius: 5px;
  padding: 3px 7px;
  color: var(--ink-2);
  background: var(--paper-2);
  white-space: nowrap;
}
.task-label.review {
  color: var(--brand-strong);
  background: var(--brand-wash);
}
.task-label.late {
  color: var(--vermilion);
  background: var(--vermilion-wash);
}
.meeting-symbol {
  width: 34px;
  height: 40px;
  background: var(--paper-2);
  color: var(--ink-2);
  display: grid;
  place-items: center;
  border-radius: 6px;
  flex-shrink: 0;
}
.review-entry {
  color: var(--brand-strong);
  font-size: 13px;
  margin-top: 3px;
  white-space: nowrap;
}
.panel-footer {
  display: block;
  text-align: center;
  padding: 13px;
  color: var(--brand-strong);
  font-size: 14px;
  border-top: 1px solid var(--rule-soft);
}
.empty-work {
  padding: 36px 24px;
  text-align: center;
  color: var(--ink-2);
  font-size: 14px;
}
.empty-work > .el-icon {
  font-size: 28px;
  color: var(--moss);
  margin-bottom: 14px;
}
.empty-work h3 {
  font-size: 16px;
  margin-bottom: 8px;
}
.empty-work.compact {
  padding: 22px 18px 28px;
}
.panel-placeholder {
  padding: 24px;
}
.schedule-row {
  display: flex;
  width: 100%;
  border: 0;
  background: none;
  gap: 16px;
  padding: 16px 22px;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: var(--ink);
}
.schedule-time {
  min-width: 48px;
  display: flex;
  flex-direction: column;
}
.schedule-time b {
  font-size: 15px;
}
.schedule-time small {
  color: var(--ink-2);
  font-size: 12px;
  margin-top: 3px;
}
.schedule-title {
  border-left: 2px solid var(--brand-line);
  padding-left: 14px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.recent-work {
  display: block;
  width: 100%;
  padding: 16px 22px;
  text-align: left;
  background: none;
  border: 0;
  border-bottom: 1px solid var(--rule-soft);
  cursor: pointer;
  font: inherit;
}
.recent-work strong {
  display: block;
  font-weight: 500;
  color: var(--ink);
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.recent-work > span {
  display: flex;
  gap: 8px;
  font-size: 12px;
  color: var(--ink-2);
  margin-top: 7px;
}
.recent-work small {
  margin-left: auto;
  font-size: 12px;
}
.workbench-note {
  padding: 0 5px;
  color: var(--ink-3);
  font-size: 13px;
}
.workbench-note a {
  display: block;
  margin-top: 8px;
  color: var(--brand-strong);
}
.workbench-alert {
  padding: 12px 16px;
  background: var(--ochre-wash);
  color: var(--ochre-ink);
  margin-bottom: 18px;
  border-radius: 6px;
  font-size: 14px;
}
@media (max-width: 1250px) {
  .workbench-columns {
    grid-template-columns: minmax(0, 1fr) 270px;
    gap: 18px;
  }
  .metric-hint {
    display: none;
  }
}
@media (max-width: 900px) {
  .workbench-columns {
    grid-template-columns: 1fr;
  }
  .secondary-column {
    grid-template-columns: 1fr 1fr;
  }
  .workbench-note {
    grid-column: 1 / -1;
  }
}
@media (max-width: 640px) {
  .workbench-header {
    align-items: flex-start;
    flex-direction: column;
    gap: 18px;
  }
  .overview-item {
    padding: 16px 12px;
    gap: 0;
  }
  .overview-icon {
    display: none;
  }
  .metric-label {
    font-size: 12px;
  }
  .overview-item strong {
    font-size: 26px;
  }
  .secondary-column {
    grid-template-columns: 1fr;
  }
  .task-row,
  .minutes-row,
  .panel-heading {
    padding-left: 16px;
    padding-right: 16px;
  }
  .task-row,
  .minutes-row {
    flex-wrap: wrap;
  }
  .task-label,
  .review-entry {
    margin-left: 33px;
  }
  .panel-caption {
    display: none;
  }
}
</style>
