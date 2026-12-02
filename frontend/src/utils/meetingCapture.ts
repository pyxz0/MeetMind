import type { MeetingResult } from '../api/meeting'

/** 只有尚未产出纪要的会议可以补充原文；已有纪要走核对流程。 */
export function canCaptureMeeting(meeting: MeetingResult | null) {
  return !!meeting && meeting.canEdit === true && meeting.status !== 'PROCESSING'
    && !meeting.minutesVersion && !meeting.minutesConfirmedAt && !meeting.summary?.trim()
    && !meeting.decisions?.length && !meeting.todos?.length
}
