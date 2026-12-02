import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildMeetingCalendar } from '../src/utils/meetingCalendar.ts'
test('calendar preserves Beijing time in UTC and escapes/folds Chinese agenda safely', () => {
  const result = buildMeetingCalendar({ id:42, title:'周会,评审;讨论', scheduledAt:'2026-12-03T10:00:00+08:00', agenda:'议题'.repeat(100)+'\nBEGIN:VEVENT', externalJoinUrl:'https://meeting.tencent.com/dm/test' }, 'https://meetmind.asia', new Date('2026-12-02T00:00:00Z'))
  assert.ok(result.includes('DTSTART:20261203T020000Z\r\nDTEND:20261203T030000Z'))
  assert.ok(result.includes('SUMMARY:周会\\,评审\\;讨论'))
  assert.equal(result.split('\r\nBEGIN:VEVENT').length,2)
  for (const line of result.split('\r\n')) assert.ok(Buffer.byteLength(line)<=75)
  assert.ok(result.replace(/\r\n /g,'').includes('议题'.repeat(100)+'\\nBEGIN:VEVENT'))
  assert.ok(!result.includes('token='))
})
test('calendar refuses missing or invalid meeting dates', () => {
  assert.throws(() => buildMeetingCalendar({id:1},'https://meetmind.asia'),/未设置/)
  assert.throws(() => buildMeetingCalendar({id:1,scheduledAt:'bad'},'https://meetmind.asia'),/无效/)
})
