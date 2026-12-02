import api from './http'
export interface Preparation {
  title: string
  agenda: string
  leaderIds: number[]
  memberIds: number[]
}
export interface MeetingTemplate extends Preparation { id: string; name: string }
export const listMeetingTemplates = async (): Promise<MeetingTemplate[]> => (await api.get('/meeting-templates')).data
export const saveMeetingTemplate = async (value: Preparation & { name: string }): Promise<MeetingTemplate> => (await api.post('/meeting-templates', value)).data
export const deleteMeetingTemplate = async (id: string) => api.delete(`/meeting-templates/${id}`)
export const getMeetingPreparation = async (id: number): Promise<Preparation> => (await api.get(`/meetings/${id}/preparation`)).data
export const saveMeetingAgenda = async (id: number, agenda: string) => api.patch(`/meetings/${id}/agenda`, { agenda })

export const builtInTemplates: MeetingTemplate[] = [
  { id: 'weekly', name: '周会', title: '团队周会', agenda: '1. 上周进展与结果\n2. 当前阻碍与待协作事项\n3. 本周目标、负责人和时间', leaderIds: [], memberIds: [] },
  { id: 'review', name: '需求评审', title: '需求评审会', agenda: '1. 背景与目标\n2. 需求范围与验收标准\n3. 风险、依赖和排期\n4. 结论与行动项', leaderIds: [], memberIds: [] },
  { id: 'customer', name: '客户沟通', title: '客户沟通会', agenda: '1. 客户现状与目标\n2. 需求和问题确认\n3. 方案与交付边界\n4. 后续负责人和反馈时间', leaderIds: [], memberIds: [] },
]
