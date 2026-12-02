import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canSubmitRecording, recordingActionLabel, hasSavedTranscript } from '../src/utils/recordingProcessing.ts'

const failed = (extra = {}) => ({ status: 'FAILED', transcript: null, ...extra })

test('configuration failure points to recovery and never bypasses a failed readiness check', () => {
  const job = failed({ failure: { action: 'configure', retryable: true } })
  assert.equal(canSubmitRecording(null, false), false)
  assert.equal(canSubmitRecording(job, false), false)
  assert.equal(canSubmitRecording(job, true), true)
  assert.equal(recordingActionLabel(job), '配置完成后重试')
})

test('saved transcription is accessible after generation fails and does not require ASR to retry', () => {
  const job = failed({ transcript: '字'.repeat(10001) })
  assert.equal(hasSavedTranscript(job), true)
  assert.equal(canSubmitRecording(job, false), true)
  assert.equal(recordingActionLabel(job), '重试生成纪要')
  assert.equal(hasSavedTranscript(failed()), false)
})

test('manual-review failures and active or successful jobs cannot be resubmitted', () => {
  const job = failed({ transcript: '原文', failure: { action: 'review_source', retryable: false } })
  assert.equal(hasSavedTranscript(job), true)
  assert.equal(canSubmitRecording(job, true), false)
  for (const status of ['PENDING', 'RUNNING', 'SUCCEEDED']) {
    assert.equal(canSubmitRecording({ ...job, status }, true), false)
  }
})
