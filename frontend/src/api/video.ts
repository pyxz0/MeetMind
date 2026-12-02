import api from './http'
export interface VideoStatus { eligible: boolean; ready: boolean; message: string; maxParticipants: number }
export interface VideoTicket { sessionId: string; sdkAppId: number; roomId: number; userId: string; userSig: string; privateMapKey: string }
export interface VideoParticipant { rtcUserId: string; name: string }
const base = (id: number) => `/meetings/${id}/video`
export const videoStatus = async (id: number) => (await api.get<VideoStatus>(`${base(id)}/status`)).data
export const joinVideo = async (id: number) => (await api.post<VideoTicket>(`${base(id)}/join`)).data
export const heartbeatVideo = async (id: number, session: string) => (await api.post<{ participants: VideoParticipant[] }>(`${base(id)}/sessions/${session}/heartbeat`, {}, { timeout: 10000 })).data
export const leaveVideo = async (id: number, session: string) => (await api.post(`${base(id)}/sessions/${session}/leave`, {}, { timeout: 10000 })).data
