// Run only against an isolated local database and a local test server.
// DATABASE_URL=.../meetmind_review_qa REVIEW_QA_API=http://127.0.0.1:3101/api node test/minutes-review.integration.mjs
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import bcrypt from 'bcryptjs';

const database = new URL(process.env.DATABASE_URL ?? 'http://invalid');
const api = process.env.REVIEW_QA_API ?? 'http://127.0.0.1:3101/api';
assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname));
assert.match(
  database.pathname,
  /^\/meetmind_(review_qa|tenant_qa_\d+)$/,
  'Refusing to seed a non-QA database',
);
assert.equal(new URL(api).hostname, '127.0.0.1');
assert.ok(['3101', '3102'].includes(new URL(api).port));
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: database.toString() }),
});
const password = 'ReviewQa2026';
const passwordHash = await bcrypt.hash(password, 10);
const suffix = Date.now().toString().slice(-7);
const tokenSpaces = new Map();
const request = async (path, token, method = 'GET', data) => {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tokenSpaces.has(token) ? { 'X-Tenant-Id': tokenSpaces.get(token) } : {}),
    },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
};
try {
  const team = await db.tenant.create({
    data: { name: '产品团队 · 本地验收', type: 'COMPANY' },
  });
  const other = await db.tenant.create({
    data: { name: '隔离测试团队', type: 'COMPANY' },
  });
  const actor = async (index, name, tenant, role) => {
    const user = await db.user.create({
      data: {
        phone: `199${index}${suffix}`,
        name,
        passwordHash,
        activeTenantId: tenant.id,
        notifyEmail: false,
        memberships: { create: { tenantId: tenant.id, role } },
      },
    });
    const login = await request('/auth/login', null, 'POST', {
      phone: user.phone,
      password,
    });
    assert.equal(login.status, 201, JSON.stringify(login.body));
    const token = login.body.accessToken ?? login.body.token;
    tokenSpaces.set(token, tenant.id);
    return { ...user, token };
  };
  const owner = await actor(1, '陈晓', team, 'OWNER');
  const reader = await actor(2, '林悦', team, 'MEMBER');
  const outsider = await actor(3, '外部成员', other, 'OWNER');
  assert.ok(owner.token && reader.token && outsider.token);
  const content =
    '陈晓：本次评审聚焦新用户首次使用体验。\n\n林悦：我们确定把录音上传放在工作台的主入口，减少第一次使用的操作步骤。\n\n陈晓：林悦负责补充新用户引导文案，周五前提交给我验收。\n\n林悦：接口联调还有两个边界场景，整理后再确认上线日期。';
  const quote =
    '我们确定把录音上传放在工作台的主入口，减少第一次使用的操作步骤。';
  const source = {
    quote,
    start: content.indexOf(quote),
    end: content.indexOf(quote) + quote.length,
  };
  const base = {
    tenantId: team.id,
    ownerId: owner.id,
    title: '新用户体验评审',
    content,
    summary:
      '本次会议确定优化首次使用路径，将录音上传前置到工作台；新用户引导文案由林悦补充，两个接口边界场景待联调确认。',
    status: 'READY',
    completionStatus: 'IN_PROGRESS',
  };
  const meeting = await db.meeting.create({
    data: {
      ...base,
      leaders: { create: { userId: owner.id } },
      shares: {
        create: {
          userId: reader.id,
          grantedById: owner.id,
          permission: 'READ',
        },
      },
      decisions: {
        create: {
          content: '将录音上传放在工作台的主入口，简化首次使用路径。',
          evidence: source,
        },
      },
      todos: {
        create: [
          {
            content: '补充新用户引导文案',
            assignee: reader.name,
            assigneeUserId: reader.id,
            reviewerId: owner.id,
            status: 'SUBMITTED',
            deadline: '周五',
            sortOrder: 0,
          },
          {
            content: '核对接口联调的两个边界场景',
            assignee: owner.name,
            assigneeUserId: owner.id,
            reviewerId: reader.id,
            status: 'IN_PROGRESS',
            deadlineAt: new Date(Date.now() - 86400000),
            deadline: '昨天',
            sortOrder: 1,
          },
          {
            content: '明确上线日期并同步参会成员',
            assignee: owner.name,
            assigneeUserId: owner.id,
            status: 'OPEN',
            sortOrder: 2,
          },
        ],
      },
    },
    include: { todos: true },
  });
  await db.todoSubmission.create({
    data: {
      todoId: meeting.todos[0].id,
      submitterId: reader.id,
      reviewerId: owner.id,
      note: '已完成引导文案初稿，补充了上传失败时的提示。请核对语气与信息完整性。',
      status: 'PENDING',
      attemptNo: 1,
    },
  });
  await db.meeting.create({
    data: {
      ...base,
      title: '迭代计划同步会',
      summary: '确认本轮迭代的交付范围、负责人和验收方式。',
      leaders: { create: { userId: owner.id } },
    },
  });
  await db.meeting.create({
    data: {
      ...base,
      title: '下周版本发布准备',
      summary: null,
      content: '',
      scheduledAt: new Date(Date.now() + 86400000),
      completionStatus: 'NOT_STARTED',
      leaders: { create: { userId: owner.id } },
    },
  });
  const target = await db.meeting.create({
    data: {
      ...base,
      title: '版本与权限集成测试',
      decisions: { create: { content: '优化首次使用体验', evidence: source } },
      shares: {
        create: {
          userId: reader.id,
          grantedById: owner.id,
          permission: 'READ',
        },
      },
    },
  });
  const path = `/meetings/${target.id}/minutes`;
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, outsider.token)).status, 404);
  assert.equal((await request(path, reader.token)).status, 200);
  assert.equal(
    (await request(`${path}/confirm`, reader.token, 'POST', { version: 0 }))
      .status,
    403,
  );
  const edit = {
    version: 0,
    summary: '人工修订后的会议摘要',
    decisions: [{ content: '确认工作台的录音上传入口', quote }],
    todos: [],
  };
  assert.equal(
    (
      await request(path, owner.token, 'PATCH', {
        ...edit,
        decisions: [{ content: '伪造依据', quote: '原文没有这句话' }],
      })
    ).status,
    400,
  );
  assert.equal(
    await db.meetingMinutesRevision.count({ where: { meetingId: target.id } }),
    0,
    'Invalid input must roll back the original snapshot too',
  );
  const concurrent = await Promise.all([
    request(path, owner.token, 'PATCH', edit),
    request(path, owner.token, 'PATCH', {
      ...edit,
      summary: '另一人同时修订的摘要',
    }),
  ]);
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409]);
  let current = (await request(path, owner.token)).body;
  assert.equal(current.version, 1);
  assert.equal(current.revisions.length, 2);
  assert.equal(current.decisions[0].evidence.quote, quote);
  const savedSummary = current.summary;
  assert.equal(
    (await request(`${path}/confirm`, owner.token, 'POST', { version: 1 }))
      .status,
    201,
  );
  current = (await request(path, owner.token)).body;
  assert.ok(current.confirmedAt);
  assert.equal(current.confirmedBy, owner.name);
  assert.equal(current.version, 2);
  const beforeTodos = await db.todo.count({ where: { meetingId: meeting.id } });
  assert.equal(
    (
      await request(path, owner.token, 'PATCH', {
        ...edit,
        version: 2,
        summary: '再次修订，原确认版本保留',
      })
    ).status,
    200,
  );
  current = (await request(path, owner.token)).body;
  assert.equal(current.confirmedAt, null);
  const previous = (await request(`${path}/versions/2`, owner.token)).body;
  assert.equal(previous.snapshot.summary, savedSummary);
  assert.equal(
    (await request(`${path}/versions/2`, outsider.token)).status,
    404,
  );
  assert.equal(
    await db.todo.count({ where: { meetingId: meeting.id } }),
    beforeTodos,
  );
  const workbench = await request('/meetings/workbench', owner.token);
  assert.equal(workbench.status, 200, JSON.stringify(workbench.body));
  assert.ok(workbench.body.pendingMeetings.some((m) => m.id === meeting.id));
  const foreign = (await request('/meetings/workbench', outsider.token)).body;
  assert.equal(foreign.pendingCount, 0);
  assert.equal(foreign.recent.length, 0);
  const pending = (await request('/meetings?needsReview=true', owner.token))
    .body;
  assert.ok(pending.items.some((m) => m.id === target.id));
  const warnings = await request(
    `/meetings/${meeting.id}/minutes/confirm`,
    owner.token,
    'POST',
    { version: 0 },
  );
  assert.equal(warnings.status, 400);
  // Preserve the first meeting as a pending, populated UI fixture for visual QA.
  console.log(
    JSON.stringify(
      {
        passed: true,
        checks: [
          '真实迁移',
          '鉴权与租户隔离',
          '只读共享',
          '事务回滚',
          '并发版本冲突',
          '引用校验',
          '确认独立于待办',
          '历史版本保留',
          '工作台与筛选',
        ],
        preview: { phone: owner.phone, password, meetingId: meeting.id },
      },
      null,
      2,
    ),
  );
} finally {
  await db.$disconnect();
}
