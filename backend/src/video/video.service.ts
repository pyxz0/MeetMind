import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../common/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.decorators';
import { assertCanRead } from '../meetings/meetings.access';
import { TrtcProvider, VIDEO_TICKET_SECONDS } from './trtc-provider';

@Injectable()
export class VideoService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  private readonly logger = new Logger(VideoService.name);
  constructor(private readonly db: PrismaService, private readonly rtc: TrtcProvider) {}
  onModuleInit() {
    if (process.env.APP_WORKER_INDEX && process.env.APP_WORKER_INDEX !== '1') return;
    this.timer = setInterval(() => { void this.sweep().catch(() => this.logger.error('视频会话检查失败，将在下轮重试')); }, 15000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  private get limit() { return Math.min(16, Math.max(2, Number.parseInt(process.env.TRTC_MAX_PARTICIPANTS ?? '8', 10) || 8)); }
  /** Read access to minutes does not grant entry to a live camera/microphone room. */
  async eligibility(meetingId: number, userId: number) {
    const meeting = await this.db.meeting.findUnique({ where: { id: meetingId }, include: {
      tenant: true, leaders: { where: { userId } }, members: { where: { userId } },
    } });
    const user = await this.db.user.findUnique({ where: { id: userId }, include: { memberships: true } });
    if (!meeting || !user?.isActive || meeting.tenant.status !== 'ACTIVE') return null;
    if (meeting.tenant.type === 'COMPANY' && !user.memberships.some(m => m.tenantId === meeting.tenantId)) return null;
    if (meeting.ownerId !== userId && !meeting.leaders.length && !meeting.members.length) return null;
    if (meeting.completionStatus === 'CANCELLED') return null;
    return meeting;
  }
  private async assertEligible(meetingId: number, actor: AuthenticatedUser) {
    if (actor.impersonatedBy) throw new ForbiddenException('代登会话不能加入视频会议');
    const meeting = await this.eligibility(meetingId, actor.id);
    if (!meeting) throw new NotFoundException('会议不存在或你不在参会名单中');
    return meeting;
  }
  async status(meetingId: number, actor: AuthenticatedUser) {
    await assertCanRead(this.db, actor, meetingId);
    const eligible = !actor.impersonatedBy && !!await this.eligibility(meetingId, actor.id);
    return { eligible, ready: eligible && this.rtc.ready, maxParticipants: this.limit,
      message: !eligible ? '仅会议创建者、负责人和参会成员可加入视频会议' : !this.rtc.ready ? '视频会议服务尚未开通，请联系网站管理员完成配置' : '在浏览器中加入，入会前可检查摄像头和麦克风' };
  }
  async join(meetingId: number, actor: AuthenticatedUser) {
    await this.assertEligible(meetingId, actor);
    if (!this.rtc.ready) throw new ServiceUnavailableException('视频会议服务尚未开通');
    const session = await this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${-actor.id}::bigint)`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${meetingId}::bigint)`;
      if (await tx.videoSession.count({ where: { userId: actor.id, createdAt: { gt: new Date(Date.now() - 60000) } } }) >= 6) throw new ConflictException('加入过于频繁，请稍后重试');
      const active = { meetingId, endedAt: null, endRequestedAt: null };
      if (await tx.videoSession.count({ where: { ...active, userId: actor.id } })) throw new ConflictException('你已在另一个页面加入，请先离开原会议页面');
      if (await tx.videoSession.count({ where: active }) >= this.limit) throw new ConflictException(`会议已达到 ${this.limit} 人上限，请稍后加入`);
      return tx.videoSession.create({ data: { meetingId, userId: actor.id, rtcUserId: `mm_${actor.id}_${randomBytes(8).toString('hex')}`,
        ticketExpiresAt: new Date(Date.now() + VIDEO_TICKET_SECONDS * 1000) } });
    });
    try {
      // Re-check membership after the reservation, before disclosing a credential.
      await this.assertEligible(meetingId, actor);
      return { sessionId: session.id, ...this.rtc.ticket(meetingId, session.rtcUserId) };
    } catch (error) { await this.db.videoSession.update({ where: { id: session.id }, data: { endRequestedAt: new Date(), endedAt: new Date() } }); throw error; }
  }
  private async ownedSession(meetingId: number, id: string, actor: AuthenticatedUser) {
    const session = await this.db.videoSession.findUnique({ where: { id } });
    if (!session || session.meetingId !== meetingId || session.userId !== actor.id || actor.impersonatedBy) throw new NotFoundException('视频会话不存在');
    return session;
  }
  async heartbeat(meetingId: number, id: string, actor: AuthenticatedUser) {
    await this.ownedSession(meetingId, id, actor);
    await this.assertEligible(meetingId, actor);
    if (!this.rtc.ready) throw new ServiceUnavailableException('视频会议服务暂不可用');
    const changed = await this.db.videoSession.updateMany({ where: { id, endedAt: null, endRequestedAt: null }, data: { lastSeenAt: new Date() } });
    if (!changed.count) throw new ConflictException('本次视频会话已结束，请重新加入');
    const sessions = await this.db.videoSession.findMany({ where: { meetingId, endedAt: null, endRequestedAt: null }, select: { rtcUserId: true, userId: true } });
    const users = await this.db.user.findMany({ where: { id: { in: sessions.map(s => s.userId) } }, select: { id: true, name: true } });
    return { participants: sessions.map(s => ({ rtcUserId: s.rtcUserId, name: users.find(u => u.id === s.userId)?.name ?? '参会成员' })) };
  }
  async leave(meetingId: number, id: string, actor: AuthenticatedUser) {
    await this.ownedSession(meetingId, id, actor);
    await this.db.videoSession.updateMany({ where: { id, endedAt: null, endRequestedAt: null }, data: { endRequestedAt: new Date() } });
    return { left: true };
  }
  /** Survives process restarts and deletion of the original business records. */
  async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const sessions = await this.db.videoSession.findMany({ where: { endedAt: null }, orderBy: { checkedAt: 'asc' }, take: 100 });
      for (const session of sessions) {
        const now = new Date();
        await this.db.videoSession.update({ where: { id: session.id }, data: { checkedAt: now } });
        const invalid = session.endRequestedAt || !this.rtc.ready || now.getTime() - session.lastSeenAt.getTime() > 90000 ||
          !await this.eligibility(session.meetingId, session.userId);
        if (!invalid) continue;
        await this.db.videoSession.updateMany({ where: { id: session.id, endRequestedAt: null }, data: { endRequestedAt: now } });
        try {
          await this.rtc.removeUser(session.meetingId, session.rtcUserId);
          // Repeat removal until a previously issued room ticket can no longer be replayed.
          if (session.ticketExpiresAt.getTime() + 10000 < now.getTime()) await this.db.videoSession.update({ where: { id: session.id }, data: { endedAt: now } });
        } catch { this.logger.warn(`视频会话 ${session.id} 移出失败，将重试`); }
      }
      await this.db.videoSession.deleteMany({ where: { endedAt: { lt: new Date(Date.now() - 7 * 86400000) } } });
    } finally { this.sweeping = false; }
  }
}
