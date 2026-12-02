import type { AsrJob } from '../api/asr'

export function canSubmitRecording(job: AsrJob | null, ready: boolean): boolean {
  if (!job) return ready
  if (job.status !== 'FAILED' || job.failure?.retryable === false) return false
  return job.transcript !== null || ready
}

export function recordingActionLabel(job: AsrJob | null): string {
  if (!job) return '整理录音'
  if (job.transcript !== null) return '重试生成纪要'
  return job.failure?.action === 'configure' ? '配置完成后重试' : '重试整理'
}

export function hasSavedTranscript(job: AsrJob | null): boolean {
  return !!job && (job.status === 'SUCCEEDED' || (job.status === 'FAILED' && job.transcript !== null))
}
