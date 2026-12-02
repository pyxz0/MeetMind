import type TRTC from 'trtc-sdk-v5'
import type { TRTCStreamType } from 'trtc-sdk-v5'
type Rtc = Pick<TRTC, 'getAudioTrack' | 'getVideoTrack' | 'stopLocalVideo' | 'stopLocalAudio' | 'stopScreenShare' | 'exitRoom' | 'destroy'>

/** Release late permission grants as well as already active tracks when leaving a page. */
export class VideoConnection {
  readonly rtc: Rtc
  closed = false
  private pending = new Set<Promise<unknown>>()
  private closing?: Promise<void>
  constructor(rtc: Rtc) { this.rtc = rtc }
  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closed) throw new DOMException('视频会话已离开', 'AbortError')
    const task = operation()
    this.pending.add(task)
    try {
      const result = await task
      if (this.closed) throw new DOMException('视频会话已离开', 'AbortError')
      return result
    } finally { this.pending.delete(task) }
  }
  private stopTracks() {
    for (const method of ['getAudioTrack', 'getVideoTrack'] as const) {
      for (const streamType of ['main', 'sub'] as const) {
        try { this.rtc[method]({ streamType: streamType as TRTCStreamType })?.stop() } catch { /* device may already be stopped */ }
      }
    }
  }
  close(): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    this.stopTracks()
    this.closing = (async () => {
      await Promise.allSettled([...this.pending])
      this.stopTracks()
      await Promise.allSettled(['stopScreenShare', 'stopLocalVideo', 'stopLocalAudio'].map(method => Promise.resolve().then(() => this.rtc[method as 'stopLocalVideo']())))
      await Promise.resolve().then(() => this.rtc.exitRoom()).catch(() => undefined)
      try { this.rtc.destroy() } catch { /* all local tracks have already stopped */ }
    })()
    return this.closing
  }
}

export function videoError(error: unknown) {
  const e = (error ?? {}) as { name?: string; code?: number; extraCode?: number; originError?: { name?: string }; response?: { data?: { message?: string } } }
  if (typeof e.response?.data?.message === 'string') return e.response.data.message
  const name = e.originError?.name ?? e.name
  if (name === 'NotAllowedError' || e.extraCode === 5302) return '未获得设备或共享权限，请允许访问后重试'
  if (name === 'NotFoundError') return '没有找到摄像头或麦克风，可关闭对应设备后加入'
  if (name === 'NotReadableError') return '设备可能被其他程序占用，请关闭占用后重试'
  if (name === 'AbortError') return ''
  return '操作未完成，请检查设备、网络和视频服务配置后重试'
}
