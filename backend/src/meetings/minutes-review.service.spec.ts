import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { MinutesReviewService } from './minutes-review.service';
import type { PrismaService } from '../common/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../auth/auth.decorators';

const tenantId = '00000000-0000-0000-0000-000000000001';
const user: AuthenticatedUser = {
  id: 1,
  name: '陈晓',
  phone: '13900000001',
  role: 'USER',
  isActive: true,
  activeTenantId: tenantId,
  tenantRole: 'MEMBER',
  tenantType: 'COMPANY',
  memberships: [{ tenantId, role: 'MEMBER', type: 'COMPANY' }],
};

describe('纪要修订和确认', () => {
  let service: MinutesReviewService;
  let meeting: any;
  let prisma: any;
  let revisions: any[];
  let audit: any;
  beforeEach(() => {
    revisions = [];
    meeting = {
      id: 7,
      tenantId,
      tenant: { type: 'COMPANY', status: 'ACTIVE' },
      ownerId: 1,
      audioOpen: true,
      leaders: [],
      content: '周五交付接口。',
      summary: '决定周五交付接口。',
      status: 'READY',
      completionStatus: 'IN_PROGRESS',
      minutesVersion: 0,
      minutesConfirmedAt: null,
      minutesConfirmedBy: null,
      decisions: [
        {
          content: '周五交付接口',
          sortOrder: 0,
          evidence: { quote: '周五交付接口。', start: 0, end: 7 },
        },
      ],
      todos: [],
    };
    prisma = {
      meeting: {
        findUnique: jest.fn(async () => meeting),
        update: jest.fn(async ({ data }: any) => {
          Object.assign(meeting, {
            ...data,
            minutesVersion: data.minutesVersion
              ? meeting.minutesVersion + 1
              : meeting.minutesVersion,
          });
          return meeting;
        }),
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => 0),
      },
      meetingMember: { findUnique: jest.fn(async () => null) },
      meetingShare: { findUnique: jest.fn(async () => null) },
      meetingMinutesRevision: {
        create: jest.fn(async ({ data }: any) => {
          revisions.push(structuredClone(data));
          return data;
        }),
        findMany: jest.fn(async () => revisions),
        findUnique: jest.fn(async () => null),
      },
      decision: {
        deleteMany: jest.fn(),
        createMany: jest.fn(async ({ data }: any) => {
          meeting.decisions = data;
        }),
      },
      todo: { update: jest.fn() },
      $queryRaw: jest.fn(),
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    audit = { record: jest.fn() };
    service = new MinutesReviewService(
      prisma as PrismaService,
      audit as AuditService,
    );
  });

  it('确认保存不可变快照，不改变任务完成状态', async () => {
    const result = await service.confirm(7, { version: 0 }, user);
    expect(result.confirmedBy).toBe('陈晓');
    expect(result.version).toBe(1);
    expect(meeting.completionStatus).toBe('IN_PROGRESS');
    expect(revisions.map((r) => r.kind)).toEqual(['ORIGINAL', 'CONFIRMED']);
    expect(revisions[0].snapshot.summary).toBe('决定周五交付接口。');
  });
  it('多人编辑旧版本时返回冲突，不覆盖新内容', async () => {
    meeting.minutesVersion = 2;
    await expect(
      service.save(
        7,
        { version: 1, summary: '覆盖', decisions: [], todos: [] },
        user,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.meeting.update).not.toHaveBeenCalled();
  });
  it('修订清除确认标记，同时保留原始版本', async () => {
    meeting.minutesConfirmedAt = new Date();
    const result = await service.save(
      7,
      {
        version: 0,
        summary: '人工核对后的摘要',
        decisions: [{ content: '接口在周五交付', quote: '周五交付接口。' }],
        todos: [],
      },
      user,
    );
    expect(result.confirmedAt).toBeNull();
    expect(result.summary).toBe('人工核对后的摘要');
    expect(revisions[0].snapshot.summary).toBe('决定周五交付接口。');
  });
  it('只读共享者不能确认纪要', async () => {
    meeting.ownerId = 2;
    prisma.meetingShare.findUnique.mockResolvedValue({ permission: 'READ' });
    await expect(
      service.confirm(7, { version: 0 }, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('跨企业请求不可读取纪要和版本，即使会议 owner 相同', async () => {
    meeting.tenantId = '另一个企业';
    await expect(service.read(7, user)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.revision(7, 0, user)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('不接受其他会议的行动项 ID 或重复 ID', async () => {
    await expect(
      service.save(
        7,
        { version: 0, summary: '摘要', decisions: [], todos: [{ id: 99 }] },
        user,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.todo.update).not.toHaveBeenCalled();
  });
  it('不接受编造的原文引用', async () => {
    await expect(
      service.save(
        7,
        {
          version: 0,
          summary: '摘要',
          decisions: [{ content: '新决策', quote: '下周一上线' }],
          todos: [],
        },
        user,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.decision.deleteMany).not.toHaveBeenCalled();
  });
  it('缺少依据时要求显式核对', async () => {
    meeting.decisions[0].evidence = null;
    await expect(
      service.confirm(7, { version: 0 }, user),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.meeting.update).not.toHaveBeenCalled();
    await expect(
      service.confirm(7, { version: 0, acknowledgeUnresolved: true }, user),
    ).resolves.toHaveProperty('confirmedBy', '陈晓');
  });
  it('正在生成的纪要不可修订，避免与 AI 回写互相覆盖', async () => {
    meeting.status = 'PROCESSING';
    await expect(
      service.save(
        7,
        { version: 0, summary: '摘要', decisions: [], todos: [] },
        user,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('工作台每一个查询都受当前空间限制', async () => {
    await service.workbench(user);
    const calls = [
      ...prisma.meeting.findMany.mock.calls,
      ...prisma.meeting.count.mock.calls,
    ];
    expect(calls).toHaveLength(4);
    calls.forEach(([query]) =>
      expect(JSON.stringify(query.where)).toContain(tenantId),
    );
  });
});
