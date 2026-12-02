import { test } from 'node:test'
import assert from 'node:assert/strict'
import { indexedDB, IDBKeyRange } from 'fake-indexeddb'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { findRecordingDrafts, readRecordingBlob, deleteRecordingDraft, saveRecordingDraft } from '../src/utils/recordingDraft.ts'
globalThis.indexedDB = indexedDB
globalThis.IDBKeyRange = IDBKeyRange
globalThis.window = { setTimeout, clearTimeout }
globalThis.cancelAnimationFrame = () => {}
let instance
class Recorder {
  static isTypeSupported() { return true }
  constructor() { instance = this; this.mimeType = 'audio/webm'; this.state = 'inactive' }
  start() { this.state = 'recording' }
  pause() { this.state = 'paused' }
  resume() { this.state = 'recording' }
  stop() { this.state = 'inactive'; queueMicrotask(() => { this.chunk('tail'); this.onstop?.() }) }
  chunk(text) { this.ondataavailable?.({ data: new Blob([text], { type: 'audio/webm' }) }) }
}
globalThis.MediaRecorder = Recorder
const track = { stop() {}, onended: null }
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } } })
const raw = await readFile(new URL('../src/composables/useMediaRecorder.ts', import.meta.url), 'utf8')
const code = stripTypeScriptTypes(raw, { mode: 'transform' })
  .replace("from 'vue'", `from ${JSON.stringify(import.meta.resolve('vue'))}`)
  .replace(/import \{ uploadMeetingAudio \} from ['"][^'"]+['"];?/, 'const uploadMeetingAudio = (...args) => globalThis.__uploadAudio(...args);')
  .replace("from '../utils/recordingDraft'", `from ${JSON.stringify(new URL('../src/utils/recordingDraft.ts', import.meta.url).href)}`)
const { useMediaRecorder } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
const scope = { userId: 1, tenantId: 'tenant-a', meetingId: 40 }
const options = { scope: () => scope, content: () => '会议补充记录', duration: () => 12, onInterrupted() {} }

test('recording works without SpeechRecognition, persists final chunk and survives upload failure', async () => {
  const recorder = useMediaRecorder(options)
  assert.equal(await recorder.start(), true)
  instance.chunk('start-'); recorder.pause(); recorder.resume()
  const [a, b] = await Promise.all([recorder.finalize(), recorder.finalize()])
  assert.equal(await a.text(), 'start-tail'); assert.equal(a, b)
  const drafts = await findRecordingDrafts(scope)
  assert.equal(drafts.length, 1)
  assert.equal(await (await readRecordingBlob(drafts[0])).text(), 'start-tail')
  globalThis.__uploadAudio = async () => { throw new Error('offline') }
  await assert.rejects(recorder.upload(40), /offline/)
  assert.equal(recorder.hasPendingAudio(), true)
  const restored = useMediaRecorder(options)
  await restored.restore(drafts[0])
  assert.equal(restored.hasPendingAudio(), true)
  globalThis.__uploadAudio = async (id, blob, seconds) => { assert.equal(id, 40); assert.equal(await blob.text(), 'start-tail'); assert.equal(seconds, 12) }
  await restored.upload(40)
  assert.equal((await findRecordingDrafts(scope)).length, 0)
  assert.equal(restored.hasPendingAudio(), false)
})

test('recovery is separated by account, space, meeting and capture session', async () => {
  const draft = { ...scope, id: 'scope-test', content: '', durationSec: 1, mimeType: 'audio/webm', updatedAt: 1 }
  await saveRecordingDraft(draft, { index: 0, blob: new Blob(['first']) })
  await saveRecordingDraft({ ...draft, id: 'second' }, { index: 0, blob: new Blob(['second']) })
  for (const other of [{ ...scope, userId: 2 }, { ...scope, tenantId: 'tenant-b' }, { ...scope, meetingId: 41 }]) assert.deepEqual(await findRecordingDrafts(other), [])
  await assert.rejects(useMediaRecorder({ ...options, scope: () => ({ ...scope, userId: 2 }) }).restore(draft), /不属于/)
  await deleteRecordingDraft('scope-test')
  const remaining = await findRecordingDrafts(scope)
  assert.equal(remaining.length, 1)
  assert.equal(await (await readRecordingBlob(remaining[0])).text(), 'second')
  await deleteRecordingDraft('second')
})

test('online recording rejects absent shared audio and releases display capture', async () => {
  const video = { stopped:false, stop(){this.stopped=true}, onended:null }
  globalThis.AudioContext = class {}
  navigator.mediaDevices.getDisplayMedia = async () => ({getTracks:()=>[video],getAudioTracks:()=>[]})
  const capture = useMediaRecorder(options)
  assert.equal(await capture.start('online'),false)
  assert.match(capture.captureError.value,/没有取得会议音轨/)
  assert.equal(video.stopped,true)
})

test('online recording mixes both inputs and releases every source on stop or denied microphone', async () => {
  const makeTrack = kind => ({kind,readyState:'live',stopped:false,onended:null,stop(){this.stopped=true;this.readyState='ended'}})
  class Stream { constructor(tracks){this.tracks=tracks} getTracks(){return this.tracks} getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio')} }
  globalThis.MediaStream = Stream
  const inputs = [makeTrack('video'),makeTrack('audio'),makeTrack('audio')]
  let connections = 0
  let closed = false
  globalThis.AudioContext = class {
    async resume(){} async close(){closed=true}
    createMediaStreamDestination(){return{stream:new Stream([makeTrack('audio')])}}
    createGain(){return{gain:{value:1},connect(){connections++;return this}}}
    createMediaStreamSource(){return{connect(node){return node}}}
    createAnalyser(){return{fftSize:256,getByteTimeDomainData(array){array.fill(140)}}}
  }
  globalThis.requestAnimationFrame = () => 1
  navigator.mediaDevices.getDisplayMedia = async constraints => {assert.equal(constraints.audio,true);return new Stream(inputs.slice(0,2))}
  navigator.mediaDevices.getUserMedia = async()=>new Stream([inputs[2]])
  const capture = useMediaRecorder(options)
  assert.equal(await capture.start('online'),true)
  assert.equal(connections,2)
  assert.ok(capture.audioLevel.value>0);assert.ok(capture.meetingAudioLevel.value>0)
  instance.chunk('mixed');await capture.stop()
  assert.ok(inputs.every(t=>t.stopped));assert.equal(closed,true)
  await capture.clearPending()
  const denied = [makeTrack('video'),makeTrack('audio')]
  navigator.mediaDevices.getDisplayMedia = async()=>new Stream(denied)
  navigator.mediaDevices.getUserMedia = async()=>{throw Object.assign(new Error('denied'),{name:'NotAllowedError'})}
  const failed = useMediaRecorder(options)
  assert.equal(await failed.start('online'),false)
  assert.ok(denied.every(t=>t.stopped));assert.match(failed.captureError.value,/授权/)
})

test('leaving while microphone permission is pending releases late tracks without starting a recorder', async () => {
  let grant, stopped = false
  const previous = instance
  navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { grant = resolve })
  const capture = useMediaRecorder(options)
  const starting = capture.start()
  await capture.dispose()
  grant({ getTracks: () => [{ stop() { stopped = true } }], getAudioTracks: () => [] })
  assert.equal(await starting, false)
  assert.equal(stopped, true); assert.equal(instance, previous)
  assert.equal(capture.isAudioRecording.value, false)
  assert.equal(await capture.start(), false)
})

test('leaving while screen permission is pending never requests the microphone', async () => {
  let grant, stopped = false, microphoneRequested = false
  navigator.mediaDevices.getDisplayMedia = () => new Promise(resolve => { grant = resolve })
  navigator.mediaDevices.getUserMedia = async () => { microphoneRequested = true; throw Error('unexpected') }
  const capture = useMediaRecorder(options)
  const starting = capture.start('online')
  await capture.dispose()
  grant({ getTracks: () => [{ stop() { stopped = true } }], getAudioTracks: () => [] })
  assert.equal(await starting, false)
  assert.equal(stopped, true); assert.equal(microphoneRequested, false)
})

test('duplicate starts do not open a second microphone; cancelling releases the eventual grant', async () => {
  let grant, calls = 0, stopped = false
  navigator.mediaDevices.getUserMedia = () => { calls++; return new Promise(resolve => { grant = resolve }) }
  const capture = useMediaRecorder(options)
  const starting = capture.start()
  assert.equal(await capture.start(), false)
  await capture.stop()
  grant({ getTracks: () => [{ stop() { stopped = true } }], getAudioTracks: () => [] })
  assert.equal(await starting, false); assert.equal(calls, 1); assert.equal(stopped, true)
})

test('clearing a draft cannot be undone by a delayed checkpoint', async () => {
  const draft = { ...scope, id: 'checkpoint-race', content: '', durationSec: 1, mimeType: 'audio/webm', updatedAt: 1 }
  await saveRecordingDraft(draft, { index: 0, blob: new Blob(['audio']) })
  const capture = useMediaRecorder(options)
  await capture.restore(draft)
  const clearing = capture.clearPending()
  capture.checkpoint()
  await clearing
  assert.deepEqual(await findRecordingDrafts(scope), [])
})
