import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateMeetingFile } from '../src/utils/meetingFiles.ts'
const mb = 1024 * 1024
const file = (name = '会议.mp3', size = mb, lastModified = 1) => ({ name, size, lastModified })

test('document and media boundaries match the server, including mixed-case suffixes', () => {
  for (const suffix of ['TXT', 'md', 'DOCX', 'srt', 'vtt']) {
    assert.equal(validateMeetingFile(file(`会议.${suffix}`, 10 * mb)), '')
    assert.match(validateMeetingFile(file(`会议.${suffix}`, 10 * mb + 1)), /10MB/)
  }
  assert.equal(validateMeetingFile(file('会议.MP4', 300 * mb)), '')
  assert.match(validateMeetingFile(file('会议.mp4', 300 * mb + 1)), /300MB/)
})

test('empty and unsupported files are rejected before upload', () => {
  for (const name of ['会议.pdf', '会议', '会议.txt.exe']) assert.match(validateMeetingFile(file(name)), /不支持/)
  assert.match(validateMeetingFile(file('会议.mp3', 0)), /为空/)
})

test('duplicate files, batch count and total bytes are enforced', () => {
  assert.match(validateMeetingFile(file(), [file()]), /已在/)
  assert.equal(validateMeetingFile(file('修改版.mp3'), [file()]), '')
  assert.match(validateMeetingFile(file(), Array.from({ length: 20 }, (_, i) => file(`${i}.mp3`))), /20/)
  assert.equal(validateMeetingFile(file('第二段.mp3', 300 * mb), [file('第一段.mp3', 300 * mb)]), '')
  assert.match(validateMeetingFile(file('第三段.mp3', 1), [file('一.mp3', 300 * mb), file('二.mp3', 300 * mb)]), /600MB/)
})
