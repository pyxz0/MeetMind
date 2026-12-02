import { ref, shallowRef } from 'vue'
import { uploadMeetingAudio } from '../api/meeting'
import { saveRecordingDraft, readRecordingBlob, deleteRecordingDraft, type RecordingDraft, type RecordingScope } from '../utils/recordingDraft'

/** Recording does not depend on speech recognition. Each chunk is persisted before upload. */
export const useMediaRecorder = (options: {
  scope: () => RecordingScope
  content: () => string
  duration: () => number
  onInterrupted: () => void
}) => {
  const audioSupported = typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
  const isAudioRecording = ref(false)
  const audioBlocked = ref(false)
  const pendingAudioBlob = shallowRef<Blob | null>(null)
  const storageWarning = ref('')
  const audioLevel = ref(0)
  const meetingAudioLevel = ref(0)
  const captureError = ref('')
  const onlineSupported = !!navigator.mediaDevices?.getDisplayMedia && typeof AudioContext !== 'undefined'
  let inputs: MediaStream[] = []
  let microphone: MediaStream | null = null
  let meetingAudio: MediaStream | null = null
  const savedLocally = ref(false)
  let recorder: MediaRecorder | null = null
  let stream: MediaStream | null = null
  let chunks: Blob[] = []
  let bytes = 0
  let draft: RecordingDraft | null = null
  let writes: Promise<void> = Promise.resolve()
  let stopping: Promise<Blob | null> | null = null
  let context: AudioContext | null = null
  let meterFrame = 0
  let epoch = 0
  let starting = false
  let disposed = false
  const stopTracks = (source: MediaStream) => source.getTracks().forEach(track => {
    track.onended = null
    try { track.stop() } catch { /* Continue releasing the remaining devices. */ }
  })
  const enqueue = (chunk?: { index: number; blob: Blob }) => {
    if (!draft) return
    const snapshot = { ...draft, content: options.content(), durationSec: options.duration(), updatedAt: Date.now() }
    draft = snapshot
    writes = writes.then(() => saveRecordingDraft(snapshot, chunk)).then(() => { if (!storageWarning.value) savedLocally.value = true }).catch(() => {
      savedLocally.value = false
      storageWarning.value = '本机暂存不可用或空间不足，请尽快停止并保存录音，避免关闭页面。'
    })
  }
  const release = () => {
    epoch++
    cancelAnimationFrame(meterFrame)
    void context?.close().catch(() => undefined)
    context = null
    for (const source of [...inputs, ...(stream ? [stream] : [])]) stopTracks(source)
    inputs = []; microphone = null; meetingAudio = null
    stream = null
    isAudioRecording.value = false
    audioLevel.value = 0; meetingAudioLevel.value = 0
  }
  const start = async (mode: 'microphone' | 'online' = 'microphone') => {
    if (!audioSupported || starting || disposed || recorder || pendingAudioBlob.value) return false
    starting = true
    const attempt = ++epoch
    const ensureCurrent = () => {
      if (disposed || attempt !== epoch) throw new DOMException('录音已取消', 'AbortError')
    }
    const acceptSource = (source: MediaStream) => {
      try { ensureCurrent() } catch (error) { stopTracks(source); throw error }
      inputs.push(source)
      return source
    }
    captureError.value = ''
    try {
      let display: MediaStream | null = null
      if (mode === 'online') {
        if (!onlineSupported) throw new Error('当前浏览器不支持会议声音采集，请使用支持共享音频的桌面浏览器，或会后上传录音')
        // Request display capture inside the initiating user gesture; permissions are never cached.
        display = acceptSource(await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }))
        if (!display.getAudioTracks().length) throw new Error('没有取得会议音轨，请重新选择共享来源并勾选“共享音频”；也可改为现场会议录音')
        meetingAudio = new MediaStream(display.getAudioTracks())
      }
      microphone = acceptSource(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }))
      if (inputs.some(input => input.getAudioTracks().some(track => track.readyState === 'ended'))) throw new Error('共享音频或麦克风已停止，请重新选择后开始录音')
      stream = microphone
      if (meetingAudio) {
        context = new AudioContext()
        await context.resume()
        ensureCurrent()
        const destination = context.createMediaStreamDestination()
        for (const input of [microphone, meetingAudio]) {
          const gain = context.createGain(); gain.gain.value = 0.7
          context.createMediaStreamSource(input).connect(gain).connect(destination)
        }
        stream = destination.stream
      }
      inputs.forEach(source => source.getTracks().forEach(track => { track.onended = () => options.onInterrupted() }))
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type))
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      chunks = []; bytes = 0; stopping = null; storageWarning.value = ''; savedLocally.value = false
      draft = { ...options.scope(), id: crypto.randomUUID(), mimeType: recorder.mimeType, content: options.content(), durationSec: 0, updatedAt: Date.now() }
      enqueue()
      recorder.ondataavailable = event => {
        if (!event.data.size) return
        chunks.push(event.data); bytes += event.data.size
        enqueue({ index: chunks.length - 1, blob: event.data })
        if (bytes >= 190 * 1024 * 1024 && recorder?.state === 'recording') options.onInterrupted()
      }
      recorder.onerror = () => options.onInterrupted()
      stream.getAudioTracks().forEach(track => { track.onended = () => options.onInterrupted() })
      recorder.start(1000)
      isAudioRecording.value = true; audioBlocked.value = false
      try {
        context ??= new AudioContext()
        const analyserFor = (input: MediaStream) => {
          const analyser = context!.createAnalyser(); analyser.fftSize = 256
          context!.createMediaStreamSource(input).connect(analyser)
          return { analyser, samples: new Uint8Array(analyser.fftSize) }
        }
        const mine = analyserFor(microphone!)
        const remote = meetingAudio ? analyserFor(meetingAudio) : null
        const level = (source: ReturnType<typeof analyserFor>) => {
          source.analyser.getByteTimeDomainData(source.samples)
          return recorder?.state === 'recording' ? Math.min(100, Math.round(Math.sqrt(source.samples.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / source.samples.length) * 400)) : 0
        }
        const tick = () => {
          audioLevel.value = level(mine)
          meetingAudioLevel.value = remote ? level(remote) : 0
          meterFrame = requestAnimationFrame(tick)
        }
        tick()
      } catch { /* Meter is optional. */ }
      return true
    } catch (error: any) {
      if (disposed || attempt !== epoch || error?.name === 'AbortError') { release(); return false }
      captureError.value = error?.name === 'NotAllowedError' ? '未获得录音或共享音频授权，请允许访问后重试' : error?.message || '无法开始录音，请检查设备'
      release(); audioBlocked.value = true
      return false
    } finally { starting = false }
  }
  const stop = (): Promise<Blob | null> => {
    if (starting) release()
    if (stopping) return stopping
    const current = recorder
    if (!current) return Promise.resolve(pendingAudioBlob.value)
    stopping = new Promise<Blob | null>((resolve) => {
      let finished = false
      const finish = async () => {
        if (finished) return
        finished = true
        clearTimeout(timeout)
        pendingAudioBlob.value = chunks.length ? new Blob(chunks, { type: draft?.mimeType || current.mimeType }) : null
        enqueue()
        await writes
        release(); recorder = null; chunks = []
        resolve(pendingAudioBlob.value)
      }
      const timeout = window.setTimeout(() => { void finish() }, 5000)
      current.onstop = () => { void finish() }
      if (current.state === 'inactive') void finish()
      else { try { current.stop() } catch { void finish() } }
    })
    return stopping
  }
  const restore = async (previous: RecordingDraft) => {
    if (disposed || starting || recorder || pendingAudioBlob.value) throw new Error('请先停止并处理当前录音')
    const scope = options.scope()
    if (previous.userId !== scope.userId || previous.tenantId !== scope.tenantId || previous.meetingId !== scope.meetingId) throw new Error('录音不属于当前会议')
    const blob = await readRecordingBlob(previous)
    if (disposed) throw new DOMException('录音页面已关闭', 'AbortError')
    if (!blob.size) throw new Error('暂存录音为空，可保留文字或删除此记录')
    draft = previous; pendingAudioBlob.value = blob; stopping = null; savedLocally.value = true
  }
  const clearPending = async () => {
    const previous = draft
    draft = null // Prevent a delayed text checkpoint from recreating a deleted draft.
    try {
      await writes
      if (previous) await deleteRecordingDraft(previous.id)
      pendingAudioBlob.value = null; stopping = null; savedLocally.value = false
    } catch (error) { draft = previous; throw error }
  }
  const upload = async (meetingId: number) => {
    const blob = await stop()
    if (!blob) return
    await uploadMeetingAudio(meetingId, blob, draft?.durationSec ?? options.duration())
    pendingAudioBlob.value = null; stopping = null
    try { await clearPending() } catch { storageWarning.value = '录音已上传，本机缓存清理失败，可稍后删除。' }
  }
  const download = async () => {
    const blob = pendingAudioBlob.value ?? await stop()
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url; link.download = '会议录音-' + options.scope().meetingId + '.' + (blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm')
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const dispose = () => {
    disposed = true
    const final = stop()
    release()
    return final
  }
  return {
    audioSupported, onlineSupported, isAudioRecording, audioBlocked, audioLevel, meetingAudioLevel, captureError, storageWarning, savedLocally,
    start, stop, finalize: stop, release, dispose, restore, download, clearPending, upload,
    checkpoint: () => enqueue(),
    pause: () => { if (recorder?.state === 'recording') recorder.pause() },
    resume: () => { if (recorder?.state === 'paused') recorder.resume() },
    hasPendingAudio: () => pendingAudioBlob.value !== null,
  }
}
