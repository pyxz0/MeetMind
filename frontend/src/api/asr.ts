import api from './http'
import { validateMeetingFile } from '../utils/meetingFiles'

export interface RecordingReadiness {
  ready: boolean
  provider: string
  checks: { provider: boolean; publicUrl: boolean; ffmpeg: boolean }
  message: string
}

export const getRecordingReadiness = async (): Promise<RecordingReadiness> =>
  (await api.get<RecordingReadiness>('/asr/status')).data

/** 转写任务状态 */
export type AsrStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'

export interface AsrFailure {
  code: string
  message: string
  action: 'configure' | 'retry' | 'review_source'
  retryable: boolean
}

export interface AsrJob {
  id: number
  meetingId: number | null
  filename: string
  sizeBytes: number
  status: AsrStatus
  transcript: string | null
  durationSec: number | null
  error: string | null
  failure?: AsrFailure | null
  /** mock 表示当前用的是本地占位通道，不是真实转写 */
  provider: string
  /** 需按当前用户权限鉴权的音频地址 */
  fileUrl: string | null
  createdAt: string
  autoGenerate?: boolean
  generationId?: number | null
}

export const processMeetingRecording = async (meetingId: number): Promise<AsrJob> =>
  (await api.post<AsrJob>(`/asr/meetings/${meetingId}/process`)).data

export const retryRecordingProcessing = async (id: number): Promise<AsrJob> =>
  (await api.post<AsrJob>(`/asr/jobs/${id}/retry`)).data

export const composeMeetingSources = async (meetingId: number, jobIds: number[]): Promise<{ content: string; requiresEditing: boolean }> =>
  (await api.post(`/asr/meetings/${meetingId}/compose`, { jobIds })).data

/**
 * 上传录音 / 会议文件，创建转写任务。
 *
 * 用 FormData 直传：文件走 multipart，后端落盘后立刻返回任务，
 * 转写在服务端后台跑，前端轮询 getAsrJob。
 */
export const uploadAsrJob = async (
  file: File,
  onProgress?: (percent: number) => void,
  meetingId?: number
): Promise<AsrJob> => {
  const error = validateMeetingFile(file)
  if (error) throw new Error(error)
  const form = new FormData()
  form.append('file', file)
  if (meetingId) form.append('meetingId', String(meetingId))

  const response = await api.post<AsrJob>('/asr/jobs', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    // 大文件上传慢，给足 10 分钟；服务端本身是异步转写，不等结果
    timeout: 10 * 60 * 1000,
    onUploadProgress: (event) => {
      if (!onProgress || !event.total) return
      onProgress(Math.round((event.loaded / event.total) * 100))
    }
  })

  return response.data
}

export const listAsrJobs = async (meetingId?: number): Promise<AsrJob[]> => {
  const response = await api.get<AsrJob[]>('/asr/jobs', { params: { meetingId } })

  return response.data
}

export const getAsrJob = async (id: number): Promise<AsrJob> => {
  const response = await api.get<AsrJob>(`/asr/jobs/${id}`)

  return response.data
}

export const deleteAsrJob = async (id: number): Promise<void> => {
  await api.delete(`/asr/jobs/${id}`)
}
