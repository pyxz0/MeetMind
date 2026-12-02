import api from './http'

export interface SourceEvidence {
  quote: string
  start: number
  end: number
}
export interface MinutesDecision {
  content: string
  evidence: SourceEvidence | null
}
export interface MinutesTodo {
  id: number
  content: string
  assignee: string | null
  assigneeUserId: number | null
  deadline: string | null
  deadlineAt: string | null
  evidence: SourceEvidence | null
}
export interface MinutesSnapshot {
  summary: string
  content: string
  decisions: MinutesDecision[]
  todos: MinutesTodo[]
}
export interface MinutesRevision {
  version: number
  kind: string
  actorName: string
  createdAt: string
}
export interface MinutesReview extends MinutesSnapshot {
  version: number
  status: string
  confirmedAt: string | null
  confirmedBy: string | null
  canEdit: boolean
  warnings: { unassigned: number; undated: number; unsourced: number }
  revisions: MinutesRevision[]
}
export interface MinutesEdit {
  version: number
  summary: string
  decisions: { content: string; quote?: string }[]
  todos: { id: number; quote?: string }[]
}
export interface WorkbenchMeeting {
  id: number
  title: string
  summary: string | null
  scheduledAt: string | null
  createdAt: string
  minutesVersion: number
  minutesConfirmedAt: string | null
  status: string
  completionStatus: string
  _count: { todos: number; decisions: number }
}
export interface WorkbenchData {
  pendingMeetings: WorkbenchMeeting[]
  pendingCount: number
  upcoming: WorkbenchMeeting[]
  recent: WorkbenchMeeting[]
}
export const getWorkbench = async () =>
  (await api.get<WorkbenchData>('/meetings/workbench')).data
export const getMinutesReview = async (id: number) =>
  (await api.get<MinutesReview>(`/meetings/${id}/minutes`)).data
export const saveMinutes = async (id: number, edit: MinutesEdit) =>
  (await api.patch<MinutesReview>(`/meetings/${id}/minutes`, edit)).data
export const confirmMinutes = async (
  id: number,
  version: number,
  acknowledgeUnresolved: boolean,
) =>
  (
    await api.post<MinutesReview>(`/meetings/${id}/minutes/confirm`, {
      version,
      acknowledgeUnresolved,
    })
  ).data
export const getMinutesRevision = async (id: number, version: number) =>
  (
    await api.get<MinutesRevision & { snapshot: MinutesSnapshot }>(
      `/meetings/${id}/minutes/versions/${version}`,
    )
  ).data
