import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../auth/auth.decorators';
import {
  assertCanRead,
  assertCanWrite,
  hasTenantWideMeetingAccess,
} from './meetings.access';
import { visibleMeetingScope } from './meetings.scope';
import { locateEvidence, readEvidence } from './minutes-evidence';
import type { SaveMinutesDto, ConfirmMinutesDto } from './dto/minutes.dto';

const include = {
  decisions: { orderBy: { sortOrder: 'asc' as const } },
  todos: { orderBy: { sortOrder: 'asc' as const } },
};
type MinutesMeeting = Prisma.MeetingGetPayload<{ include: typeof include }>;

/** 确认只针对摘要和决策的版本，不会批量完成、指派或通知待办。 */
export function minutesSnapshot(meeting: MinutesMeeting) {
  return {
    summary: meeting.summary ?? '',
    content: meeting.content,
    decisions: meeting.decisions.map((d) => ({
      content: d.content,
      evidence: readEvidence(meeting.content, d.evidence),
    })),
    todos: meeting.todos.map((t) => ({
      id: t.id,
      content: t.content,
      assignee: t.assignee,
      assigneeUserId: t.assigneeUserId,
      deadline: t.deadline,
      deadlineAt: t.deadlineAt?.toISOString() ?? null,
      evidence: readEvidence(meeting.content, t.evidence),
    })),
  };
}

export function minutesWarnings(meeting: MinutesMeeting) {
  const active = meeting.todos.filter(
    (t) => !['COMPLETED', 'CANCELLED'].includes(t.status),
  );
  return {
    unassigned: active.filter((t) => !t.assigneeUserId).length,
    undated: active.filter((t) => !t.deadlineAt).length,
    unsourced: [...meeting.decisions, ...meeting.todos].filter(
      (item) => !readEvidence(meeting.content, item.evidence),
    ).length,
  };
}

@Injectable()
export class MinutesReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async read(id: number, user: AuthenticatedUser) {
    const access = await assertCanRead(this.prisma, user, id);
    const meeting = await this.prisma.meeting.findUnique({
      where: { id },
      include,
    });
    if (!meeting) throw new NotFoundException('会议记录不存在');
    const revisions = await this.prisma.meetingMinutesRevision.findMany({
      where: { meetingId: id },
      orderBy: { version: 'desc' },
      take: 50,
      select: { version: true, kind: true, actorName: true, createdAt: true },
    });
    return {
      ...minutesSnapshot(meeting),
      version: meeting.minutesVersion,
      status: meeting.status,
      confirmedAt: meeting.minutesConfirmedAt,
      confirmedBy: meeting.minutesConfirmedBy,
      canEdit: access.capabilities.canEdit,
      warnings: minutesWarnings(meeting),
      revisions,
    };
  }

  async revision(id: number, version: number, user: AuthenticatedUser) {
    await assertCanRead(this.prisma, user, id);
    const record = await this.prisma.meetingMinutesRevision.findUnique({
      where: { meetingId_version: { meetingId: id, version } },
      select: {
        version: true,
        kind: true,
        actorName: true,
        createdAt: true,
        snapshot: true,
      },
    });
    if (!record) throw new NotFoundException('该版本不存在');
    return record;
  }

  private async revise(
    id: number,
    user: AuthenticatedUser,
    dto: SaveMinutesDto | ConfirmMinutesDto,
    confirming: boolean,
  ) {
    const access = await assertCanWrite(this.prisma, user, id);
    await this.prisma.$transaction(async (tx) => {
      // 锁住会议行：与重新生成的 CAS 互斥，同时防止两人覆盖同一个纪要版本。
      await tx.$queryRaw`SELECT id FROM meetings WHERE id = ${id} FOR UPDATE`;
      const meeting = await tx.meeting.findUnique({ where: { id }, include });
      if (!meeting) throw new NotFoundException('会议记录不存在');
      if (meeting.minutesVersion !== dto.version)
        throw new ConflictException('纪要已被其他人更新，请重新加载后核对');
      if (meeting.status !== 'READY')
        throw new ConflictException('请等待纪要生成完成后再核对');
      if (!meeting.summary?.trim() && confirming)
        throw new BadRequestException('请先补充会议摘要');
      if (confirming && meeting.minutesConfirmedAt)
        throw new ConflictException('这一版纪要已确认');
      if (
        confirming &&
        Object.values(minutesWarnings(meeting)).some(Boolean) &&
        !(dto as ConfirmMinutesDto).acknowledgeUnresolved
      ) {
        throw new BadRequestException(
          '请先核对未指定负责人、截止日期和缺少依据的事项',
        );
      }

      if (meeting.minutesVersion === 0) {
        await tx.meetingMinutesRevision.create({
          data: {
            meetingId: id,
            version: 0,
            kind: 'ORIGINAL',
            snapshot: minutesSnapshot(
              meeting,
            ) as unknown as Prisma.InputJsonValue,
            actorName: '原始纪要',
          },
        });
      }

      if (!confirming) {
        const edit = dto as SaveMinutesDto;
        if (
          !edit.summary.trim() ||
          edit.decisions.some((d) => !d.content.trim())
        )
          throw new BadRequestException('摘要和决策不能只有空白');
        const evidenceFor = (quote?: string) => {
          if (!quote?.trim()) return Prisma.DbNull;
          const evidence = locateEvidence(meeting.content, quote);
          if (!evidence)
            throw new BadRequestException(
              '引用必须是会议原文中逐字存在的连续片段',
            );
          return evidence;
        };
        const todoIds = new Set(meeting.todos.map((t) => t.id));
        if (
          new Set(edit.todos.map((t) => t.id)).size !== edit.todos.length ||
          edit.todos.some((t) => !todoIds.has(t.id))
        ) {
          throw new BadRequestException('行动项已发生变化，请重新加载后核对');
        }
        const decisions = edit.decisions.map((d, index) => ({
          meetingId: id,
          content: d.content.trim(),
          sortOrder: index,
          evidence: evidenceFor(d.quote),
        }));
        await tx.decision.deleteMany({ where: { meetingId: id } });
        if (decisions.length) await tx.decision.createMany({ data: decisions });
        for (const todo of edit.todos) {
          await tx.todo.update({
            where: { id: todo.id },
            data: { evidence: evidenceFor(todo.quote) },
          });
        }
        await tx.meeting.update({
          where: { id },
          data: { summary: edit.summary.trim() },
        });
      }

      const updated = await tx.meeting.update({
        where: { id },
        data: {
          minutesVersion: { increment: 1 },
          minutesConfirmedAt: confirming ? new Date() : null,
          minutesConfirmedBy: confirming ? user.name : null,
        },
        include,
      });
      await tx.meetingMinutesRevision.create({
        data: {
          meetingId: id,
          version: updated.minutesVersion,
          kind: confirming ? 'CONFIRMED' : 'EDITED',
          actorId: user.id,
          actorName: user.name,
          snapshot: minutesSnapshot(
            updated,
          ) as unknown as Prisma.InputJsonValue,
        },
      });
    });
    await this.audit.record(
      user,
      {
        action: confirming ? 'minutes.confirm' : 'minutes.edit',
        tenantId: access.tenantId,
        resourceType: 'meeting',
        resourceId: id,
        metadata: { version: dto.version + 1 },
      },
    );
    return this.read(id, user);
  }

  save(id: number, dto: SaveMinutesDto, user: AuthenticatedUser) {
    return this.revise(id, user, dto, false);
  }
  confirm(id: number, dto: ConfirmMinutesDto, user: AuthenticatedUser) {
    return this.revise(id, user, dto, true);
  }

  async workbench(user: AuthenticatedUser) {
    const scope = visibleMeetingScope(user);
    const editable: Prisma.MeetingWhereInput = hasTenantWideMeetingAccess(user)
      ? {}
      : {
          OR: [
            { ownerId: user.id },
            { leaders: { some: { userId: user.id } } },
            { shares: { some: { userId: user.id, permission: 'EDIT' } } },
          ],
        };
    const pending: Prisma.MeetingWhereInput = {
      AND: [
        scope,
        editable,
        {
          status: 'READY',
          summary: { not: '' },
          minutesConfirmedAt: null,
          completionStatus: { not: 'CANCELLED' },
          OR: [{ scheduledAt: null }, { scheduledAt: { lte: new Date() } }],
        },
      ],
    };
    const select = {
      id: true,
      title: true,
      summary: true,
      scheduledAt: true,
      createdAt: true,
      minutesVersion: true,
      minutesConfirmedAt: true,
      status: true,
      completionStatus: true,
      _count: { select: { todos: true, decisions: true } },
    };
    const [pendingMeetings, pendingCount, upcoming, recent] = await Promise.all(
      [
        this.prisma.meeting.findMany({
          where: pending,
          select,
          orderBy: { createdAt: 'desc' },
          take: 6,
        }),
        this.prisma.meeting.count({ where: pending }),
        this.prisma.meeting.findMany({
          where: {
            AND: [
              scope,
              {
                scheduledAt: { gt: new Date() },
                completionStatus: { not: 'CANCELLED' },
              },
            ],
          },
          select,
          orderBy: { scheduledAt: 'asc' },
          take: 5,
        }),
        this.prisma.meeting.findMany({
          where: scope,
          select,
          orderBy: { createdAt: 'desc' },
          take: 5,
        }),
      ],
    );
    return { pendingMeetings, pendingCount, upcoming, recent };
  }
}
