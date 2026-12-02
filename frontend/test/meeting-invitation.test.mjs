import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMeetingInvitation, invitationJoinText } from '../src/utils/meetingInvitation.ts'

test('extracts explicit title and Beijing time from an invitation', () => {
  assert.deepEqual(parseMeetingInvitation('张三邀请你参加会议\n会议主题：产品评审\n会议时间：2026/12/03 14:30-15:30 (GMT+08:00) 中国标准时间\n#腾讯会议：123-456-789'), {
    title: '产品评审', scheduledAt: '2026-12-03T14:30:00+08:00',
  })
})
test('does not infer dates from meeting codes, relative dates or invalid calendar dates', () => {
  for (const input of ['#腾讯会议：123-456-789', '时间：明天下午三点', '时间：2026/02/30 14:30', '时间：2026/12/03 25:30', '时间：2026/12/03 14:30 GMT+09:00', '时间：2026/12/03 下午3:30']) {
    assert.equal(parseMeetingInvitation(input).scheduledAt, '', input)
  }
})

test('accepts invitations without joining information but still validates supplied links and codes', () => {
  const metadata = '会议主题：线下评审\n会议时间：2026/12/05 14:30'
  assert.equal(invitationJoinText(metadata), undefined)
  assert.equal(invitationJoinText(metadata + '\n地点：一楼会议室'), undefined)
  for (const join of ['#腾讯会议：123-456-789', '会议号：12345', 'https://meeting.tencent.com/dm/qa', 'wemeet://page/inmeeting?meeting_code=123456789', '12345']) {
    assert.equal(invitationJoinText(metadata + '\n' + join), metadata + '\n' + join)
  }
  assert.equal(invitationJoinText('输入错误'), '输入错误')
})
