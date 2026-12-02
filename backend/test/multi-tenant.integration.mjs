// Creates a fresh local QA database. Never seeds or deletes the user's database.
// Run after npm run build: node test/multi-tenant.integration.mjs [--keep]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, unlinkSync, existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes, createHash } from 'node:crypto';
import { Client } from 'pg';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import bcrypt from 'bcryptjs';
import { checkMeetingConvenience } from './meeting-convenience.integration.mjs';
import { checkVideo } from './video.integration.mjs';

dotenv.config({ path: '../.env', quiet: true });
const url = new URL(process.env.DATABASE_URL);
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname), 'Only local PostgreSQL is allowed');
const qaName = `meetmind_tenant_qa_${Date.now()}`;
const admin = new Client({ connectionString: url.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${qaName}"`);
await admin.end();
url.pathname = `/${qaName}`;
const env = { ...process.env, DATABASE_URL: url.toString(), PORT: '3102', JWT_SECRET: 'isolated-tenant-qa-secret-at-least-32-chars', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', WECOM_WEBHOOK_URL: '', APP_WORKER_INDEX: '1', DEEPSEEK_API_KEY: 'qa-only', DEEPSEEK_BASE_URL: 'http://127.0.0.1:3103/v1', ASR_PROVIDER: 'mock', MEETING_PLATFORM: 'mock' };
execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'prisma7.config.ts'], { env, stdio: 'pipe' });
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
let failModel = false;
const model = createServer(async (req, res) => {
  for await (const _chunk of req) { /* discard test prompt */ }
  await delay(500);
  res.setHeader('Content-Type', 'application/json');
  if (failModel) { res.statusCode = 500; res.end(JSON.stringify({ error: { message: 'QA model failure' } })); return }
  res.end(JSON.stringify({ id: 'qa', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ summary: '测试纪要：归属保持在任务创建时的企业。', decisions: [], todos: [] }) }, finish_reason: 'stop' }] }));
});
await new Promise((resolve, reject) => { model.once('error', reject); model.listen(3103, '127.0.0.1', resolve); });
let serverLog = '';
const server = spawn(process.execPath, ['dist/main.js'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
server.stdout.on('data', (chunk) => { serverLog = (serverLog + chunk).slice(-24000); });
server.stderr.on('data', (chunk) => { serverLog = (serverLog + chunk).slice(-24000); });
const api = 'http://127.0.0.1:3102/api';
async function request(path, actor, method = 'GET', body, space = actor?.personal?.id) {
  const response = await fetch(api + path, {
    method, headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: `Bearer ${actor.token}` } : {}), ...(space ? { 'X-Tenant-Id': space } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
function expectStatus(result, status) { assert.equal(result.status, status, JSON.stringify(result.body)); return result.body; }
let passed = 0;
async function check(name, run) { await run(); passed++; console.log(`PASS ${name}`); }
const password = 'TenantQa2026!';
const hash = await bcrypt.hash(password, 10);
let phone = 19970000000;
async function actor(name, company, role = 'MEMBER') {
  const personal = await db.tenant.create({ data: { name: `${name}的个人空间`, type: 'PERSONAL' } });
  const user = await db.user.create({ data: { name, phone: String(++phone), passwordHash: hash, notifyEmail: false, activeTenantId: personal.id, memberships: { create: [{ tenantId: personal.id, role: 'OWNER' }, ...(company ? [{ tenantId: company.id, role }] : [])] } } });
  const login = expectStatus(await request('/auth/login', null, 'POST', { phone: user.phone, password }), 201);
  return { ...user, personal, token: login.token };
}
async function meeting(owner, tenant, title) {
  return db.meeting.create({ data: { ownerId: owner.id, tenantId: tenant.id, title, content: '测试原文内容，决定先核对再推进。', summary: '测试摘要，内容待人工核对。', status: 'READY', completionStatus: 'IN_PROGRESS', leaders: { create: { userId: owner.id } } } });
}
async function invite(owner, company, maxUses = 5) {
  return expectStatus(await request(`/tenants/${company.id}/invites`, owner, 'POST', { maxUses }), 201);
}
try {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(serverLog);
    try { if ((await fetch(api)).ok) break; } catch {}
    if (attempt === 99) throw new Error('QA server timeout: ' + serverLog);
    await delay(150);
  }
  const a = await db.tenant.create({ data: { name: '隔离测试企业 A', type: 'COMPANY' } });
  const b = await db.tenant.create({ data: { name: '隔离测试企业 B', type: 'COMPANY' } });
  const owner = await actor('企业所有者', a, 'OWNER');
  const reader = await actor('只读成员', a);
  const outsider = await actor('其他企业所有者', b, 'OWNER');
  const adminUser = await actor('企业管理员', a, 'ADMIN');
  const companyMeeting = await meeting(owner, a, '企业 A 保密会议');
  const privateMeeting = await meeting(owner, owner.personal, '个人私密会议');
  await db.meetingShare.createMany({ data: [
    { meetingId: companyMeeting.id, userId: reader.id, permission: 'READ', grantedById: owner.id },
    { meetingId: companyMeeting.id, userId: outsider.id, permission: 'EDIT', grantedById: owner.id },
    { meetingId: privateMeeting.id, userId: outsider.id, permission: 'READ', grantedById: owner.id },
  ] });
  await check('A01 read-only capabilities remain identical across request spaces', async () => {
    const ownSpace = expectStatus(await request(`/meetings/${companyMeeting.id}`, reader), 200);
    const companySpace = expectStatus(await request(`/meetings/${companyMeeting.id}`, reader, 'GET', undefined, a.id), 200);
    for (const key of ['canEdit', 'canEditTodos', 'canDelete', 'canShare', 'canManageMembers']) { assert.equal(ownSpace[key], false); assert.equal(companySpace[key], false); }
    expectStatus(await request(`/meetings/${companyMeeting.id}`, reader, 'PATCH', { title: '不得修改' }), 403);
    expectStatus(await request(`/meetings/${companyMeeting.id}`, reader, 'DELETE'), 403);
    expectStatus(await request(`/meetings/${companyMeeting.id}/shares/${outsider.id}`, reader, 'DELETE'), 403);
    expectStatus(await request(`/meetings/${companyMeeting.id}/minutes/confirm`, reader, 'POST', { version: 0, acknowledgeUnresolved: true }), 403);
  });
  await check('A02 personal sharing and company membership boundaries', async () => {
    const shared = expectStatus(await request(`/meetings/${privateMeeting.id}`, outsider, 'GET', undefined, b.id), 200);
    assert.equal(shared.canEdit, false); assert.equal(shared.canShare, false);
    expectStatus(await request(`/meetings/${companyMeeting.id}`, outsider), 404);
  });
  await check('A03 resource administrator works while browsing personal space', async () => {
    const record = expectStatus(await request(`/meetings/${companyMeeting.id}`, adminUser), 200);
    assert.equal(record.canEdit, true); assert.equal(record.canShare, true);
    expectStatus(await request(`/meetings/${companyMeeting.id}`, adminUser, 'PATCH', { title: '企业 A 保密会议（已核对）' }), 200);
  });
  await check('A05 audit writes follow resource and reads/counts stay in tenant', async () => {
    expectStatus(await request(`/meetings/${companyMeeting.id}/minutes/confirm`, owner, 'POST', { version: 0, acknowledgeUnresolved: true }), 201);
    const log = await db.auditLog.findFirst({ where: { action: 'minutes.confirm', resourceId: String(companyMeeting.id) } });
    assert.equal(log.tenantId, a.id);
    const logsA = expectStatus(await request('/audit-logs', owner, 'GET', undefined, a.id), 200);
    const logsB = expectStatus(await request('/audit-logs', outsider, 'GET', undefined, b.id), 200);
    assert.ok(logsA.items.some((item) => item.id === log.id)); assert.equal(logsB.total, 0);
    const accountLogs = await db.auditLog.findMany({ where: { action: 'auth.login' } });
    assert.ok(accountLogs.length); assert.ok(accountLogs.every((item) => item.tenantId === null));
  });
  await check('A06 historical repair uses resource evidence, quarantines unknown attribution', async () => {
    const known = await db.auditLog.create({ data: { actorId: owner.id, tenantId: owner.personal.id, action: 'meeting.edit', resourceType: 'meeting', resourceId: String(companyMeeting.id) } });
    const unknown = await db.auditLog.create({ data: { actorId: owner.id, tenantId: a.id, action: 'meeting.delete', resourceType: 'meeting', resourceId: '2147483640' } });
    const sql = readFileSync('prisma/migrations/20261130090000_audit_scope_repair/migration.sql', 'utf8').replace('CREATE TABLE "audit_scope_repairs"', 'CREATE TABLE IF NOT EXISTS "audit_scope_repairs"');
    const sqlClient = new Client({ connectionString: url.toString() }); await sqlClient.connect(); await sqlClient.query(sql); await sqlClient.end();
    assert.equal((await db.auditLog.findUnique({ where: { id: known.id } })).tenantId, a.id);
    assert.equal((await db.auditLog.findUnique({ where: { id: unknown.id } })).tenantId, null);
  });
  await check('A07 two request spaces survive mutable preference changes; missing/forged headers rejected', async () => {
    expectStatus(await request('/tenants/active', owner, 'PATCH', { tenantId: a.id }), 200);
    const personal = expectStatus(await request('/meetings', owner), 200);
    const company = expectStatus(await request('/meetings', owner, 'GET', undefined, a.id), 200);
    assert.ok(personal.items.some((row) => row.id === privateMeeting.id)); assert.ok(!personal.items.some((row) => row.id === companyMeeting.id));
    assert.ok(company.items.some((row) => row.id === companyMeeting.id)); assert.ok(!company.items.some((row) => row.id === privateMeeting.id));
    assert.equal(expectStatus(await request('/auth/me', owner), 200).activeTenantId, owner.personal.id);
    expectStatus(await request('/meetings', owner, 'GET', undefined, null), 400);
    expectStatus(await request('/meetings', owner, 'GET', undefined, b.id), 403);
    const explicit = expectStatus(await request('/meetings/drafts', owner, 'POST', { content: '显式选择企业归属的测试草稿', title: '目标企业草稿', tenantId: a.id }), 201);
    assert.equal((await db.meeting.findUnique({ where: { id: explicit.id } })).tenantId, a.id);
  });
  await check('A08 inbox and mark-all-read remain isolated', async () => {
    await db.meetingNotice.createMany({ data: [{ tenantId: a.id, meetingId: companyMeeting.id, userId: owner.id, content: '企业通知' }, { tenantId: owner.personal.id, meetingId: privateMeeting.id, userId: owner.id, content: '私人通知' }] });
    const company = expectStatus(await request('/inbox', owner, 'GET', undefined, a.id), 200);
    assert.ok(company.notifications.some((item) => item.content === '企业通知'));
    assert.ok(!company.notifications.some((item) => item.meetingId === privateMeeting.id));
    expectStatus(await request('/inbox/read', owner, 'POST', {}, a.id), 201);
    const personal = expectStatus(await request('/inbox', owner), 200);
    assert.ok(personal.notifications.some((item) => !item.read && item.content === '私人通知'));
  });
  await check('A10 personal invitations forbidden, including old tokens', async () => {
    expectStatus(await request(`/tenants/${owner.personal.id}/invites`, owner, 'POST', {}), 404);
    const token = randomBytes(32).toString('base64url');
    await db.tenantInvite.create({ data: { tenantId: owner.personal.id, tokenHash: createHash('sha256').update(token).digest('hex'), createdBy: owner.id, expiresAt: new Date(Date.now() + 86400000) } });
    expectStatus(await request('/invites/accept', reader, 'POST', { token }), 404);
  });
  await check('A11 concurrent different-company joins allow one membership only', async () => {
    const candidate = await actor('并发加入测试');
    const [one, two] = await Promise.all([invite(owner, a), invite(outsider, b)]);
    const results = await Promise.all([request('/invites/accept', candidate, 'POST', { token: one.token }), request('/invites/accept', candidate, 'POST', { token: two.token })]);
    assert.equal(results.filter((row) => row.status === 201).length, 1, JSON.stringify(results));
    assert.equal(await db.membership.count({ where: { userId: candidate.id, tenant: { type: 'COMPANY' } } }), 1);
    const winner = results[0].status === 201 ? one : two;
    assert.equal(expectStatus(await request('/invites/accept', candidate, 'POST', { token: winner.token }), 201).alreadyMember, true);
    assert.equal((await db.tenantInvite.findUnique({ where: { id: winner.id } })).usedCount, 1);
  });
  await check('A12 concurrent company creation and invitation are serialized', async () => {
    const candidate = await actor('创建加入竞争测试'); const invitation = await invite(owner, a);
    const results = await Promise.all([request('/tenants', candidate, 'POST', { name: '并发创建公司' }), request('/invites/accept', candidate, 'POST', { token: invitation.token })]);
    assert.equal(results.filter((row) => row.status === 201).length, 1, JSON.stringify(results));
    assert.equal(await db.membership.count({ where: { userId: candidate.id, tenant: { type: 'COMPANY' } } }), 1);
  });
  await check('single-use invitation cannot be consumed by two people', async () => {
    const [first, second] = await Promise.all([actor('单次邀请候选甲'), actor('单次邀请候选乙')]);
    const invitation = await invite(owner, a, 1);
    const results = await Promise.all([first, second].map((candidate) => request('/invites/accept', candidate, 'POST', { token: invitation.token })));
    assert.equal(results.filter((row) => row.status === 201).length, 1, JSON.stringify(results));
    assert.equal((await db.tenantInvite.findUnique({ where: { id: invitation.id } })).usedCount, 1);
    assert.equal(await db.membership.count({ where: { userId: { in: [first.id, second.id] }, tenantId: a.id } }), 1);
  });
  await check('expired, revoked and downgraded-inviter links are rejected', async () => {
    const candidate = await actor('失效邀请测试');
    const expired = await invite(owner, a);
    await db.tenantInvite.update({ where: { id: expired.id }, data: { expiresAt: new Date(0) } });
    assert.ok((await request('/invites/accept', candidate, 'POST', { token: expired.token })).status >= 400);
    const revoked = await invite(owner, a);
    expectStatus(await request(`/tenants/${a.id}/invites/${revoked.id}`, owner, 'DELETE'), 200);
    assert.ok((await request('/invites/accept', candidate, 'POST', { token: revoked.token })).status >= 400);
    const downgraded = await invite(adminUser, a);
    await db.membership.update({ where: { tenantId_userId: { tenantId: a.id, userId: adminUser.id } }, data: { role: 'MEMBER' } });
    expectStatus(await request('/invites/accept', candidate, 'POST', { token: downgraded.token }), 403);
    await db.membership.update({ where: { tenantId_userId: { tenantId: a.id, userId: adminUser.id } }, data: { role: 'ADMIN' } });
    assert.equal(await db.membership.count({ where: { userId: candidate.id, tenantId: a.id } }), 0);
  });
  await check('simultaneous company creations cannot bypass one-company policy', async () => {
    const candidate = await actor('并发建企业测试');
    const results = await Promise.all(['企业甲', '企业乙'].map((name) => request('/tenants', candidate, 'POST', { name })));
    assert.equal(results.filter((row) => row.status === 201).length, 1, JSON.stringify(results));
    assert.equal(await db.membership.count({ where: { userId: candidate.id, tenant: { type: 'COMPANY' } } }), 1);
  });
  await check('A13 generation ownership remains fixed and job reads cannot cross tenant', async () => {
    const started = expectStatus(await request('/ai/generate', owner, 'POST', { content: '本次测试会议决定先完成企业隔离回归，再组织验收。', tenantId: a.id }), 201);
    expectStatus(await request('/tenants/active', owner, 'PATCH', { tenantId: owner.personal.id }), 200);
    let result;
    for (let i = 0; i < 60; i++) { result = expectStatus(await request(`/ai/generations/${started.id}`, owner), 200); if (['SUCCEEDED', 'FAILED'].includes(result.status)) break; await delay(100); }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal((await db.meeting.findUnique({ where: { id: result.meetingId } })).tenantId, a.id);
    expectStatus(await request(`/ai/generations/${started.id}`, outsider), 404);
    const job = await db.asrJob.create({ data: { tenantId: a.id, userId: reader.id, filename: 'qa.txt', storedPath: 'uploads/asr/qa-never-read.txt', sizeBytes: 20, provider: 'mock', status: 'SUCCEEDED', transcript: '企业内容' } });
    expectStatus(await request(`/asr/jobs/${job.id}`, outsider), 404);
    expectStatus(await request(`/asr/jobs/${job.id}`, outsider, 'DELETE'), 404);
    const personal = expectStatus(await request('/asr/jobs', reader), 200); assert.equal(personal.length, 0);
    reader.qaJobId = job.id;
  });
  await check('regeneration has one concurrent claim and retains resource tenant', async () => {
    const record = await meeting(owner, a, '重新生成并发测试');
    const results = await Promise.all([request(`/ai/regenerate/${record.id}`, owner, 'POST', {}), request(`/ai/regenerate/${record.id}`, owner, 'POST', {})]);
    assert.deepEqual(results.map((row) => row.status).sort((a, b) => a - b), [201, 409]);
    const regenerated = await db.meeting.findUnique({ where: { id: record.id } });
    assert.equal(regenerated.tenantId, a.id);
    assert.equal(regenerated.status, 'READY');
    assert.match(regenerated.summary, /测试纪要/);
    assert.ok(regenerated.updatedAt >= record.updatedAt);
    await db.meeting.update({ where: { id: record.id }, data: { status: 'PROCESSING', updatedAt: new Date(Date.now() - 11 * 60000) } });
    expectStatus(await request(`/ai/regenerate/${record.id}`, owner, 'POST', {}), 201);
  });
  await check('A14 company administrators cannot mutate global accounts', async () => {
    expectStatus(await request(`/users/${reader.id}`, adminUser, 'PATCH', { isActive: false }, a.id), 403);
    expectStatus(await request(`/users/${reader.id}/password-reset`, adminUser, 'POST', {}, a.id), 403);
    expectStatus(await request(`/users/${reader.id}`, owner, 'DELETE', undefined, a.id), 403);
    assert.equal((await db.user.findUnique({ where: { id: reader.id } })).isActive, true);
  });
  await check('action capabilities match edit, reminder and self-review restrictions', async () => {
    const record = await meeting(owner, a, '操作入口权限验收');
    await db.meetingMember.create({ data: { meetingId: record.id, userId: reader.id } });
    const ordinary = await db.todo.create({ data: { meetingId: record.id, content: '只有要点勾选权限的成员不能改派或催办', assigneeUserId: owner.id, reviewerId: adminUser.id } });
    const reviewed = await db.todo.create({ data: { meetingId: record.id, content: '指定验收人可以催负责人', assigneeUserId: owner.id, reviewerId: reader.id } });
    const submitted = await db.todo.create({ data: { meetingId: record.id, content: '创建者不能验收自己的交付', assigneeUserId: owner.id, reviewerId: adminUser.id, status: 'SUBMITTED' } });
    const submission = await db.todoSubmission.create({ data: { todoId: submitted.id, submitterId: owner.id, reviewerId: adminUser.id, status: 'PENDING' } });
    const memberView = expectStatus(await request(`/meetings/${record.id}`, reader), 200);
    assert.equal(memberView.canEdit, false); assert.equal(memberView.canEditTodos, true);
    assert.equal(memberView.todos.find((item) => item.id === ordinary.id).canNudgeAssignee, false);
    assert.equal(memberView.todos.find((item) => item.id === reviewed.id).canNudgeAssignee, true);
    expectStatus(await request(`/meetings/todos/${ordinary.id}`, reader, 'PATCH', { content: '无权修改' }), 403);
    const ownerView = expectStatus(await request(`/meetings/${record.id}`, owner), 200);
    const ownSubmission = ownerView.todos.find((item) => item.id === submitted.id);
    assert.equal(ownSubmission.canReview, false); assert.equal(ownSubmission.canWithdraw, true); assert.equal(ownSubmission.canNudgeReviewer, true);
    expectStatus(await request(`/meetings/submissions/${submission.id}/accept`, owner, 'POST', {}), 403);
    const reviewerView = expectStatus(await request(`/meetings/${record.id}`, adminUser), 200);
    assert.equal(reviewerView.todos.find((item) => item.id === submitted.id).canReview, true);
    assert.equal(reviewerView.todos.find((item) => item.id === reviewed.id).canNudgeAssignee, false);
    await db.todo.update({ where: { id: submitted.id }, data: { reviewerId: reader.id } });
    const reassigned = expectStatus(await request(`/meetings/${record.id}`, reader), 200);
    assert.equal(reassigned.todos.find((item) => item.id === submitted.id).canReview, false, 'Pending delivery keeps the reviewer captured at submission');
  });
  const captureOwner = await actor('会议录入测试', a);
  const source = '会议讨论新的统一入口，决定由负责人完成核对。';
  async function newMeeting(title, scheduledAt = new Date().toISOString()) {
    return expectStatus(await request('/meetings/scheduled', captureOwner, 'POST', { title, scheduledAt, tenantId: a.id }), 201);
  }
  async function waitGeneration(id, who = captureOwner) {
    let result;
    for (let i = 0; i < 200; i++) {
      result = expectStatus(await request(`/ai/generations/${id}`, who), 200);
      if (['SUCCEEDED', 'FAILED'].includes(result.status)) return result;
      await delay(100);
    }
    throw new Error('Generation timeout: ' + JSON.stringify(result));
  }
  await check('unified creation supports now and scheduled; save and generation retain one meeting', async () => {
    const before = await db.meeting.count();
    const created = await newMeeting('现在开的会议');
    const future = await newMeeting('预约的会议', new Date(Date.now() + 86400000).toISOString());
    assert.equal(created.leaders[0].id, captureOwner.id);
    assert.equal(created.completionStatus, 'IN_PROGRESS');
    assert.equal(future.completionStatus, 'NOT_STARTED');
    assert.ok(future.scheduledAt);
    await db.meetingShare.create({ data: { meetingId: created.id, userId: reader.id, permission: 'READ', grantedById: captureOwner.id } });
    expectStatus(await request(`/meetings/${created.id}/content`, reader, 'PATCH', { content: source }), 403);
    expectStatus(await request('/ai/generate', reader, 'POST', { meetingId: created.id, content: source }), 403);
    expectStatus(await request('/ai/generate', outsider, 'POST', { meetingId: created.id, content: source }), 404);
    expectStatus(await request(`/meetings/${created.id}/content`, captureOwner, 'PATCH', { content: source }), 200);
    const [first, second] = await Promise.all([1, 2].map(() => request('/ai/generate', captureOwner, 'POST', { meetingId: created.id, content: source, tenantId: captureOwner.personal.id })));
    const one = expectStatus(first, 201); const two = expectStatus(second, 201);
    assert.equal(one.id, two.id, 'Repeated generation reuses a single task');
    expectStatus(await request(`/meetings/${created.id}/content`, captureOwner, 'PATCH', { content: '不得覆盖生成中的原文' }), 409);
    const result = await waitGeneration(one.id);
    assert.equal(result.status, 'SUCCEEDED'); assert.equal(result.meetingId, created.id);
    const saved = await db.meeting.findUnique({ where: { id: created.id } });
    assert.equal(saved.title, '现在开的会议'); assert.equal(saved.content, source); assert.equal(saved.tenantId, a.id);
    assert.equal(await db.meeting.count(), before + 2);
    expectStatus(await request(`/meetings/${created.id}/content`, captureOwner, 'PATCH', { content: '不要覆盖已有纪要' }), 409);
    expectStatus(await request('/ai/generate', captureOwner, 'POST', { meetingId: created.id, content: source }), 409);
  });
  await check('meeting uploads remain bound and enforce read, write and audio permissions', async () => {
    const created = await newMeeting('上传归属测试');
    const another = await newMeeting('另一场会议');
    const before = await db.meeting.count();
    await db.meetingShare.create({ data: { meetingId: created.id, userId: reader.id, permission: 'READ', grantedById: captureOwner.id } });
    async function upload(who, meetingId) {
      const form = new FormData(); form.append('file', new Blob([source], { type: 'text/plain' }), 'minutes.txt'); form.append('meetingId', String(meetingId));
      const response = await fetch(api + '/asr/jobs', { method: 'POST', headers: { Authorization: `Bearer ${who.token}`, 'X-Tenant-Id': who.personal.id }, body: form });
      return { status: response.status, body: await response.json() };
    }
    const job = expectStatus(await upload(captureOwner, created.id), 201);
    assert.equal(job.meetingId, created.id); assert.equal(job.transcript, source);
    assert.equal((await db.asrJob.findUnique({ where: { id: job.id } })).tenantId, a.id);
    assert.equal(expectStatus(await request(`/asr/jobs?meetingId=${created.id}`, reader), 200).length, 1);
    assert.equal(expectStatus(await request(`/asr/jobs?meetingId=${another.id}`, captureOwner), 200).length, 0);
    expectStatus(await upload(reader, created.id), 403);
    expectStatus(await upload(outsider, created.id), 404);
    expectStatus(await request(`/asr/jobs?meetingId=${created.id}`, outsider), 404);
    expectStatus(await request(`/asr/jobs/${job.id}`, reader, 'DELETE'), 403);
    await db.meeting.update({ where: { id: created.id }, data: { audioOpen: false } });
    expectStatus(await request(`/asr/jobs/${job.id}/audio`, reader), 403);
    assert.equal(await db.meeting.count(), before);
    expectStatus(await request(`/asr/jobs/${job.id}`, captureOwner, 'DELETE'), 200);
  });
  await check('recording readiness requires authentication and reports mock as unavailable', async () => {
    expectStatus(await request('/asr/status', null), 401);
    const status = expectStatus(await request('/asr/status', reader), 200);
    assert.equal(status.ready, false); assert.equal(status.checks.provider, false);
    assert.deepEqual(Object.keys(status).sort(), ['checks', 'message', 'provider', 'ready']);
  });
  await check('recording processing is permission scoped and mock data cannot become real minutes', async () => {
    const created = await newMeeting('录音整理权限测试');
    await db.meeting.update({ where: { id: created.id }, data: { audioUrl: 'uploads/qa-no-real-audio.flac' } });
    await db.meetingShare.create({ data: { meetingId: created.id, userId: reader.id, permission: 'READ', grantedById: captureOwner.id } });
    expectStatus(await request(`/asr/meetings/${created.id}/process`, reader, 'POST'), 403);
    expectStatus(await request(`/asr/meetings/${created.id}/process`, outsider, 'POST'), 404);
    expectStatus(await request(`/asr/meetings/${created.id}/process`, captureOwner, 'POST'), 400);
    assert.equal(await db.asrJob.count({ where: { meetingId: created.id } }), 0);
    assert.equal(expectStatus(await request(`/meetings/${created.id}`, captureOwner), 200).tenantId, a.id);
  });
  await check('failed recording guidance hides cloud diagnostics and retry keeps permission/configuration checks', async () => {
    const created = await newMeeting('失败整理提示验收');
    const audio = 'uploads/qa-never-read-failed.flac';
    await db.meeting.update({ where: { id: created.id }, data: { audioUrl: audio } });
    await db.meetingShare.create({ data: { meetingId: created.id, userId: reader.id, permission: 'READ', grantedById: captureOwner.id } });
    const job = await db.asrJob.create({ data: {
      userId: captureOwner.id, tenantId: a.id, meetingId: created.id, autoGenerate: true,
      sourceAudio: audio, storedPath: audio, filename: '录音.flac', sizeBytes: 10, provider: 'tencent',
      status: 'FAILED', transcript: null, baseContent: '',
      error: 'FailedOperation.UserNotRegistered [appid: private-account] https://internal.example?token=private-token',
    } });
    const visible = expectStatus(await request(`/asr/jobs/${job.id}`, reader), 200);
    assert.equal(visible.failure.code, 'SERVICE_NOT_ENABLED');
    assert.ok(visible.error.includes('无需重新上传'));
    assert.ok(!JSON.stringify(visible).includes('private-'));
    expectStatus(await request(`/asr/jobs/${job.id}`, outsider), 404);
    expectStatus(await request(`/asr/jobs/${job.id}/retry`, reader, 'POST'), 403);
    expectStatus(await request(`/asr/jobs/${job.id}/retry`, outsider, 'POST'), 404);
    // This server intentionally has mock ASR, so a speech retry must leave the saved job untouched.
    expectStatus(await request(`/asr/jobs/${job.id}/retry`, captureOwner, 'POST'), 400);
    assert.equal((await db.asrJob.findUnique({ where: { id: job.id } })).status, 'FAILED');
    const longText = '字'.repeat(10001);
    await db.asrJob.update({ where: { id: job.id }, data: { transcript: longText, error: '转写超过当前纪要的 10000 字上限' } });
    const retained = expectStatus(await request(`/asr/jobs/${job.id}`, captureOwner), 200);
    assert.equal(retained.transcript, longText); assert.equal(retained.failure.retryable, false);
    expectStatus(await request(`/asr/jobs/${job.id}/retry`, captureOwner, 'POST'), 400);
  });
  await check('saved real transcription resumes through the API without ASR and concurrent retries generate once', async () => {
    const created = await newMeeting('转写恢复纪要验收');
    const audio = 'uploads/qa-never-read-resume.flac';
    const text = '录音转写已完成，决定下周检查上线结果。';
    await db.meeting.update({ where: { id: created.id }, data: { audioUrl: audio } });
    const job = await db.asrJob.create({ data: {
      userId: captureOwner.id, tenantId: a.id, meetingId: created.id, autoGenerate: true,
      sourceAudio: audio, storedPath: audio, filename: '录音.flac', sizeBytes: 10, provider: 'tencent',
      status: 'FAILED', transcript: text, baseContent: '', error: 'AI temporarily unavailable',
    } });
    const attempts = await Promise.all([1, 2].map(() => request(`/asr/jobs/${job.id}/retry`, captureOwner, 'POST')));
    attempts.forEach(result => expectStatus(result, 201));
    let result;
    for (let i = 0; i < 100; i++) {
      result = expectStatus(await request(`/asr/jobs/${job.id}`, captureOwner), 200);
      if (['SUCCEEDED', 'FAILED'].includes(result.status)) break;
      await delay(150);
    }
    assert.equal(result.status, 'SUCCEEDED', result.error);
    assert.equal(result.transcript, text);
    assert.equal(await db.meetingGeneration.count({ where: { meetingId: created.id } }), 1);
    const saved = await db.meeting.findUnique({ where: { id: created.id } });
    assert.equal(saved.content, text); assert.equal(saved.tenantId, a.id); assert.ok(saved.summary);
    assert.equal(await db.meetingNotice.count({ where: { meetingId: created.id, kind: 'minutes-ready' } }), 1);
  });
  await check('recording pipeline reuses one task, generates in the same meeting and leaves one in-app notice', async () => {
    const { AsrService } = await import('../dist/asr/asr.service.js');
    const { AiService } = await import('../dist/ai/ai.service.js');
    const oldKey = process.env.DEEPSEEK_API_KEY, oldProvider = process.env.ASR_PROVIDER, oldPublicUrl = process.env.APP_PUBLIC_URL;
    process.env.DEEPSEEK_API_KEY = 'isolated-test-only'; process.env.ASR_PROVIDER = 'mock'; process.env.APP_PUBLIC_URL = 'https://example.test';
    const audioPath = `uploads/qa-recording-${Date.now()}.flac`;
    mkdirSync('uploads', { recursive: true }); writeFileSync(audioPath, 'QA audio is handled only by the in-process test provider');
    let createdJob;
    try {
      const created = await newMeeting('录音自动整理验收');
      await db.meeting.update({ where: { id: created.id }, data: { audioUrl: audioPath } });
      const actorContext = { id: captureOwner.id, name: captureOwner.name, phone: captureOwner.phone, role: 'USER', isActive: true,
        activeTenantId: captureOwner.personal.id, tenantRole: 'OWNER', tenantType: 'PERSONAL', memberships: [{ tenantId: a.id, role: 'MEMBER', type: 'COMPANY' }, { tenantId: captureOwner.personal.id, role: 'OWNER', type: 'PERSONAL' }] };
      const ai = new AiService(db);
      let calls = 0;
      ai.client = { chat: { completions: { create: async () => { calls++; return { choices: [{ message: { content: JSON.stringify({ summary: '完整录音生成的草稿', decisions: [], todos: [] }) } }] }; } } } };
      const service = new AsrService(db, { record: async () => {} }, ai);
      service.provider = { name: 'qa-in-process', submit: async () => ({ taskId: 'qa-1' }), poll: async () => ({ status: 'done', text: '录音确认本周完成验收。', durationSec: 12 }) };
      // This fixture uses an in-process provider and pre-converted input, independent of host tools.
      service.getReadiness = async () => ({ ready: true });
      const [one, two] = await Promise.all([service.processRecording(created.id, actorContext), service.processRecording(created.id, actorContext)]);
      createdJob = one.id; assert.equal(one.id, two.id);
      let job;
      for (let i = 0; i < 100; i++) { job = await db.asrJob.findUnique({ where: { id: one.id } }); if (['SUCCEEDED', 'FAILED'].includes(job.status)) break; await delay(150); }
      assert.equal(job.status, 'SUCCEEDED', job.error); assert.equal(calls, 1);
      const result = await db.meeting.findUnique({ where: { id: created.id } });
      assert.equal(result.tenantId, a.id); assert.equal(result.title, '录音自动整理验收'); assert.equal(result.minutesConfirmedAt, null);
      assert.equal(result.content, '录音确认本周完成验收。'); assert.equal(result.summary, '完整录音生成的草稿');
      const notices = await db.meetingNotice.findMany({ where: { meetingId: created.id, kind: 'minutes-ready' } });
      assert.equal(notices.length, 1); assert.equal(notices[0].tenantId, a.id); assert.ok(notices[0].emailedAt);
      await service.processRecording(created.id, actorContext); assert.equal(calls, 1);
      await service.remove(one.id, actorContext); assert.ok(existsSync(audioPath), 'Removing a processing job must retain the original audio'); createdJob = undefined;
    } finally {
      if (createdJob) { const row = await db.asrJob.findUnique({ where: { id: createdJob } }); if (row && existsSync(row.storedPath)) unlinkSync(row.storedPath); }
      if (existsSync(audioPath)) unlinkSync(audioPath);
      for (const [key, value] of [['DEEPSEEK_API_KEY', oldKey], ['ASR_PROVIDER', oldProvider], ['APP_PUBLIC_URL', oldPublicUrl]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  });
  await check('shared personal meeting generation retains its space and stays readable to the editor', async () => {
    const created = expectStatus(await request('/meetings/scheduled', captureOwner, 'POST', { title: '共享个人会议', scheduledAt: new Date().toISOString() }), 201);
    await db.meetingShare.create({ data: { meetingId: created.id, userId: outsider.id, permission: 'EDIT', grantedById: captureOwner.id } });
    const started = expectStatus(await request('/ai/generate', outsider, 'POST', { meetingId: created.id, content: source }), 201);
    assert.equal((await waitGeneration(started.id, outsider)).status, 'SUCCEEDED');
    assert.equal((await db.meeting.findUnique({ where: { id: created.id } })).tenantId, captureOwner.personal.id);
  });
  await check('failed generation preserves original source and retries on the same meeting', async () => {
    const created = await newMeeting('失败重试测试');
    const before = await db.meeting.count();
    failModel = true;
    try {
      const started = expectStatus(await request('/ai/generate', captureOwner, 'POST', { meetingId: created.id, content: source }), 201);
      assert.equal((await waitGeneration(started.id)).status, 'FAILED');
    } finally { failModel = false }
    const failed = await db.meeting.findUnique({ where: { id: created.id } });
    assert.equal(failed.status, 'FAILED'); assert.equal(failed.content, source);
    const retry = expectStatus(await request('/ai/generate', captureOwner, 'POST', { meetingId: created.id, content: source }), 201);
    assert.equal((await waitGeneration(retry.id)).meetingId, created.id);
    assert.equal(await db.meeting.count(), before);
    await db.meeting.update({ where: { id: created.id }, data: { summary: '', minutesVersion: 1 } });
    expectStatus(await request(`/meetings/${created.id}/content`, captureOwner, 'PATCH', { content: source }), 409);
  });
  await check('failed regeneration preserves previous decisions and tasks', async () => {
    const record = await meeting(captureOwner, a, '保留旧结论');
    await db.decision.create({ data: { meetingId: record.id, content: '保留的决策', sortOrder: 0 } });
    await db.todo.create({ data: { meetingId: record.id, content: '保留的行动项', sortOrder: 0 } });
    failModel = true;
    try { expectStatus(await request(`/ai/regenerate/${record.id}`, captureOwner, 'POST', {}), 500) }
    finally { failModel = false }
    assert.equal(await db.decision.count({ where: { meetingId: record.id } }), 1);
    assert.equal(await db.todo.count({ where: { meetingId: record.id } }), 1);
  });
  await checkMeetingConvenience({db,api,request,expectStatus,check,owner,reader,outsider,a,b,companyMeeting});
  await checkVideo({db,request,expectStatus,check,owner,reader,outsider,a});
  await check('A04/A09 removed members lose meeting, minutes, notices and owned job access immediately', async () => {
    expectStatus(await request(`/tenants/${a.id}/members/${reader.id}`, owner, 'DELETE'), 200);
    expectStatus(await request(`/meetings/${companyMeeting.id}`, reader), 404);
    expectStatus(await request(`/meetings/${companyMeeting.id}/minutes`, reader), 404);
    expectStatus(await request(`/asr/jobs/${reader.qaJobId}`, reader), 404);
    expectStatus(await request(`/asr/jobs/${reader.qaJobId}/audio`, reader), 404);
    expectStatus(await request('/inbox', reader, 'GET', undefined, a.id), 403);
    const ownInbox = expectStatus(await request('/inbox', reader), 200); assert.equal(ownInbox.notifications.length, 0);
  });
  console.log(`PASS ${passed} integration scenarios; database ${qaName}`);
  // Exercise the existing minutes workflow against the same fresh isolated DB.
  const review = spawn(process.execPath, ['test/minutes-review.integration.mjs'], {
    env: { ...env, REVIEW_QA_API: api }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let reviewLog = '';
  review.stdout.on('data', (chunk) => { reviewLog += chunk; });
  review.stderr.on('data', (chunk) => { reviewLog += chunk; });
  const reviewExit = await new Promise((resolve, reject) => { review.once('error', reject); review.once('exit', resolve); });
  assert.equal(reviewExit, 0, reviewLog);
  console.log('PASS existing minutes workflow: permissions, revision conflict, rollback, evidence, confirmation, history and workbench');
  if (process.argv.includes('--keep')) {
    mkdirSync('../tmp/tenant-qa', { recursive: true });
    writeFileSync('../tmp/tenant-qa/session.json', JSON.stringify({ database: qaName, api, phone: owner.phone, password, personalId: owner.personal.id, companyId: a.id, meetingId: companyMeeting.id }, null, 2));
    console.log('QA_READY API=3102; browser test account saved in tmp/tenant-qa/session.json');
    await new Promise(() => {});
  }
} catch (error) {
  console.error(error); console.error(serverLog.slice(-3000)); process.exitCode = 1;
} finally {
  server.kill(); model.close(); await db.$disconnect();
}
