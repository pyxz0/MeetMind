import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from '../common/prisma.service';
import { AsrService } from '../asr/asr.service';
import type { AuthenticatedUser } from '../auth/auth.decorators';
import { assertCanListenAudio, assertCanWrite } from '../meetings/meetings.access';
import { PLATFORM_PROVIDER } from './platform-core.module';
import type { MeetingPlatformProvider } from './platform-provider';
import { downloadPlatformFile } from './platform-download';

export class SyncReviewRequired extends Error {}

@Injectable()
export class PlatformSyncService {
  private readonly running = new Map<number, Promise<void>>();
  constructor(private readonly prisma: PrismaService, private readonly asr: AsrService,
    @Inject(PLATFORM_PROVIDER) private readonly platform: MeetingPlatformProvider) {}

  async actor(meetingId: number, userId?: number): Promise<AuthenticatedUser> {
    const meeting = await this.prisma.meeting.findUniqueOrThrow({ where: { id: meetingId } });
    const user = await this.prisma.user.findUnique({ where: { id: userId ?? meeting.ownerId }, include: { memberships: { include: { tenant: true } } } });
    if (!user?.isActive) throw new BadRequestException('会议负责人账号不可用');
    const memberships = user.memberships.filter(m => m.tenant.status === 'ACTIVE').map(m => ({ tenantId: m.tenantId, role: m.role, type: m.tenant.type }));
    const member = memberships.find(m => m.tenantId === meeting.tenantId);
    const actor: AuthenticatedUser = { id: user.id, name: user.name, phone: user.phone, role: user.role, isActive: true,
      activeTenantId: meeting.tenantId, tenantRole: member?.role ?? null, tenantType: member?.type ?? 'PERSONAL', memberships };
    await this.assertAvailable(meetingId, actor);
    return actor;
  }

  async assertAvailable(meetingId: number, actor: AuthenticatedUser) {
    const access = await assertCanWrite(this.prisma, actor, meetingId);
    await assertCanListenAudio(this.prisma, actor, meetingId);
    const meeting = await this.prisma.meeting.findUniqueOrThrow({ where: { id: meetingId } });
    if (this.platform.name !== 'tencent' || !this.platform.enabled) throw new BadRequestException('腾讯会议同步尚未配置，请先手动导入会议资料');
    if (access.tenantId !== process.env.TENCENT_MEETING_TENANT_ID?.trim()) throw new BadRequestException('当前企业尚未绑定腾讯会议应用，请手动导入资料');
    if (meeting.sourcePlatform !== this.platform.name || !meeting.externalId) throw new BadRequestException('这场会议尚未通过平台关联，请手动导入资料');
    return meeting;
  }

  async sync(meetingId: number, userId?: number) {
    const current = this.running.get(meetingId);
    if (current) return current;
    const pending = this.run(meetingId, userId);
    this.running.set(meetingId, pending);
    try { await pending; } finally { if (this.running.get(meetingId) === pending) this.running.delete(meetingId); }
  }

  private async run(meetingId: number, userId?: number) {
    const actor = await this.actor(meetingId, userId);
    const meeting = await this.assertAvailable(meetingId, actor);
    const recordings = await this.platform.listRecordings(meeting.externalId!, meeting.scheduledAt ?? meeting.createdAt);
    if (!recordings.length) throw new SyncReviewRequired('平台尚无可下载资料，请在云录制完成后再次同步，或手动导入');
    if (recordings.length > 20) throw new SyncReviewRequired('平台资料超过单次 20 份上限，请分批手动导入');
    const jobs: number[] = [];
    let totalBytes = 0;
    for (const [index, record] of recordings.entries()) {
      // Keys contain only a hash: do not leak provider identifiers or signed URLs through task APIs.
      const sourceKey = `platform:tencent:${createHash('sha256').update(record.externalId).digest('hex')}`;
      let job = await this.prisma.asrJob.findUnique({ where: { meetingId_sourceKey: { meetingId, sourceKey } } });
      if (!job) {
        await this.actor(meetingId, actor.id);
        const source = this.platform.getRecording ? await this.platform.getRecording(meeting.externalId!, record) : record;
        const candidates = [
          ...(source.transcriptUrl ? [{ url: source.transcriptUrl, format: source.transcriptFormat ?? 'txt', limit: 10 * 1024 * 1024 }] : []),
          ...(source.downloadUrl && source.size <= 300 * 1024 * 1024 ? [{ url: source.downloadUrl, format: source.format ?? 'mp4', limit: 300 * 1024 * 1024 }] : []),
        ];
        if (!candidates.length) throw new SyncReviewRequired('平台未提供可导入资料，请检查下载权限和 300MB 文件上限，或手动导入');
        for (const candidate of candidates) {
          let file: Awaited<ReturnType<typeof downloadPlatformFile>> | undefined;
          try {
            file = await downloadPlatformFile(candidate.url, candidate.format, Math.min(candidate.limit, 600 * 1024 * 1024 - totalBytes));
            const result = await this.asr.createFromUpload(actor, { ...file, originalname: `腾讯会议-${index + 1}.${candidate.format}` }, meetingId, { sourceKey, requireReal: true });
            job = await this.prisma.asrJob.findUniqueOrThrow({ where: { id: result.id } });
            break;
          } catch (error) {
            if (file) await unlink(join(process.cwd(), file.storedPath)).catch(() => undefined);
            if ((error as {code?: string}).code === 'P2002') {
              job = await this.prisma.asrJob.findUniqueOrThrow({ where: { meetingId_sourceKey: { meetingId, sourceKey } } });
              break;
            }
            if (candidate === candidates[candidates.length - 1]) throw error;
          }
        }
      } else if (job.status === 'FAILED') {
        await this.asr.retryProcessing(job.id, actor);
      }
      if (!job) throw new SyncReviewRequired('平台资料导入未完成，请重新同步');
      totalBytes += job.sizeBytes;
      if (totalBytes > 600 * 1024 * 1024) throw new SyncReviewRequired('资料总量超过单次 600MB 上限，已导入部分保留在会议资料中');
      jobs.push(job.id);
    }
    await this.waitForJobs(jobs);
    const result = await this.asr.processImportedSources(meetingId, jobs, await this.actor(meetingId, actor.id));
    await this.waitForJobs([result.id]);
  }

  private async waitForJobs(ids: number[]) {
    const deadline = Date.now() + 35 * 60 * 1000;
    while (Date.now() < deadline) {
      const jobs = await this.prisma.asrJob.findMany({ where: { id: { in: ids } } });
      if (jobs.length !== ids.length) throw new SyncReviewRequired('部分资料已删除，请核对会议资料后重新同步');
      if (jobs.some(j => j.status === 'FAILED')) throw new SyncReviewRequired('资料已保存，部分转写或纪要整理未完成，请在会议资料中查看原因并重试');
      if (jobs.every(j => j.status === 'SUCCEEDED')) return;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    throw new SyncReviewRequired('资料处理耗时较长，请稍后查看会议资料或重新同步');
  }
}
