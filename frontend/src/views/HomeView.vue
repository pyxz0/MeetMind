<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import { useRoute, useRouter, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { useSpaceLeaveGuard } from '../composables/spaceLeaveGuard'
import { canCaptureMeeting } from '../utils/meetingCapture'
import { ElMessage } from 'element-plus'
import { generateMeeting, getMeeting, saveMeetingContent, type MeetingResult } from '../api/meeting'
import { processMeetingRecording } from '../api/asr'
import { useRecordingReadiness } from '../composables/useRecordingReadiness'
import { authStore } from '../stores/auth'
import { findRecordingDrafts, deleteRecordingDraft, type RecordingDraft } from '../utils/recordingDraft'
import { syncRecordingStatus } from '../composables/recordingStatus'
import { useMeetingTimer } from '../composables/useMeetingTimer'
import { useMediaRecorder } from '../composables/useMediaRecorder'
import { useSpeechRecognition } from '../composables/useSpeechRecognition'
import { useTranscriptComposer } from '../composables/useTranscriptComposer'
import MeetingResultComponent from '../components/MeetingResult.vue'

defineOptions({ name: 'MeetingRecorder' })
const route = useRoute()
const router = useRouter()
const meetingId = Number(route.params.id)
const sourceMeeting = ref<MeetingResult | null>(null)
const savedContent = ref('')
const canCapture = computed(() => canCaptureMeeting(sourceMeeting.value))
const errorText = (error: any) => error?.response?.data?.message ?? error?.message ?? '操作失败，请重试'
const loading = ref(false)
const draftSaving = ref(false)
const starting = ref(false)
let disposed = false
const captureMode = ref<'microphone' | 'online'>('microphone')
const isRecording = ref(false)
const isPaused = ref(false)
const speechUnavailable = ref(false)
const localDrafts = ref<RecordingDraft[]>([])
const result = ref<MeetingResult | null>(null)
const { ready: recordingReady, checking: checkingRecording, message: recordingMessage, refresh: refreshRecordingReadiness } = useRecordingReadiness()
const {
  duration: meetingDuration, format: formatMeetingDuration, start: startMeetingTimer,
  begin: beginMeetingClock, resume: resumeMeetingClock, freeze: freezeMeetingClock, reset: resetMeetingClock,
} = useMeetingTimer()
const recordingScope = () => ({ userId: authStore.user!.id, tenantId: sourceMeeting.value!.tenantId!, meetingId })
const {
  audioSupported, onlineSupported, isAudioRecording, audioLevel, meetingAudioLevel, captureError, storageWarning, savedLocally,
  start: startAudioRecording, pause: pauseAudioRecording, resume: resumeAudioRecording,
  finalize: finalizeAudioRecording, clearPending: clearPendingAudio, dispose: disposeAudioRecording,
  hasPendingAudio, upload: uploadRecordedAudio, restore: restoreAudio, download: downloadAudio, checkpoint,
} = useMediaRecorder({
  scope: recordingScope, content: () => meetingContent.value, duration: () => meetingDuration.value,
  onInterrupted: () => { void handleStopRecording(); ElMessage.warning('录音设备中断或已接近大小上限，请保存已录内容。') },
})
const { content: meetingContent, append: appendTranscript, resetMinuteMark, clear: clearTranscript } =
  useTranscriptComposer({ duration: meetingDuration, isAudioRecording })
const {
  interimTranscript, ensure: ensureSpeechRecognition, start: startRecognition,
  pause: pauseRecognition, resume: resumeRecognition, stop: stopRecognition,
  flush: flushInterimTranscript, dispose: disposeSpeechRecognition,
} = useSpeechRecognition({
  onFinalText: text => { if (isRecording.value && !isPaused.value) appendTranscript(text) },
  onBlocked: () => {
    speechUnavailable.value = true
    stopRecognition()
    ElMessage.info(recordingReady.value ? '实时文字不可用，录音仍在继续，结束后可整理。' : '实时文字不可用，录音仍在继续，结束后请保存录音。')
  },
})
const handleStartRecording = async () => {
  if (!canCapture.value || loading.value || draftSaving.value || starting.value || isRecording.value) return
  if (sourceMeeting.value?.hasAudio) { ElMessage.info('本会议已有录音，可直接整理或上传补充文件'); return }
  if (hasPendingAudio() || localDrafts.value.length) { ElMessage.warning('请先恢复或处理上次暂存录音'); return }
  starting.value = true
  try {
    const started = await startAudioRecording(captureMode.value)
    if (disposed) return
    if (!started) {
      ElMessage.error(audioSupported ? captureError.value || '无法开始录音，请检查麦克风权限或设备' : '当前浏览器不支持录音，可上传录音文件')
      return
    }
    beginMeetingClock(); startMeetingTimer(); resetMinuteMark()
    isRecording.value = true; isPaused.value = false; interimTranscript.value = ''
    speechUnavailable.value = !ensureSpeechRecognition()
    if (!speechUnavailable.value) {
      try { startRecognition() } catch { speechUnavailable.value = true; stopRecognition() }
    }
    ElMessage.success(speechUnavailable.value ? '已开始录音，结束后可保存或整理' : '已开始录音，实时文字仅供参考')
  } finally { starting.value = false }
}
const handlePauseRecording = () => {
  if (!isRecording.value || isPaused.value) return
  flushInterimTranscript(); pauseRecognition(); pauseAudioRecording(); freezeMeetingClock()
  isPaused.value = true; checkpoint()
}
const handleResumeRecording = () => {
  if (!isRecording.value || !isPaused.value) return
  resumeAudioRecording(); resumeMeetingClock(); startMeetingTimer(); isPaused.value = false
  if (!speechUnavailable.value) {
    try { resumeRecognition() } catch { speechUnavailable.value = true; stopRecognition() }
  }
}
const handleStopRecording = async () => {
  if (isRecording.value) {
    flushInterimTranscript(); stopRecognition(); freezeMeetingClock()
    isRecording.value = false; isPaused.value = false
  }
  await finalizeAudioRecording()
}
const saveCurrent = async () => {
  await handleStopRecording()
  const hadAudio = hasPendingAudio()
  const content = meetingContent.value.trim()
  // Persist text before upload clears the recovery draft. Failed text saves keep both locally.
  if (content) {
    await saveMeetingContent(meetingId, content)
    savedContent.value = content
    if (meetingContent.value.trim() === content) meetingContent.value = content
  }
  await uploadRecordedAudio(meetingId)
  if (hadAudio && sourceMeeting.value) sourceMeeting.value.hasAudio = true
}
const handleSaveDraft = async () => {
  if (!canCapture.value || draftSaving.value || loading.value || starting.value) return
  draftSaving.value = true
  try { await saveCurrent(); ElMessage.success(sourceMeeting.value?.hasAudio ? '记录与录音已保存到当前会议' : '记录已保存到当前会议') }
  catch (error) { ElMessage.error(errorText(error)) }
  finally { draftSaving.value = false }
}
const handleGenerate = async (useText = false) => {
  if (!canCapture.value || loading.value || draftSaving.value || starting.value) return
  loading.value = true
  try {
    await saveCurrent()
    if (sourceMeeting.value?.hasAudio && !useText) {
      if (!recordingReady.value) { ElMessage.warning(recordingMessage.value); return }
      await processMeetingRecording(meetingId)
      ElMessage.success('已开始后台整理，完成后会收到通知，可离开此页。')
    } else {
      if (!meetingContent.value.trim()) { ElMessage.warning('请先录音或填写会议原文'); return }
      const meeting = await generateMeeting({ meetingId, content: meetingContent.value.trim() })
      sourceMeeting.value = meeting; result.value = meeting
      savedContent.value = meetingContent.value
      ElMessage.success('纪要草稿已生成，请核对')
    }
    loading.value = false
    await router.push('/history/' + meetingId)
  } catch (error) { ElMessage.error(errorText(error)) }
  finally { loading.value = false }
}
const handleFinishMeeting = () => recordingReady.value ? handleGenerate() : handleSaveDraft()
const handleClear = async () => {
  if (!canCapture.value || loading.value || draftSaving.value || starting.value) return
  if ((hasPendingAudio() || isRecording.value || meetingContent.value) && !window.confirm('清空本页文字和本机暂存录音？已上传的录音不受影响。')) return
  draftSaving.value = true
  try {
    await handleStopRecording(); await clearPendingAudio(); clearTranscript()
    interimTranscript.value = ''; result.value = null; resetMeetingClock()
  } catch (error) { ElMessage.error(errorText(error)) }
  finally { draftSaving.value = false }
}
const restoreDraft = async (draft: RecordingDraft) => {
  if (hasPendingAudio() || isRecording.value) return
  try {
    await restoreAudio(draft); meetingDuration.value = draft.durationSec
    // Keep newer server text. Both versions remain visible when they differ.
    if (draft.content && draft.content !== meetingContent.value) meetingContent.value = [meetingContent.value, draft.content].filter(Boolean).join('\n\n')
    localDrafts.value = localDrafts.value.filter(item => item.id !== draft.id)
    ElMessage.success('已恢复暂存片段，可下载、保存或继续整理；请检查录音是否完整。')
  } catch (error) { ElMessage.error(errorText(error)) }
}
const discardDraft = async (draft: RecordingDraft) => {
  if (!window.confirm('删除这份本机暂存录音？')) return
  try { await deleteRecordingDraft(draft.id); localDrafts.value = localDrafts.value.filter(item => item.id !== draft.id) }
  catch (error) { ElMessage.error(errorText(error)) }
}
let checkpointTimer: number | undefined
watch(meetingContent, () => {
  clearTimeout(checkpointTimer)
  checkpointTimer = window.setTimeout(checkpoint, 500)
})
watchEffect(() => syncRecordingStatus({ recording: isRecording.value, paused: isPaused.value, seconds: meetingDuration.value, path: '/history/' + meetingId + '/record' }))
const hasUnsaved = () => isRecording.value || hasPendingAudio() || meetingContent.value !== savedContent.value
const canLeave = () => {
  if (loading.value || draftSaving.value || starting.value) { ElMessage.warning('正在保存或启动录音，请稍候'); return false }
  if (isRecording.value) { ElMessage.warning('请先停止并保存录音'); return false }
  return !hasUnsaved() || window.confirm('还有未保存内容，确定离开？已成功暂存的录音可回到这场会议恢复。')
}
onBeforeRouteLeave(canLeave)
onBeforeRouteUpdate((to, from) => to.params.id === from.params.id || canLeave())
useSpaceLeaveGuard(canLeave)
const beforeUnload = (event: BeforeUnloadEvent) => {
  if (hasUnsaved() || loading.value || draftSaving.value || starting.value) { event.preventDefault(); event.returnValue = '' }
}
onMounted(async () => {
  window.addEventListener('beforeunload', beforeUnload)
  try {
    sourceMeeting.value = await getMeeting(meetingId)
    meetingContent.value = sourceMeeting.value.content ?? ''; savedContent.value = meetingContent.value
    if (!canCapture.value) { await router.replace('/history/' + meetingId); return }
    try { localDrafts.value = await findRecordingDrafts(recordingScope()) }
    catch { storageWarning.value = '本机暂存不可用，录音结束后请立即保存。' }
  } catch (error) { ElMessage.error(errorText(error)); await router.replace('/history') }
})
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(checkpointTimer)
  window.removeEventListener('beforeunload', beforeUnload)
  syncRecordingStatus({ recording: false, paused: false, seconds: 0, path: '' })
  disposeSpeechRecognition()
  freezeMeetingClock()
  void disposeAudioRecording().finally(resetMeetingClock)
})
</script>

<template>
  <div class="page">
    <div class="page-inner">
      <header class="page-head">
        <div>
          <h1>{{ sourceMeeting?.title || '会议记录' }}</h1>

          <p class="page-desc">
            录音或粘贴原文，生成的纪要将保存在当前会议中。
          </p>
        </div>

        <div class="page-head-actions">
          <el-button @click="router.push(`/history/${meetingId}`)">返回会议</el-button>
          <el-button :disabled="!canCapture || loading || draftSaving" @click="handleClear">
            清空
          </el-button>
        </div>
      </header>

      <div v-for="draft in localDrafts" :key="draft.id" class="recovery-banner">
        <span>发现本机暂存录音 · {{ new Date(draft.updatedAt).toLocaleString() }} · {{ formatMeetingDuration(draft.durationSec) }}</span>
        <el-button :disabled="hasPendingAudio() || isRecording" @click="restoreDraft(draft)">恢复录音</el-button>
        <el-button :disabled="loading || draftSaving" @click="discardDraft(draft)">删除暂存</el-button>
      </div>
      <el-alert v-if="storageWarning" :title="storageWarning" type="warning" :closable="false" show-icon />
      <div v-if="canCapture" class="record-grid">
        <!-- 左：会议原文 -->
        <section class="sheet record-main">
          <div class="record-head">
            <span class="sec-t">会议内容</span>

            <span class="sec-x num">
              {{ meetingContent.length }} / 10000
            </span>
          </div>

          <el-input v-model="meetingContent" :disabled="loading || draftSaving" class="record-input" type="textarea" :rows="15" resize="none" placeholder="请输入会议内容，例如：

今天下午召开产品需求讨论会。

张三负责完成首页 UI 设计，本周五之前提交。
李四负责开发用户登录接口，下周一完成。
大家决定第一版产品先支持邮箱登录。
产品经理要求下周三进行第一次内部测试。" maxlength="10000" />

          <div v-if="interimTranscript" class="interim">
            <span class="interim-k">正在识别</span>

            <p class="interim-text">
              {{ interimTranscript }}
            </p>
          </div>

          <div class="record-foot">
            <span class="record-tip">
              AI 将自动分析会议内容并生成结构化纪要
            </span>

            <div class="record-buttons">
              <el-button :loading="draftSaving" :disabled="loading" @click="handleSaveDraft">
                保存记录
              </el-button>

              <el-button v-if="(sourceMeeting?.hasAudio || hasPendingAudio() || isRecording) && meetingContent.trim()" :disabled="loading || draftSaving" @click="handleGenerate(true)">按当前文字生成</el-button>
              <el-button type="primary" :loading="loading" :disabled="draftSaving || (!recordingReady && (sourceMeeting?.hasAudio || hasPendingAudio() || isRecording))" @click="handleGenerate()">
                生成会议纪要
              </el-button>
            </div>
          </div>
        </section>

        <!-- 右：转写台。全站唯一一个会自己动的方块 -->
        <aside class="sheet recorder">
          <div class="recorder-state">
            <span class="state-dot" :class="{
              'state-live': isRecording && !isPaused,
              'state-paused': isRecording && isPaused,
            }" />

            <span class="state-text">
              {{ !isRecording ? (hasPendingAudio() ? '待保存' : '未录音') : isPaused ? '已暂停' : '录音中' }}
            </span>

            <span class="state-audio">
              {{ savedLocally ? '已在本机暂存' : '麦克风录音' }}
            </span>
          </div>

          <el-radio-group v-model="captureMode" :disabled="isRecording || starting || hasPendingAudio()">
            <el-radio value="microphone">现场会议</el-radio>
            <el-radio value="online" :disabled="!onlineSupported">线上会议</el-radio>
          </el-radio-group>
          <p v-if="captureMode === 'online'" class="recorder-hint">选择会议所在标签页或支持音频共享的屏幕，并勾选共享音频。仅录制声音，不保存画面；结束共享会停止录音。</p>
          <div v-if="isRecording && captureMode === 'online'" class="audio-meter"><span>会议声音</span><meter min="0" max="100" :value="meetingAudioLevel" aria-label="会议声音音量" /><small>对方讲话时应有变化</small></div>
          <div v-if="isRecording" class="audio-meter"><span>麦克风音量</span><meter min="0" max="100" :value="audioLevel" aria-label="麦克风音量" /><small>请确认讲话时音量条有变化</small></div>
          <div class="recorder-clock num">
            {{ formatMeetingDuration(meetingDuration) }}
          </div>

          <p class="recorder-hint">
            {{
              !isRecording
                ? '点击开始后，请允许浏览器访问麦克风'
                : isPaused
                  ? '录音与计时已暂停，点「继续录音」恢复'
                  : speechUnavailable ? '正在录音，请在结束后保存或整理' : '正在录音，实时文字仅供参考'
            }}
          </p>

          <div v-if="!recordingReady" class="recording-availability" role="status">
            <p>{{ recordingMessage }}</p>
            <el-button text :loading="checkingRecording" @click="refreshRecordingReadiness">重新检查</el-button>
          </div>

          <div class="recorder-actions">
            <el-button v-if="!isRecording" :loading="starting" :disabled="loading || draftSaving || sourceMeeting?.hasAudio || hasPendingAudio() || localDrafts.length > 0" type="primary" size="large" @click="handleStartRecording">
              {{ sourceMeeting?.hasAudio ? '本会议已保存录音' : '开始录音' }}
            </el-button>

            <template v-else>
              <el-button v-if="!isPaused" size="large" class="act" @click="handlePauseRecording">
                暂停录音
              </el-button>

              <el-button v-else type="primary" size="large" class="act" @click="handleResumeRecording">
                继续录音
              </el-button>

              <el-button type="danger" size="large" class="act" :loading="loading || draftSaving" @click="handleFinishMeeting">
                {{ recordingReady ? '结束并整理' : '结束并保存' }}
              </el-button>
            </template>
          </div>

          <el-button v-if="isRecording" :disabled="loading || draftSaving" @click="handleSaveDraft">停止并保存记录</el-button>
          <el-button v-if="hasPendingAudio() && !isRecording" @click="downloadAudio">下载录音备份</el-button>
          <div class="recorder-foot">
            <span>{{ recordingReady ? '完整录音在会后转写' : '可先保存录音，稍后整理' }}</span>
            <span>录音保存在当前会议</span>
          </div>
        </aside>
      </div>

      <!-- 结果：一张纪要纸 -->
      <section v-if="result" class="sheet result-sheet">
        <div class="result-head">
          <span class="sec-t">会议纪要</span>

          <span class="sec-x num">
            {{ result.title || '未命名会议' }}
          </span>
        </div>

        <MeetingResultComponent :result="result" />
      </section>

      <div v-else-if="loading" class="blank">
        <p class="blank-title">
          AI 正在整理
        </p>

        <p class="blank-desc">
          正在保存并提交整理任务，请稍候
        </p>
      </div>

      <div v-else class="blank">
        <p class="blank-title">
          还没有纪要
        </p>

        <p class="blank-desc">
          把会议原文写进上面的纸里，或者直接开始转写
        </p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.recording-availability { margin: 12px 0; padding: 12px; background: var(--paper); border: 1px solid var(--rule); border-radius: 8px; }
.recording-availability p { margin: 0; color: var(--ink-3); font-size: 13px; line-height: 1.7; }
.recovery-banner { display:flex; align-items:center; gap:12px; flex-wrap:wrap; padding:16px; margin-bottom:16px; background:var(--paper); border:1px solid var(--rule); border-radius:8px; }
.audio-meter { display:grid; gap:6px; margin:16px 0; font-size:12px; color:var(--ink-3); }
.audio-meter meter { width:100%; }

/* ---------- 版面：左纸右台 ---------- */
.record-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 18px;
  align-items: start;
}

.record-main {
  padding: 20px 26px 0;
}

.record-head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--rule);
}

.record-head .sec-x {
  margin-left: auto;
}

/* 原文用仿宋，读起来像稿纸；行高按稿纸排 */
.record-input {
  display: block;
  margin-top: 14px;
}

.record-input :deep(.el-textarea__inner) {
  font-family: var(--fang);
  font-size: 15.5px;
  line-height: 1.95;
  color: var(--ink-body);
  padding: 14px 16px;

  background: var(--field);
  box-shadow: 0 0 0 1px var(--rule) inset;
}

.record-input :deep(.el-textarea__inner::placeholder) {
  font-family: var(--fang);
  color: var(--ink-3);
}

.interim {
  display: flex;
  gap: 12px;
  margin-top: 12px;
  padding: 10px 14px;

  background: var(--paper-2);
  border-left: 2px solid var(--rule);
}

.interim-k {
  flex-shrink: 0;
  padding-top: 2px;
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--ink-3);
}

.interim-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.75;
  color: var(--ink-2);
}

.record-foot {
  display: flex;
  align-items: center;
  gap: 16px;

  margin-top: 18px;
  padding: 14px 0 18px;
  border-top: 1px solid var(--rule);
}

.record-tip {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--ink-3);
}

.record-buttons {
  display: flex;
  gap: 10px;
  flex-shrink: 0;
}

/* ---------- 右：转写台 ---------- */
.recorder {
  padding: 18px 20px 16px;
  position: sticky;
  top: 18px;
}

.recorder-state {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--rule);

  font-size: 11.5px;
  color: var(--ink-2);
}

.state-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--rule);
}

.state-live {
  background: var(--vermilion);
  animation: rec-pulse 1.6s ease-in-out infinite;
}

.state-paused {
  background: var(--ochre);
}

.state-text {
  letter-spacing: 0.04em;
}

.state-audio {
  margin-left: auto;
  font-size: 11px;
  color: var(--ink-3);
}

@keyframes rec-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }

  50% {
    opacity: 0.4;
    transform: scale(0.82);
  }
}

/* 计时是这个方块的唯一主角 */
.recorder-clock {
  margin: 20px 0 6px;
  font-size: 40px;
  line-height: 1;
  color: var(--ink);
  letter-spacing: 0.01em;
}

.recorder-hint {
  min-height: 34px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--ink-3);
}

.recorder-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 16px;
}

.recorder-actions .el-button {
  width: 100%;
  height: 38px;
  margin-left: 0;
}

.recorder-foot {
  display: flex;
  flex-direction: column;
  gap: 5px;

  margin-top: 18px;
  padding-top: 12px;
  border-top: 1px solid var(--rule-soft);

  font-size: 10.5px;
  color: var(--ink-3);
}

/* ---------- 结果纸 ---------- */
.result-sheet {
  margin-top: 18px;
  padding: 22px 30px 26px;
}

.result-head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding-bottom: 10px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--rule);
}

.result-head .sec-x {
  margin-left: auto;
}

@media (max-width: 1080px) {
  .record-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  /* 窄屏把转写台提到原文之前：开始录音是这一页的主操作 */
  .recorder {
    position: static;
    order: -1;
  }
}

@media (max-width: 640px) {
  .page {
    padding: 22px 14px 48px;
  }

  .record-main {
    padding: 16px 16px 0;
  }

  .record-foot {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }

  .record-buttons {
    flex-direction: column-reverse;
  }

  .record-buttons .el-button {
    width: 100%;
    margin-left: 0;
  }

  .recorder {
    padding: 16px;
  }

  .recorder-clock {
    font-size: 34px;
  }
}
</style>
