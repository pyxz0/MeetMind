<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import PieStatistics from '../components/PieStatistics.vue'
import {
    getMeetingStats,
    getMeetings,
    getTodoWorkload,
    type MeetingStats,
    type MeetingRecord,
    type TodoWorkloadMember
} from '../api/meeting'

const stats = ref<MeetingStats | null>(null)
const recentMeetings = ref<MeetingRecord[]>([])
/** 按人汇总的待办负载 */
const workload = ref<TodoWorkloadMember[]>([])
const loading = ref(false)

const router = useRouter()

/**
 * 「待办完成情况」卡片的展示维度。
 *
 * 两个维度都使用互斥分类的饼图，逾期等交叉指标单独展示。
 */
const completionMode = ref<'todos' | 'meeting'>('todos')

/** 历史口径的正式会议总数：与「会议总数」一致，排除未开始的预约会议 */
const meetingCompletionTotal = computed(() => {
    return stats.value?.totalMeetings ?? 0
})

/** 全部正式会议数：历史会议 + 尚未开始的预约会议（用于「会议状态」分布展示） */
const allFormalMeetingTotal = computed(() => {
    const s = stats.value

    if (!s) {
        return 0
    }

    return s.totalMeetings + s.notStartedMeetings
})

/**
 * 历史会议的完成状态分布。
 *
 * 颜色与历史会议页的状态色保持一致，便于跨页面对照。
 */
const meetingCompletionSegments = computed(() => {
    const s = stats.value

    if (!s) {
        return []
    }

    const segments = [
        {
            key: 'IN_PROGRESS',
            label: '进行中',
            count: s.inProgressMeetings,
            color: 'var(--status-live-dot)'
        },
        {
            key: 'COMPLETED',
            label: '已完成',
            count: s.completedMeetings,
            color: 'var(--status-done-dot)'
        },
        {
            key: 'CANCELLED',
            label: '已取消',
            count: s.cancelledMeetings,
            color: 'var(--status-cancel-dot)'
        }
    ]
    const otherCount = Math.max(
        s.totalMeetings -
            segments.reduce((sum, segment) => sum + segment.count, 0),
        0
    )
    if (otherCount > 0)
        segments.push({
            key: 'OTHER',
            label: '其他状态',
            count: otherCount,
            color: 'var(--status-wait-dot)'
        })
    return segments
})

const meetingStatusSegments = computed(() => [
    {
        key: 'NOT_STARTED',
        label: '未开始（预约）',
        count: stats.value?.notStartedMeetings ?? 0,
        color: 'var(--status-wait-dot)'
    },
    ...meetingCompletionSegments.value
])

const todoCompletionSegments = computed(() => {
    const s = stats.value
    if (!s) return []
    return [
        {
            key: 'COMPLETED',
            label: '已完成',
            count: s.completedTodos,
            color: 'var(--status-done-dot)'
        },
        {
            key: 'SUBMITTED',
            label: '待验收',
            count: s.pendingReviewTodos,
            color: 'var(--status-review-dot)'
        },
        {
            key: 'OTHER',
            label: '其他待办',
            count: Math.max(
                s.totalTodos - s.completedTodos - s.pendingReviewTodos,
                0
            ),
            color: 'var(--status-live-dot)'
        }
    ]
})

/** 负载按未完成与待验收汇总；人数较多时保留前五位，其余汇总。 */
const workloadSegments = computed(() => {
    const colors = [
        'var(--brand)',
        'var(--status-review-dot)',
        'var(--status-done-dot)',
        'var(--status-live-dot)',
        'var(--brand-violet)'
    ]
    const rows = [...workload.value].sort(
        (a, b) =>
            b.openCount + b.submittedCount - (a.openCount + a.submittedCount)
    )
    const segments = rows.slice(0, 5).map((row, index) => ({
        key: String(row.userId),
        label: row.name,
        count: row.openCount + row.submittedCount,
        color: colors[index]!
    }))
    if (rows.length > 5)
        segments.push({
            key: 'others',
            label: `其他 ${rows.length - 5} 人`,
            count: rows
                .slice(5)
                .reduce(
                    (sum, row) => sum + row.openCount + row.submittedCount,
                    0
                ),
            color: 'var(--status-wait-dot)'
        })
    return segments
})

/** 会议完成率（不把已取消计入分母，否则取消会议会拉低完成率，口径失真） */
const meetingCompletionRate = computed(() => {
    const s = stats.value

    if (!s) {
        return 0
    }

    const effective = meetingCompletionTotal.value - s.cancelledMeetings

    return effective > 0
        ? Math.round((s.completedMeetings / effective) * 100)
        : 0
})

/** 待办完成率 */
const todoCompletionRate = computed(() => {
    if (!stats.value || stats.value.totalTodos === 0) {
        return 0
    }

    return Math.round(
        (stats.value.completedTodos / stats.value.totalTodos) * 100
    )
})

/** 加载统计数据 */
const loadStats = async () => {
    loading.value = true

    try {
        const [statsData, meetingsData, workloadData] = await Promise.all([
            getMeetingStats(),
            getMeetings(),
            // 负载只影响一块卡片，失败不该让整页报错
            getTodoWorkload().catch(() => ({
                members: [],
                scope: 'visible' as const
            }))
        ])

        stats.value = statsData

        recentMeetings.value = meetingsData.slice(0, 5)

        /**
         * 只留有活在手的人。
         * 全都交付完的同事挂在榜上没有信息量，只会把真正堵住的人挤下去。
         */
        workload.value = workloadData.members.filter(
            (row) => row.openCount + row.submittedCount > 0
        )
    } catch (error) {
        console.error('Dashboard 数据加载失败：', error)

        ElMessage.error('数据加载失败，请检查后端服务')
    } finally {
        loading.value = false
    }
}

/** 格式化会议创建时间 */
const formatMeetingDate = (date?: string) => {
    if (!date) {
        return '暂无时间'
    }

    const parsed = new Date(date)

    if (Number.isNaN(parsed.getTime())) {
        return '时间异常'
    }

    return parsed.toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    })
}

/** 获取会议状态文字 */
/** 获取会议完成状态文字 */
const getCompletionStatusText = (
    status?: MeetingRecord['completionStatus']
) => {
    switch (status) {
        case 'NOT_STARTED':
            return '未开始'
        case 'IN_PROGRESS':
            return '进行中'
        case 'COMPLETED':
            return '已完成'
        case 'CANCELLED':
            return '已取消'
        default:
            return '未开始'
    }
}

/** 状态 → 视觉修饰词，颜色统一在 style.css 的 .m-status--* 里 */
const statusKey = (status?: MeetingRecord['completionStatus']) => {
    switch (status) {
        case 'IN_PROGRESS':
            return 'live'
        case 'COMPLETED':
            return 'done'
        case 'CANCELLED':
            return 'cancel'
        default:
            return 'wait'
    }
}

/** 点击最近会议进入详情 */
const openMeeting = (id: number) => {
    router.push(`/history/${id}`)
}

onMounted(loadStats)
</script>

<template>
    <div class="page" v-loading="loading">
        <div class="page-inner">
            <header class="page-head">
                <div>
                    <h1>数据看板</h1>

                    <p class="page-desc">
                        当前空间内你可见的会议与待办，按数量和占比展示。
                    </p>
                </div>

                <div class="page-head-actions">
                    <el-button :loading="loading" @click="loadStats">
                        刷新数据
                    </el-button>
                </div>
            </header>

            <template v-if="stats">
                <!-- 汇总条：五个数字用竖线分开，不做五张卡片 -->
                <div class="totals sheet">
                    <div class="total">
                        <span class="total-k">会议总数</span>
                        <span class="total-v">{{ stats.totalMeetings }}</span>
                        <span class="total-x">历史会议</span>
                    </div>

                    <div class="total">
                        <span class="total-k">草稿箱</span>
                        <span class="total-v">{{ stats.draftMeetings }}</span>
                        <span class="total-x">待生成纪要</span>
                    </div>

                    <div class="total">
                        <span class="total-k">已完成会议</span>
                        <span class="total-v">{{
                            stats.completedMeetings
                        }}</span>
                        <span class="total-x">标记为已完成</span>
                    </div>

                    <div class="total">
                        <span class="total-k">待办事项</span>
                        <span class="total-v">{{ stats.totalTodos }}</span>
                        <span class="total-x">会议产生的任务</span>
                    </div>

                    <div class="total">
                        <span class="total-k">核心决策</span>
                        <span class="total-v">{{ stats.totalDecisions }}</span>
                        <span class="total-x">AI 提取</span>
                    </div>
                </div>

                <div class="two-col">
                    <!-- 会议状态 -->
                    <section class="sheet block">
                        <div class="block-head">
                            <span class="sec-t">会议状态</span>

                            <span class="sec-x"
                                >共 {{ allFormalMeetingTotal }} 场</span
                            >
                        </div>

                        <PieStatistics
                            title="会议状态"
                            :segments="meetingStatusSegments"
                            unit="场"
                        />
                        <p class="chart-note">
                            包含未开始的预约会议，不含草稿和生成失败的会议。
                        </p>
                    </section>

                    <!-- 完成情况 -->
                    <section class="sheet block">
                        <div class="block-head">
                            <span class="sec-t">完成情况</span>

                            <!-- 切换统计维度：待办完成情况 / 会议完成情况 -->
                            <el-segmented
                                v-model="completionMode"
                                size="small"
                                class="block-seg"
                                :options="[
                                    { label: '待办', value: 'todos' },
                                    { label: '会议', value: 'meeting' }
                                ]"
                            />
                        </div>

                        <!-- 待办完成情况 -->
                        <template v-if="completionMode === 'todos'">
                            <PieStatistics
                                title="待办完成情况"
                                :segments="todoCompletionSegments"
                            />
                            <div class="chart-metrics">
                                <span
                                    >完成率
                                    <strong class="num"
                                        >{{ todoCompletionRate }}%</strong
                                    ></span
                                >
                                <span
                                    v-if="stats.overdueTodos > 0"
                                    class="overdue-metric"
                                    >逾期
                                    <strong class="num">{{
                                        stats.overdueTodos
                                    }}</strong>
                                    项</span
                                >
                            </div>
                            <p class="chart-note">
                                其他待办含待处理、进行中及已取消；逾期单独计数。
                            </p>
                            <p
                                v-if="
                                    stats.avgReviewHours !== null ||
                                    stats.reworkCount > 0
                                "
                                class="todo-extra"
                            >
                                <template v-if="stats.avgReviewHours !== null">
                                    平均验收
                                    <span class="num">{{
                                        stats.avgReviewHours
                                    }}</span>
                                    小时
                                </template>

                                <template
                                    v-if="
                                        stats.avgReviewHours !== null &&
                                        stats.reworkCount > 0
                                    "
                                >
                                    ·
                                </template>

                                <template v-if="stats.reworkCount > 0">
                                    返工
                                    <span class="num">{{
                                        stats.reworkCount
                                    }}</span>
                                    次
                                </template>
                            </p>
                        </template>

                        <!-- 会议完成情况 -->
                        <template v-else>
                            <PieStatistics
                                title="会议完成情况"
                                :segments="meetingCompletionSegments"
                                unit="场"
                            />
                            <div class="chart-metrics">
                                <span
                                    >完成率
                                    <strong class="num"
                                        >{{ meetingCompletionRate }}%</strong
                                    ></span
                                >
                            </div>
                            <p class="chart-note">
                                按历史会议统计；完成率不计已取消会议，饼图占比包含已取消会议。
                            </p>
                        </template>
                    </section>
                </div>

                <!-- 待办负载：活压在谁身上 -->
                <section v-if="workload.length" class="sheet block workload">
                    <div class="block-head">
                        <span class="sec-t">待办负载</span>

                        <span class="sec-x">按负责人 · 仅统计你可见的会议</span>
                    </div>

                    <PieStatistics
                        class="workload-chart"
                        title="待办负载分布"
                        :segments="workloadSegments"
                    />
                    <p class="chart-note">
                        按已分配负责人的未完成与待验收事项统计，完整明细如下。
                    </p>
                    <ul class="load-list">
                        <li
                            v-for="person in workload"
                            :key="person.userId"
                            class="load-row"
                        >
                            <span class="load-name">{{ person.name }}</span>

                            <span class="load-chips">
                                <span class="load-chip"
                                    >进行中 {{ person.openCount }}</span
                                >

                                <span
                                    v-if="person.submittedCount"
                                    class="load-chip"
                                >
                                    待验收 {{ person.submittedCount }}
                                </span>

                                <span
                                    v-if="person.overdueCount"
                                    class="load-chip load-chip--danger"
                                >
                                    逾期 {{ person.overdueCount }}
                                </span>
                            </span>

                            <span class="load-metrics">
                                <span v-if="person.reworkCount" class="num">
                                    返工 {{ person.reworkCount }}
                                </span>

                                <span
                                    v-if="person.avgReviewHours !== null"
                                    class="num"
                                >
                                    验收 {{ person.avgReviewHours }}h
                                </span>
                            </span>
                        </li>
                    </ul>
                </section>

                <!-- 最近会议 -->
                <section class="sheet block recent">
                    <div class="block-head">
                        <span class="sec-t">最近会议</span>

                        <el-button
                            link
                            class="block-more"
                            @click="router.push('/history')"
                        >
                            查看全部
                        </el-button>
                    </div>

                    <el-empty
                        v-if="!recentMeetings.length"
                        description="暂无会议记录"
                    />

                    <div v-else class="recent-list">
                        <div
                            v-for="meeting in recentMeetings"
                            :key="meeting.id"
                            class="recent-row"
                            @click="openMeeting(meeting.id)"
                        >
                            <span class="num recent-date">{{
                                formatMeetingDate(meeting.createdAt)
                            }}</span>

                            <span class="recent-title">
                                {{ meeting.title || `会议 #${meeting.id}` }}
                            </span>

                            <span
                                class="m-status"
                                :class="`m-status--${statusKey(meeting.completionStatus)}`"
                            >
                                <i class="m-status-dot" />

                                {{
                                    getCompletionStatusText(
                                        meeting.completionStatus
                                    )
                                }}
                            </span>
                        </div>
                    </div>
                </section>

                <!-- 草稿提醒：有草稿才出现 -->
                <div v-if="stats.draftMeetings > 0" class="draft-strip">
                    <span>
                        草稿箱里有
                        <strong>{{ stats.draftMeetings }}</strong>
                        条原文还没生成纪要
                    </span>

                    <el-button link @click="router.push('/drafts')">
                        去处理
                    </el-button>
                </div>
            </template>

            <!-- 无数据 -->
            <el-empty v-else-if="!loading" description="暂无统计数据" />
        </div>
    </div>
</template>

<style scoped>
/* ---------- 汇总条 ---------- */
.totals {
    display: flex;
}

.total {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 18px 20px 17px;
    border-left: 1px solid var(--rule);
}

.total:first-child {
    border-left: none;
}

.total-k {
    font-size: 11.5px;
    letter-spacing: 0.04em;
    color: var(--ink-3);
}

/* 数字是宋体：和纪要标题同一副字，落在这套语言里 */
.total-v {
    font-family: var(--song);
    font-size: 30px;
    line-height: 1;
    letter-spacing: 0.02em;
    color: var(--ink);
}

.total-x {
    font-size: 11px;
    color: var(--ink-3);
}

/* ---------- 两栏 ---------- */
.two-col {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 18px;
    margin-top: 18px;
    align-items: stretch;
}

.block {
    padding: 18px 22px 20px;
    display: flex;
    flex-direction: column;
}

.block-head {
    display: flex;
    align-items: center;
    gap: 12px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--rule);
}

.block-head .sec-x {
    margin-left: auto;
}

.block-seg {
    margin-left: auto;
}

.block-more {
    margin-left: auto;
}

/* 饼图旁保留明细；完成率和逾期使用独立口径。 */
.chart-note,
.todo-extra {
    margin: 12px 0 0;
    font-size: 12px;
    line-height: 1.7;
    color: var(--ink-3);
}

.chart-metrics {
    display: flex;
    flex-wrap: wrap;
    gap: 12px 24px;
    padding-top: 14px;
    border-top: 1px solid var(--rule-soft);
    font-size: 13px;
    color: var(--ink-2);
}

.chart-metrics strong {
    color: var(--ink);
    font-size: 17px;
}
.chart-metrics .overdue-metric,
.chart-metrics .overdue-metric strong {
    color: var(--vermilion);
}
.workload {
    margin-top: 18px;
}
.workload-chart {
    width: 100%;
    max-width: 740px;
    align-self: center;
}

/* ---------- 最近会议 ---------- */
.recent {
    margin-top: 18px;
}

/* ---------- 待办负载 ---------- */

.load-list {
    margin: 2px 0 0;
    padding: 0;
    list-style: none;
}

.load-row {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 10px 2px;
    border-bottom: 1px solid var(--rule-soft);
}

.load-row:last-child {
    border-bottom: none;
}

.load-name {
    flex-shrink: 0;
    width: 84px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;

    font-size: 13px;
    color: var(--ink);
}

.load-chips {
    flex: 1;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
}

.load-chip {
    padding: 0 6px;
    border: 1px solid var(--rule-soft);
    border-radius: 3px;

    font-size: 11px;
    line-height: 17px;
    color: var(--ink-3);
}

.load-chip--danger {
    border-color: var(--vermilion-wash);
    background: var(--vermilion-wash);
    color: var(--vermilion);
}

.load-metrics {
    flex-shrink: 0;
    display: flex;
    gap: 12px;

    font-size: 11px;
    color: var(--ink-3);
}

.recent-list {
    margin-top: 2px;
}

.recent-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 12px 2px;
    border-bottom: 1px solid var(--rule-soft);
    cursor: pointer;
    transition: background-color 0.16s;
}

.recent-row:last-child {
    border-bottom: none;
}

.recent-row:hover {
    background: var(--paper-2);
}

.recent-date {
    flex-shrink: 0;
    width: 96px;
    font-size: 11px;
    color: var(--ink-3);
}

.recent-title {
    flex: 1;
    min-width: 0;

    font-family: var(--song);
    font-size: 14.5px;
    letter-spacing: 0.04em;
    color: var(--ink);

    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

/* ---------- 草稿提醒 ---------- */
.draft-strip {
    display: flex;
    align-items: center;
    gap: 14px;

    margin-top: 18px;
    padding: 13px 20px;

    background: var(--ochre-wash);
    border: 1px solid var(--ochre-line);

    font-size: 12.5px;
    color: var(--ochre-deep);
}

.draft-strip .el-button {
    margin-left: auto;
}

@media (max-width: 980px) {
    .two-col {
        grid-template-columns: minmax(0, 1fr);
    }

    .totals {
        flex-wrap: wrap;
    }

    .total {
        flex: 1 1 33%;
        border-left: none;
        border-bottom: 1px solid var(--rule-soft);
    }
}

@media (max-width: 640px) {
    .page {
        padding: 22px 14px 48px;
    }

    .total {
        flex: 1 1 50%;
    }

    .total-v {
        font-size: 26px;
    }

    .recent-date {
        width: 78px;
    }

    .block {
        padding: 16px;
    }
    .load-row {
        flex-wrap: wrap;
        gap: 8px;
    }
    .load-name {
        width: 72px;
    }
    .load-metrics {
        padding-left: 80px;
    }
}
</style>
