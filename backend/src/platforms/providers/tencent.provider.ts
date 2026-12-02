import { Injectable } from '@nestjs/common';
import axios, { type AxiosInstance } from 'axios';
import { buildAuthHeaders } from '../tencent-signature';
import { TencentTicketService } from '../tencent-ticket.service';
import type { CreatePlatformMeetingInput, MeetingPlatformProvider, PlatformMeeting, PlatformRecording } from '../platform-provider';

const asText = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
type Envelope = Record<string, any>;

/** Enterprise application API; wire formats follow Tencent's server API documentation. */
@Injectable()
export class TencentPlatformProvider implements MeetingPlatformProvider {
  constructor(private readonly tickets: TencentTicketService) {}
  readonly name = 'tencent';
  private readonly http: AxiosInstance = axios.create({ baseURL: 'https://api.meeting.qq.com', timeout: 15_000, maxContentLength: 10 * 1024 * 1024 });
  private readonly appId = process.env.TENCENT_MEETING_APP_ID?.trim() ?? '';
  private readonly sdkId = process.env.TENCENT_MEETING_SDK_ID?.trim();
  private readonly secretId = process.env.TENCENT_MEETING_SECRET_ID?.trim() ?? '';
  private readonly secretKey = process.env.TENCENT_MEETING_SECRET_KEY?.trim() ?? '';
  private readonly hostUserId = process.env.TENCENT_MEETING_USER_ID?.trim() ?? '';
  get enabled() { return Boolean(this.appId && this.secretId && this.secretKey && this.hostUserId); }

  async createMeeting(input: CreatePlatformMeetingInput): Promise<PlatformMeeting> {
    const data = await this.request('POST', '/v1/meetings', {
      userid: input.hostUserId ?? this.hostUserId, instanceid: 1, subject: input.title, type: 0,
      start_time: String(Math.floor(input.startAt.getTime() / 1000)), end_time: String(Math.floor(input.endAt.getTime() / 1000)),
      settings: { auto_record_type: 'cloud' },
    });
    const item = data.meeting_info_list?.[0];
    if (!item?.meeting_id) throw new Error('腾讯会议未返回会议信息，请检查应用权限');
    return this.mapMeeting(item, input);
  }

  async getMeeting(externalId: string): Promise<PlatformMeeting | null> {
    const data = await this.request('GET', `/v1/meetings/${encodeURIComponent(externalId)}?userid=${encodeURIComponent(this.hostUserId)}&instanceid=1`);
    const item = data.meeting_info_list?.[0];
    return item ? this.mapMeeting(item) : null;
  }

  async cancelMeeting(externalId: string) {
    await this.request('POST', `/v1/meetings/${encodeURIComponent(externalId)}/cancel`, {
      userid: this.hostUserId, instanceid: 1, reason_code: 1, reason_detail: '在 MeetMind 中取消了这场会议',
    });
  }

  async listRecordings(externalId: string, startAt?: Date): Promise<PlatformRecording[]> {
    // The API requires a window of at most 31 days, even when meeting_id is supplied.
    const center = startAt?.getTime() ?? Date.now();
    const start = Math.floor((center - 15 * 86400000) / 1000);
    const end = Math.floor((center + 15 * 86400000) / 1000);
    const files = new Map<string, PlatformRecording>();
    for (let page = 1; page <= 100; page++) {
      const query = new URLSearchParams({ operator_id: this.hostUserId, operator_id_type: '1', meeting_id: externalId,
        start_time: String(start), end_time: String(end), page_size: '20', page: String(page), query_record_type: '0' });
      const data = await this.request('GET', `/v1/records?${query}`);
      for (const meeting of data.record_meetings ?? []) {
        if (asText(meeting.meeting_id) !== externalId) continue;
        if (meeting.state !== 3) throw new Error('平台录制仍在处理中，请稍后同步');
        for (const file of meeting.record_files ?? []) {
          const id = asText(file.record_file_id);
          if (!id) throw new Error('平台返回的录制文件标识无效');
          files.set(id, { externalId: id, downloadUrl: '', size: Number(file.record_size) || 0,
            startAt: file.record_start_time ? new Date(Number(file.record_start_time)) : undefined,
            durationSec: file.record_end_time && file.record_start_time ? Math.max(0, (Number(file.record_end_time) - Number(file.record_start_time)) / 1000) : undefined });
        }
      }
      if (page >= Number(data.total_page ?? 1)) return [...files.values()].sort((a,b) => (a.startAt?.getTime() ?? 0) - (b.startAt?.getTime() ?? 0) || a.externalId.localeCompare(b.externalId));
    }
    throw new Error('平台资料页数超过处理上限，请分批手动导入');
  }

  async getRecording(externalId: string, recording: PlatformRecording): Promise<PlatformRecording> {
    const ticket = await this.tickets.get(() => this.request('POST', '/v1/app/sts-token', { operator_id: this.hostUserId, operator_id_type: 1, valid_time: 6 }));
    const query = new URLSearchParams({ operator_id: this.hostUserId, operator_id_type: '1' });
    const data = await this.request('GET', `/v1/addresses/${encodeURIComponent(recording.externalId)}?${query}`, undefined, ticket);
    if (asText(data.meeting_id) !== externalId || asText(data.record_file_id) !== recording.externalId) throw new Error('平台返回了不属于当前会议的资料，已停止导入');
    // meeting_summary contains original transcripts, not ai_minutes / AI summaries.
    const transcript = (Array.isArray(data.meeting_summary) ? data.meeting_summary : [])
      .find((item: Envelope) => ['txt', 'docx', 'srt', 'vtt'].includes(asText(item.file_type).toLowerCase()) && item.download_address);
    return { ...recording, downloadUrl: asText(data.audio_address || data.download_address),
      format: asText(data.audio_address ? data.audio_address_file_type : data.download_address_file_type) || 'mp4',
      transcriptUrl: transcript ? asText(transcript.download_address) : undefined, transcriptFormat: transcript ? asText(transcript.file_type).toLowerCase() : undefined };
  }

  private mapMeeting(item: Envelope, fallback?: CreatePlatformMeetingInput): PlatformMeeting {
    const startAt = item.start_time ? new Date(Number(item.start_time) * 1000) : fallback?.startAt;
    const endAt = item.end_time ? new Date(Number(item.end_time) * 1000) : fallback?.endAt;
    if (!startAt || !endAt || !Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime())) throw new Error('腾讯会议返回的会议时间无效');
    return { externalId: asText(item.meeting_id), code: asText(item.meeting_code), joinUrl: asText(item.join_url),
      title: asText(item.subject) || fallback?.title || '腾讯会议', startAt, endAt, hostUserId: asText(item.userid) || this.hostUserId };
  }

  private async request(method: 'GET' | 'POST', uri: string, body?: Record<string, unknown>, ticket?: string): Promise<Envelope> {
    const payload = body ? JSON.stringify(body) : '';
    const headers = buildAuthHeaders({ secretId: this.secretId, secretKey: this.secretKey, appId: this.appId, sdkId: this.sdkId, method, uri, body: payload });
    headers['X-TC-Registered'] = '1';
    const token = ticket;
    if (token) headers['STS-Token'] = token;
    try {
      const response = await this.http.request<Envelope>({ method, url: uri, headers, data: payload || undefined });
      const code = response.data?.error_info?.error_code;
      if (code) throw new Error(`腾讯会议接口错误 ${code}`);
      return response.data;
    } catch (error) {
      // Never persist signed requests, temporary download URLs or response bodies.
      if (axios.isAxiosError(error)) throw new Error(`腾讯会议接口错误 ${error.response?.data?.error_info?.error_code ?? error.response?.status ?? 'NETWORK'}`);
      throw error;
    }
  }
}
