import { inflateSync } from 'node:zlib';
import { createHmac } from 'node:crypto';
import { TrtcProvider, VIDEO_TICKET_SECONDS } from './trtc-provider';
import { VideoService } from './video.service';

const decode = (sig: string) => JSON.parse(inflateSync(Buffer.from(sig.replace(/\*/g, '+').replace(/-/g, '/').replace(/_/g, '='), 'base64')).toString());
describe('video room credentials and revocation', () => {
  const env = { ...process.env };
  beforeEach(() => Object.assign(process.env, { TRTC_ENABLED: 'true', TRTC_SDK_APP_ID: '1400000001', TRTC_SDK_SECRET_KEY: 'test-key-not-a-real-credential', TRTC_PRIVATE_MAP_KEY_ENABLED: 'true', TRTC_API_SECRET_ID: 'test-api-id', TRTC_API_SECRET_KEY: 'test-api-key' }));
  afterEach(() => { for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]; Object.assign(process.env, env); jest.restoreAllMocks(); });
  it('requires real configuration and the room access protection switch', () => {
    const rtc = new TrtcProvider(); expect(rtc.ready).toBe(true);
    process.env.TRTC_PRIVATE_MAP_KEY_ENABLED = 'false'; expect(rtc.ready).toBe(false);
    expect(() => rtc.ticket(10, 'mm_1')).toThrow();
    process.env.TRTC_PRIVATE_MAP_KEY_ENABLED = 'true'; delete process.env.TRTC_API_SECRET_KEY; expect(rtc.ready).toBe(false);
  });
  it('signs short-lived credentials bound to this user, application and room', () => {
    const ticket = new TrtcProvider().ticket(71, 'mm_12_aabb');
    const decoded = decode(ticket.privateMapKey), buf = Buffer.from(decoded['TLS.userbuf'], 'base64');
    const len = buf.readUInt16BE(1), start = 3 + len;
    expect(buf.subarray(3, start).toString()).toBe(ticket.userId);
    expect(buf.readUInt32BE(start)).toBe(ticket.sdkAppId);
    expect(buf.readUInt32BE(start + 4)).toBe(71);
    expect(buf.readUInt32BE(start + 12)).toBe(255);
    expect(decoded['TLS.expire']).toBe(VIDEO_TICKET_SECONDS);
    const signed = `TLS.identifier:${ticket.userId}\nTLS.sdkappid:${ticket.sdkAppId}\nTLS.time:${decoded['TLS.time']}\nTLS.expire:${VIDEO_TICKET_SECONDS}\nTLS.userbuf:${decoded['TLS.userbuf']}\n`;
    expect(decoded['TLS.sig']).toBe(createHmac('sha256', process.env.TRTC_SDK_SECRET_KEY!).update(signed).digest('base64'));
    expect(decode(ticket.userSig)['TLS.identifier']).toBe(ticket.userId);
    expect(ticket.privateMapKey).not.toBe(new TrtcProvider().ticket(72, ticket.userId).privateMapKey);
    expect(JSON.stringify(ticket)).not.toContain(process.env.TRTC_SDK_SECRET_KEY);
  });
  it('removes exactly the requested RTC user and sanitizes provider failures', async () => {
    const fetcher = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ Response: { RequestId: 'request' } }) } as Response);
    await new TrtcProvider().removeUser(71, 'mm_12_aabb');
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://trtc.tencentcloudapi.com');
    expect(JSON.parse(String(init!.body))).toEqual({ SdkAppId: 1400000001, RoomId: 71, UserIds: ['mm_12_aabb'] });
    expect((init!.headers as Record<string,string>)['X-TC-Action']).toBe('RemoveUser');
    fetcher.mockResolvedValue({ ok: true, json: async () => ({ Response: { Error: { Code: 'AuthFailure', Message: 'secret test-api-key' } } }) } as Response);
    await expect(new TrtcProvider().removeUser(71, 'mm_12_aabb')).rejects.toThrow('视频会议移出失败：AuthFailure');
    fetcher.mockResolvedValue({ ok: true, json: async () => ({ Response: { Error: { Code: 'FailedOperation.RoomNotExist' } } }) } as Response);
    await expect(new TrtcProvider().removeUser(71, 'mm_12_aabb')).resolves.toBeUndefined();
  });
  it('retains revocation work when the provider fails, and retries until tickets expire', async () => {
    const session = { id: 'session', meetingId: 71, userId: 12, rtcUserId: 'mm_12', lastSeenAt: new Date(), ticketExpiresAt: new Date(Date.now() + 300000), endRequestedAt: new Date() };
    const db: any = { videoSession: { findMany: jest.fn(async () => [session]), update: jest.fn(async () => session), updateMany: jest.fn(), deleteMany: jest.fn() } };
    const rtc: any = { ready: true, removeUser: jest.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue(undefined) };
    const service = new VideoService(db, rtc);
    await service.sweep(); await service.sweep();
    expect(rtc.removeUser).toHaveBeenCalledTimes(2);
    expect(db.videoSession.update.mock.calls.some(([q]: any[]) => q.data.endedAt)).toBe(false);
    session.ticketExpiresAt = new Date(Date.now() - 20000); await service.sweep();
    expect(db.videoSession.update.mock.calls.some(([q]: any[]) => q.data.endedAt)).toBe(true);
  });
  it('does not let a view-only share or uninvited tenant administrator join live media', async () => {
    const meeting = { ownerId: 1, tenantId: 't', tenant: { type: 'COMPANY', status: 'ACTIVE' }, leaders: [], members: [], completionStatus: 'IN_PROGRESS' };
    const user = { isActive: true, memberships: [{ tenantId: 't', role: 'ADMIN' }] };
    const db: any = { meeting: { findUnique: jest.fn(async () => meeting) }, user: { findUnique: jest.fn(async () => user) } };
    expect(await new VideoService(db, {} as any).eligibility(71, 2)).toBe(null);
    meeting.members.push({} as never); expect(await new VideoService(db, {} as any).eligibility(71, 2)).toBe(meeting);
    user.memberships = []; expect(await new VideoService(db, {} as any).eligibility(71, 2)).toBe(null);
  });
});
