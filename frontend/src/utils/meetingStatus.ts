/** Minutes approval and action completion are independent states. */
export function minutesStatusLabel(meeting: { status?: string; minutesConfirmedAt?: string | null; summary?: string | null; isDraft?: boolean }) {
  if (meeting.status === 'PROCESSING') return '纪要生成中'
  if (meeting.status === 'FAILED') return '纪要生成失败'
  if (meeting.status === 'DRAFT' || meeting.isDraft) return '原文草稿'
  if (meeting.minutesConfirmedAt) return '纪要已确认'
  return meeting.summary?.trim() ? '纪要待确认' : '尚未生成纪要'
}
