import { reactive } from 'vue'

/** 当前会议的录音状态；录音期间离开页面前必须先停止并保存。 */
export const recordingStatus = reactive({
  recording: false,
  paused: false,
  /** 已录制秒数，不含暂停期间 */
  seconds: 0,
  path: '',
})

export const syncRecordingStatus = (patch: {
  recording?: boolean
  paused?: boolean
  seconds?: number
  path?: string
}) => {
  if (patch.path !== undefined) recordingStatus.path = patch.path
  if (patch.recording !== undefined) {
    recordingStatus.recording = patch.recording
  }

  if (patch.paused !== undefined) {
    recordingStatus.paused = patch.paused
  }

  if (patch.seconds !== undefined) {
    recordingStatus.seconds = patch.seconds
  }
}

/** 把秒数格式化成 HH:MM:SS，供浮层展示 */
export const formatRecordingTime = (seconds: number) => {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60

  return [h, m, s]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}
