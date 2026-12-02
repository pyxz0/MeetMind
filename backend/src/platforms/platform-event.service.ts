import { BadRequestException, Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../common/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.decorators';
import { assertCanRead } from '../meetings/meetings.access';
import { PLATFORM_PROVIDER } from './platform-core.module';
import type { MeetingPlatformProvider } from './platform-provider';
import { PlatformSyncService, SyncReviewRequired } from './platform-sync.service';

@Injectable()
export class PlatformEventService implements OnModuleInit {
  private readonly logger = new Logger(PlatformEventService.name);
  constructor(private readonly prisma: PrismaService, private readonly syncer: PlatformSyncService,
    @Inject(PLATFORM_PROVIDER) private readonly platform: MeetingPlatformProvider) {}

  async onModuleInit() {
    // The deployment runs one worker. Never leave an interrupted import appearing active.
    await this.prisma.platformEvent.updateMany({ where: { status: 'PROCESSING' }, data: { status: 'FAILED', error: '服务重启，同步已中断，请重新同步', processedAt: new Date() } });
    const pending = await this.prisma.platformEvent.findMany({ where: { status: 'RECEIVED' }, select: { id: true }, take: 100 });
    for (const event of pending) this.start(event.id);
  }

  async ingest(input: { platform: string; eventType: string; externalEventId: string; payload: unknown }) {
    try {
      const created = await this.prisma.platformEvent.create({ data: { ...input, payload: input.payload as object }, select: { id: true } });
      this.start(created.id);
      return { id: created.id, duplicated: false };
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') return { id: 0, duplicated: true };
      throw error;
    }
  }

  async status(meetingId: number, user: AuthenticatedUser) {
    const access = await assertCanRead(this.prisma, user, meetingId);
    const meeting = await this.prisma.meeting.findUniqueOrThrow({ where: { id: meetingId } });
    const bound = access.tenantId === process.env.TENCENT_MEETING_TENANT_ID?.trim();
    const linked = meeting.sourcePlatform === 'tencent' && Boolean(meeting.externalId);
    const enabled = this.platform.name === 'tencent' && this.platform.enabled && bound && linked;
    const event = await this.prisma.platformEvent.findFirst({ where: { meetingId, eventType: { in: ['manual.sync', 'meeting.end', 'recording.completed'] } }, orderBy: { id: 'desc' }, select: { id: true, status: true, error: true, receivedAt: true, processedAt: true } });
    return { enabled, canSync: enabled && access.capabilities.canEdit && access.capabilities.canListenAudio,
      message: !linked ? '此会议仅保存了入会链接，请手动上传平台导出的录音或逐字稿' : !enabled ? '当前企业尚未完成腾讯会议同步配置，可先手动上传资料' : '优先导入逐字稿；无逐字稿时转写录音，并自动整理为纪要草稿',
      event: event ? { ...event, error: event.status === 'NEEDS_REVIEW' ? event.error : event.status === 'FAILED' ? '同步未完成，请检查平台授权后重试，已导入资料仍保留' : null } : null };
  }

  async syncNow(meetingId: number, user: AuthenticatedUser) {
    const meeting = await this.syncer.assertAvailable(meetingId, user);
    const event = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${meetingId}::bigint)`;
      const current = await tx.platformEvent.findFirst({ where: { meetingId, status: { in: ['RECEIVED', 'PROCESSING'] }, eventType: { in: ['manual.sync', 'meeting.end', 'recording.completed'] } }, orderBy: { id: 'desc' } });
      return current ?? tx.platformEvent.create({ data: { platform: 'tencent', eventType: 'manual.sync', externalEventId: randomUUID(), meetingId,
        payload: { meeting_id: meeting.externalId, userId: user.id } } });
    });
    this.start(event.id);
    return this.status(meetingId, user);
  }

  async process(id: number) {
    const claim = await this.prisma.platformEvent.updateMany({ where: { id, status: 'RECEIVED' }, data: { status: 'PROCESSING' } });
    if (!claim.count) return;
    const event = await this.prisma.platformEvent.findUniqueOrThrow({ where: { id } });
    try {
      const payload = event.payload as Record<string, unknown>;
      if (event.platform !== 'tencent') throw new SyncReviewRequired('事件来源不受支持');
      let meetingId = await this.findMeetingId(payload);
      if (['meeting.created', 'meeting.updated'].includes(event.eventType)) meetingId = await this.upsertMeeting(payload, meetingId);
      if (!meetingId) {
        await this.finish(id, 'NEEDS_REVIEW', null, '未找到当前绑定企业内的会议，请检查平台关联');
        return;
      }
      await this.prisma.platformEvent.update({ where: { id }, data: { meetingId } });
      if (['manual.sync', 'meeting.end', 'recording.completed'].includes(event.eventType)) {
        await this.syncer.sync(meetingId, event.eventType === 'manual.sync' ? Number(payload.userId) : undefined);
      } else if (event.eventType === 'meeting.canceled') {
        await this.prisma.meeting.update({ where: { id: meetingId }, data: { completionStatus: 'CANCELLED' } });
      } else if (!['meeting.created', 'meeting.updated'].includes(event.eventType)) {
        await this.finish(id, 'IGNORED', meetingId); return;
      }
      await this.finish(id, 'PROCESSED', meetingId);
    } catch (error) {
      const message = error instanceof Error ? error.message : '同步失败';
      this.logger.warn(`平台事件 ${id} 处理未完成：${message}`);
      await this.prisma.platformEvent.update({ where: { id }, data: { status: error instanceof SyncReviewRequired ? 'NEEDS_REVIEW' : 'FAILED', error: message.slice(0, 1000), processedAt: new Date() } }).catch(() => undefined);
    }
  }

  private start(id: number) {
    void this.process(id).catch(() => this.logger.error(`平台事件 ${id} 无法启动，请检查数据库连接`));
  }

  private finish(id: number, status: string, meetingId: number | null, error: string | null = null) {
    return this.prisma.platformEvent.update({ where: { id }, data: { status, meetingId, error, processedAt: new Date() } });
  }

  private async findMeetingId(payload: Record<string, unknown>) {
    const externalId = this.text(payload, 'meeting_id', 'meetingId');
    const tenantId = process.env.TENCENT_MEETING_TENANT_ID?.trim();
    if (!externalId || !tenantId) return null;
    return (await this.prisma.meeting.findFirst({ where: { sourcePlatform: 'tencent', externalId, tenantId, tenant: { status: 'ACTIVE' } }, select: { id: true } }))?.id ?? null;
  }

  private async upsertMeeting(payload: Record<string, unknown>, existingId: number | null) {
    const externalId = this.text(payload, 'meeting_id', 'meetingId');
    if (!externalId) return null;
    const rawUrl = this.text(payload, 'join_url', 'joinUrl');
    const joinUrl = /^https:\/\/meeting\.tencent\.com\//i.test(rawUrl) ? rawUrl : undefined;
    const code = this.text(payload, 'meeting_code', 'meeting_number');
    if (existingId) {
      // Preserve local titles/agendas/member decisions when platform metadata changes.
      await this.prisma.meeting.update({ where: { id: existingId }, data: { ...(joinUrl ? { externalJoinUrl: joinUrl } : {}), ...(code ? { externalCode: code } : {}) } });
      return existingId;
    }
    const phone = process.env.TENCENT_MEETING_OWNER_PHONE?.trim();
    const tenantId = process.env.TENCENT_MEETING_TENANT_ID?.trim();
    if (!phone || !tenantId) return null;
    const owner = await this.prisma.user.findUnique({ where: { phone }, select: { id: true, isActive: true, memberships: { where: { tenantId, tenant: { type: 'COMPANY', status: 'ACTIVE' } }, select: { tenantId: true } } } });
    if (!owner?.isActive || owner.memberships.length !== 1) return null;
    const rawTime = this.text(payload, 'start_time', 'startTime');
    const date = /^\d+$/.test(rawTime) ? new Date(Number(rawTime) * (rawTime.length <= 10 ? 1000 : 1)) : new Date(rawTime);
    const created = await this.prisma.meeting.upsert({ where: { sourcePlatform_externalId: { sourcePlatform: 'tencent', externalId } }, update: {},
      create: { title: this.text(payload, 'subject', 'title').slice(0,200) || '腾讯会议', content: '', status: 'DRAFT', ownerId: owner.id, tenantId,
        leaders: { create: [{ userId: owner.id }] }, sourcePlatform: 'tencent', externalId, externalCode: code || null, externalJoinUrl: joinUrl ?? null,
        scheduledAt: Number.isNaN(date.getTime()) ? null : date }, select: { id: true, tenantId: true } });
    if (created.tenantId !== tenantId) throw new BadRequestException('平台会议已经关联到其他企业');
    return created.id;
  }

  private text(payload: Record<string, unknown>, ...keys: string[]) {
    for (const key of keys) { const value = payload[key]; if (typeof value === 'string' && value.trim()) return value.trim(); if (typeof value === 'number' && Number.isFinite(value)) return String(value); }
    return '';
  }
}
