const escapeText = (text: string) => text.replace(/\\/g, '\\\\').replace(/\r?\n|\r/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
const stamp = (date: Date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
// RFC 5545 folding counts UTF-8 octets, not JavaScript characters.
const fold = (line: string) => {
  let part = '', size = 0
  const rows: string[] = []
  for (const character of line) {
    const bytes = new TextEncoder().encode(character).length
    if (size + bytes > 75) { rows.push(part); part = ' '; size = 1 }
    part += character; size += bytes
  }
  rows.push(part)
  return rows.join('\r\n')
}
export function buildMeetingCalendar(meeting: { id: number; title?: string; agenda?: string; scheduledAt?: string | null; externalJoinUrl?: string | null }, origin: string, now = new Date()): string {
  if (!meeting.scheduledAt) throw new Error('会议尚未设置时间')
  const start = new Date(meeting.scheduledAt)
  if (Number.isNaN(start.getTime())) throw new Error('会议时间无效')
  const url = new URL(`/history/${meeting.id}`, origin)
  const description = [meeting.agenda, meeting.externalJoinUrl ? `入会链接：${meeting.externalJoinUrl}` : '', `会议资料：${url.href}`].filter(Boolean).join('\n\n')
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MeetMind//Meetings//ZH', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
    `UID:meetmind-${meeting.id}@${url.hostname}`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(new Date(start.getTime() + 60 * 60_000))}`, `SUMMARY:${escapeText(meeting.title || '会议')}`,
    `DESCRIPTION:${escapeText(description)}`, `URL:${url.href}`, 'END:VEVENT', 'END:VCALENDAR', ''].map(fold).join('\r\n')
}
export function downloadMeetingCalendar(meeting: Parameters<typeof buildMeetingCalendar>[0]) {
  const content = buildMeetingCalendar(meeting, window.location.origin)
  const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }))
  const link = document.createElement('a'); link.href = url; link.download = `会议-${meeting.id}.ics`; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
