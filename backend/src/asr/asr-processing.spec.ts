import { AsrService } from './asr.service';

function fixture() {
  const job: any = { id: 7, meetingId: 12, tenantId: 'company-a', userId: 2, provider: 'tencent', autoGenerate: true,
    status: 'PENDING', sourceAudio: 'uploads/original.webm', storedPath: 'uploads/asr/copy.flac', filename: '录音.flac', transcript: '会议决定下周验收。', baseContent: '', generationId: null, createdAt: new Date() };
  const meeting: any = { id: 12, tenantId: 'company-a', ownerId: 2, audioOpen: true, leaders: [], audioUrl: job.sourceAudio, content: '', tenant: { type: 'COMPANY', status: 'ACTIVE' } };
  const user: any = { id: 2, name: '测试', phone: '100', role: 'USER', isActive: true, memberships: [{ tenantId: 'company-a', role: 'MEMBER', tenant: meeting.tenant }] };
  const db: any = {
    asrJob: { findUnique: jest.fn(async () => ({ ...job })), update: jest.fn(async ({ data }) => Object.assign(job, data)), updateMany: jest.fn(async ({ where, data }) => {
      if (where.status && where.status !== job.status) return { count: 0 };
      Object.assign(job, data); return { count: 1 };
    }) },
    user: { findUnique: jest.fn(async () => user) },
    meeting: { findUnique: jest.fn(async () => meeting), findUniqueOrThrow: jest.fn(async () => meeting) },
    meetingNotice: { create: jest.fn(async () => ({})) },
    $transaction: async (fn: any) => fn(db),
  };
  const ai: any = { startGeneration: jest.fn(async () => ({ id: 33 })), getGenerationStatus: jest.fn(async () => ({ id: 33, status: 'SUCCEEDED', error: null })) };
  const previous = process.env.ASR_PROVIDER; process.env.ASR_PROVIDER = 'mock';
  const service = new AsrService(db, {} as any, ai);
  if (previous === undefined) delete process.env.ASR_PROVIDER; else process.env.ASR_PROVIDER = previous;
  Object.assign(service, { provider: { name: 'tencent' } });
  return { service: service as any, job, meeting, user, db, ai };
}

describe('recording processing', () => {
  it('rejects an unavailable environment before creating a processing job or copying audio', async () => {
    const { service, db } = fixture();
    db.asrJob.findUnique.mockResolvedValue(null);
    service.getReadiness = jest.fn(async () => ({ ready: false, message: '录音格式处理服务暂不可用' }));
    const actor = { id: 2, role: 'USER', activeTenantId: 'company-a', memberships: [{ tenantId: 'company-a', role: 'MEMBER', type: 'COMPANY' }] };
    await expect(service.processRecording(12, actor)).rejects.toThrow('录音格式处理服务暂不可用');
    expect(db.asrJob.update).not.toHaveBeenCalled();
  });
  it('uses the original meeting and tenant, retains transcript and writes one in-app notice', async () => {
    const { service, job, db, ai } = fixture();
    await service.run(job.id);
    expect(ai.startGeneration).toHaveBeenCalledWith(job.transcript, expect.objectContaining({ id: 2, activeTenantId: 'company-a' }), 'company-a', 12, { content: '', audioUrl: 'uploads/original.webm' });
    expect(job.status).toBe('SUCCEEDED'); expect(job.generationId).toBe(33);
    expect(db.meetingNotice.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tenantId: 'company-a', meetingId: 12, userId: 2, emailedAt: expect.any(Date) }) });
  });
  it('stops when membership was revoked while transcribing', async () => {
    const { service, job, user, ai } = fixture(); user.memberships = [];
    await service.run(job.id);
    expect(job.status).toBe('FAILED'); expect(ai.startGeneration).not.toHaveBeenCalled(); expect(job.transcript).toBeTruthy();
  });
  it('does not overwrite newer human source content', async () => {
    const { service, job, meeting, ai } = fixture(); meeting.content = '人工已修改';
    await service.run(job.id);
    expect(job.status).toBe('FAILED'); expect(job.error).toContain('原文已被修改'); expect(ai.startGeneration).not.toHaveBeenCalled();
  });
  it('reuses a successful generation after interruption instead of invoking the model twice', async () => {
    const { service, job, ai } = fixture(); job.generationId = 33;
    await service.run(job.id);
    expect(job.status).toBe('SUCCEEDED'); expect(ai.startGeneration).not.toHaveBeenCalled();
  });
  it('keeps complete long transcripts without silently truncating them', async () => {
    const { service, job, ai } = fixture(); job.transcript = '字'.repeat(10001);
    await service.run(job.id);
    expect(job.status).toBe('FAILED'); expect(job.transcript.length).toBe(10001); expect(ai.startGeneration).not.toHaveBeenCalled();
  });
  it('never generates a real meeting from mock speech data', async () => {
    const { service, job, ai } = fixture(); job.provider = 'mock';
    await service.run(job.id);
    expect(job.status).toBe('FAILED'); expect(ai.startGeneration).not.toHaveBeenCalled();
  });
  it('can finish saved real transcription even when the ASR provider is unavailable', async () => {
    const { service, job, ai } = fixture();
    service.provider = { name: 'mock', submit: jest.fn() };
    await service.run(job.id);
    expect(job.status).toBe('SUCCEEDED');
    expect(ai.startGeneration).toHaveBeenCalledTimes(1);
    expect(service.provider.submit).not.toHaveBeenCalled();
  });
  const actor = { id: 2, role: 'USER', activeTenantId: 'company-a', memberships: [{ tenantId: 'company-a', role: 'MEMBER', type: 'COMPANY' }] };
  it('checks readiness before retrying speech and preserves the failed task if unavailable', async () => {
    const { service, job, db } = fixture();
    Object.assign(job, { status: 'FAILED', transcript: null, error: 'network error' });
    service.getReadiness = jest.fn(async () => ({ ready: false, message: '录音格式处理服务暂不可用' }));
    service.run = jest.fn();
    await expect(service.retryProcessing(job.id, actor)).rejects.toThrow('录音格式处理服务暂不可用');
    expect(db.asrJob.updateMany).not.toHaveBeenCalled();
    expect(service.run).not.toHaveBeenCalled();
    expect(job.status).toBe('FAILED');
  });
  it('claims a generation retry once and retains existing transcription without checking ASR', async () => {
    const { service, job } = fixture();
    Object.assign(job, { status: 'FAILED', error: 'AI temporarily unavailable' });
    const transcript = job.transcript;
    service.getReadiness = jest.fn();
    service.run = jest.fn();
    await Promise.all([service.retryProcessing(job.id, actor), service.retryProcessing(job.id, actor)]);
    expect(service.run).toHaveBeenCalledTimes(1);
    expect(service.getReadiness).not.toHaveBeenCalled();
    expect(job.transcript).toBe(transcript);
    expect(job.status).toBe('PENDING');
  });
  it('refuses unchanged retries when human review is needed', async () => {
    const { service, job, db } = fixture();
    Object.assign(job, { status: 'FAILED', error: '转写超过当前纪要的 10000 字上限' });
    await expect(service.retryProcessing(job.id, actor)).rejects.toThrow('精简');
    expect(db.asrJob.updateMany).not.toHaveBeenCalled();
  });
  it('returns actionable errors without disclosing cloud response details', async () => {
    const { service, job } = fixture();
    Object.assign(job, { status: 'FAILED', transcript: null, error: '腾讯云 ASR CreateRecTask 失败：FailedOperation.UserNotRegistered User is unopened! [appid: private-account]' });
    const result = await service.findOne(job.id, actor);
    expect(result.failure).toMatchObject({ code: 'SERVICE_NOT_ENABLED', action: 'configure' });
    expect(result.error).toContain('无需重新上传');
    expect(JSON.stringify(result)).not.toContain('private-account');
    expect(job.error).toContain('private-account');
  });
});
