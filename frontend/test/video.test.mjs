import { test } from 'node:test'
import assert from 'node:assert/strict'
import { VideoConnection, videoError } from '../src/utils/videoConnection.ts'

const fixture = () => {
  const calls = [], tracks = []
  const rtc = { getAudioTrack: () => tracks[0], getVideoTrack: () => tracks[1],
    stopLocalAudio: async () => calls.push('audio'), stopLocalVideo: async () => calls.push('camera'),
    stopScreenShare: async () => calls.push('screen'), exitRoom: async () => calls.push('exit'), destroy: () => calls.push('destroy') }
  return { rtc, calls, tracks }
}
test('leaving releases camera, microphone and sharing even if an SDK stop fails', async () => {
  const {rtc,calls,tracks} = fixture(); let stopped = 0
  tracks.push({stop(){stopped++}},{stop(){stopped++}})
  rtc.stopScreenShare = () => { throw Error('already stopped') }
  const connection = new VideoConnection(rtc)
  await connection.close(); await connection.close()
  assert.ok(stopped >= 2); assert.deepEqual(calls,['camera','audio','exit','destroy'])
  await assert.rejects(connection.run(async()=>{}),{name:'AbortError'})
})
test('late device permission after leaving cannot retain active tracks', async () => {
  const {rtc,calls,tracks} = fixture(); let grant, stopped = false
  const connection = new VideoConnection(rtc)
  const starting = connection.run(()=>new Promise(resolve=>{grant=()=>{tracks.push({stop(){stopped=true}});resolve()}}))
  const rejected = assert.rejects(starting,{name:'AbortError'})
  const closing = connection.close()
  grant(); await rejected; await closing
  assert.equal(stopped,true); assert.equal(calls.at(-1),'destroy')
})
test('device errors show an actionable message without exposing provider detail', () => {
  assert.match(videoError({name:'NotAllowedError'}),/权限/)
  assert.match(videoError({name:'RtcError',originError:{name:'NotAllowedError'}}),/权限/)
  assert.match(videoError({name:'RtcError',extraCode:5302}),/权限/)
  assert.match(videoError({name:'NotFoundError'}),/没有找到/)
  assert.equal(videoError({message:'sensitive provider secret'}).includes('sensitive'),false)
  assert.equal(videoError({name:'AbortError'}),'')
})
