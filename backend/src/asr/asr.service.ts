import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  type OnModuleInit,
} from '@nestjs/common';
import { writeFile, unlink, copyFile, mkdir, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { AiService } from '../ai/ai.service';
import { normalizeRecording } from './normalize-audio';
import { getRecordingReadiness } from './recording-readiness';
import { describeAsrFailure } from './asr-failure';
import { importTranscript, MAX_TRANSCRIPT_CHARS } from './import-transcript';
import type { AsrJob } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../auth/auth.decorators';
import { canAccessTenantJob } from '../meetings/resource-scope';
import { assertCanRead, assertCanWrite, assertCanListenAudio } from '../meetings/meetings.access';
import {
  buildFileUrl,
  isAllowedFile,
  isTextFile,
  MAX_ASR_FILE_BYTES,
} from './asr-file-url';
import { createAsrProvider } from './providers';
import type { AsrProvider } from './providers/asr-provider';

/** 轮询间隔与总时长：一小时会议在腾讯云通常 2–5 分钟出结果 */
const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 30 * 60 * 1000;


const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

@Injectable()
export class AsrService implements OnModuleInit {
  private readonly logger = new Logger(AsrService.name);
  private readonly provider: AsrProvider;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ai: AiService,
  ) {
    this.provider = createAsrProvider();
  }

  /** Return only readiness flags and a user-facing message, never credentials. */
  getReadiness() {
    return getRecordingReadiness(this.provider.name);
  }

  /** Persist a separate input file so deleting an ASR job cannot delete the meeting recording. */
  async processRecording(meetingId: number, user: AuthenticatedUser) {
    const access = await assertCanWrite(this.prisma, user, meetingId);
    await assertCanListenAudio(this.prisma, user, meetingId);
    const meeting = await this.prisma.meeting.findUniqueOrThrow({ where: { id: meetingId } });
    if (!meeting.audioUrl) throw new BadRequestException('请先保存会议录音');
    const existing = await this.prisma.asrJob.findUnique({ where: { meetingId_sourceAudio: { meetingId, sourceAudio: meeting.audioUrl } } });
    if (existing) return this.toApi(existing);
    if (meeting.minutesVersion || meeting.summary?.trim() || meeting.status === 'PROCESSING') throw new ConflictException('会议已有纪要或正在整理，请在详情继续处理');
    if (this.provider.name === 'mock') throw new BadRequestException('录音已保存，但尚未配置真实转写服务。请配置 ASR 后再整理，或粘贴原文生成纪要。');
    const readiness = await this.getReadiness();
    if (!readiness.ready) throw new BadRequestException(readiness.message);
    const root = resolve(process.cwd(), 'uploads');
    const absolute = resolve(process.cwd(), meeting.audioUrl);
    if (!absolute.startsWith(root + sep)) throw new BadRequestException('录音路径无效');
    const path = `uploads/asr/${randomUUID()}${extname(absolute)}`;
    await mkdir(join(process.cwd(), 'uploads/asr'), { recursive: true });
    await copyFile(absolute, join(process.cwd(), path));
    let created = false;
    try {
      const job = await this.prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${meetingId}::bigint)`;
        const duplicate = await tx.asrJob.findUnique({ where: { meetingId_sourceAudio: { meetingId, sourceAudio: meeting.audioUrl! } } });
        if (duplicate) return duplicate;
        created = true;
        return tx.asrJob.create({ data: {
          meetingId, tenantId: access.tenantId, userId: user.id, filename: `会议录音${extname(absolute)}`,
          storedPath: path, sizeBytes: (await stat(absolute)).size, provider: this.provider.name,
          autoGenerate: true, sourceAudio: meeting.audioUrl, baseContent: meeting.content,
        } });
      });
      if (!created) await unlink(join(process.cwd(), path)).catch(() => undefined);
      else void this.run(job.id);
      return this.toApi(job);
    } catch (error) { await unlink(join(process.cwd(), path)).catch(() => undefined); throw error; }
  }

  async retryProcessing(id: number, user: AuthenticatedUser) {
    const job = await this.prisma.asrJob.findUnique({ where: { id } });
    if (!job?.meetingId) throw new NotFoundException('整理任务不存在');
    await assertCanWrite(this.prisma, user, job.meetingId);
    await assertCanListenAudio(this.prisma, user, job.meetingId);
    if (job.status !== 'FAILED') return this.toApi(job);
    if (job.provider === 'mock') throw new BadRequestException('示例转写不能用于正式纪要，请重新提交录音');
    const failure = describeAsrFailure(job.error, job.transcript !== null);
    if (!failure.retryable) throw new BadRequestException(failure.message);
    // Once speech is saved, retry only generation; ASR availability is irrelevant.
    if (job.transcript === null) {
      const readiness = await this.getReadiness();
      if (!readiness.ready) throw new BadRequestException(readiness.message);
    }
    const claimed = await this.prisma.asrJob.updateMany({ where: { id, status: 'FAILED' }, data: { status: 'PENDING', error: null, ...(job.transcript === null ? { provider: this.provider.name } : {}) } });
    if (claimed.count) void this.run(id);
    return this.findOne(id, user);
  }

  /** Re-load permissions after a long transcription; never trust an old request's membership. */
  private async processingUser(job: AsrJob): Promise<AuthenticatedUser> {
    const user = await this.prisma.user.findUnique({ where: { id: job.userId }, include: { memberships: { include: { tenant: true } } } });
    if (!user?.isActive) throw new Error('发起账号已停用，整理已停止');
    const memberships = user.memberships.filter(m => m.tenant.status === 'ACTIVE').map(m => ({ tenantId: m.tenantId, role: m.role, type: m.tenant.type }));
    const membership = memberships.find(m => m.tenantId === job.tenantId);
    const actor: AuthenticatedUser = { id: user.id, phone: user.phone, name: user.name, role: user.role, isActive: true,
      activeTenantId: job.tenantId, tenantRole: membership?.role ?? null, tenantType: membership?.type ?? 'PERSONAL', memberships };
    await assertCanWrite(this.prisma, actor, job.meetingId!);
    await assertCanListenAudio(this.prisma, actor, job.meetingId!);
    return actor;
  }

  private async generateFromRecording(job: AsrJob, transcript: string) {
    const actor = await this.processingUser(job);
    let generation = job.generationId ? await this.ai.getGenerationStatus(job.generationId, actor) : null;
    if (!generation || generation.status === 'FAILED') {
      const meeting = await this.prisma.meeting.findUniqueOrThrow({ where: { id: job.meetingId! } });
      const content = [transcript.trim(), job.baseContent?.trim() ? `补充记录：\n${job.baseContent.trim()}` : ''].filter(Boolean).join('\n\n');
      if (!transcript.trim()) throw new Error('未识别到有效语音，录音已保留，请检查后重试');
      if (content.length > 10000) throw new Error('转写超过当前纪要的 10000 字上限，请在会议文件中整理原文后生成；完整转写已保留。');
      if ((!job.sourceKey?.startsWith('platform-summary:') && meeting.audioUrl !== job.sourceAudio) || (meeting.content !== (job.baseContent ?? '') && meeting.content !== content)) {
        throw new Error('录音或原文已被修改，自动整理已停止，请核对会议文件中的转写结果。');
      }
      const started = await this.ai.startGeneration(content, actor, job.tenantId, job.meetingId!, { content: meeting.content, audioUrl: meeting.audioUrl });
      await this.prisma.asrJob.update({ where: { id: job.id }, data: { generationId: started.id } });
      generation = await this.ai.getGenerationStatus(started.id, actor);
    }
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (generation.status === 'PENDING' || generation.status === 'RUNNING') {
      if (Date.now() > deadline) throw new Error('纪要生成耗时较长，请稍后重试查询；任务和录音已保留。');
      await sleep(POLL_INTERVAL_MS);
      generation = await this.ai.getGenerationStatus(generation.id, await this.processingUser(job));
    }
    if (generation.status !== 'SUCCEEDED') throw new Error(generation.error || '纪要生成失败，请重试');
    await this.prisma.$transaction(async tx => {
      const updated = await tx.asrJob.updateMany({ where: { id: job.id, status: 'RUNNING' }, data: { status: 'SUCCEEDED', error: null } });
      if (updated.count) await tx.meetingNotice.create({ data: { userId: job.userId, tenantId: job.tenantId, meetingId: job.meetingId!, kind: 'minutes-ready', content: '会议资料已整理为纪要草稿，请核对摘要、决策和行动项。', emailedAt: new Date() } });
    });
  }

  onModuleInit() {
    /**
     * 启动日志必须能一眼看出用的是哪条通道：
     * mock 会把会议内容换成占位文本，配置错了比报错更难发现。
     */
    this.logger.log(`转写通道：${this.provider.name}`);

    void this.recoverStaleJobs();
  }

  /** 进程被杀时残留的任务标记失败，避免用户对着 PENDING 一直等 */
  private async recoverStaleJobs() {
    try {
      const affected = await this.prisma.asrJob.updateMany({
        where: { status: { in: ['PENDING', 'RUNNING'] } },
        data: { status: 'FAILED', error: '服务重启，任务中断；会议录音可在详情重试整理，上传文件可重新提交' },
      });

      if (affected.count > 0) {
        this.logger.warn(`启动自愈：${affected.count} 个转写任务标记为失败`);
      }
    } catch (error) {
      this.logger.error(
        `转写任务自愈失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * 上传后建任务。
   *
   * 纯文本文件不花转写费用，直接读进 transcript；
   * 音视频先落 PENDING，再丢给后台跑（与 AI 生成同样的「进程内异步」模式）。
   */
  async createFromUpload(
    user: AuthenticatedUser,
    file: {
      originalname?: string;
      storedPath: string;
      sizeBytes: number;
    },
    meetingId?: number,
    options?: { sourceKey: string; requireReal?: boolean },
  ) {
    const meeting = meetingId ? await assertCanWrite(this.prisma, user, meetingId) : null;
    const filename = (file.originalname ?? '').trim() || '未命名文件';

    if (!isAllowedFile(filename)) {
      throw new BadRequestException(
        '文件类型不支持，请上传音视频，或 TXT、MD、DOCX、SRT、VTT 逐字稿',
      );
    }

    if (file.sizeBytes > MAX_ASR_FILE_BYTES) {
      throw new BadRequestException('文件超过 300MB 上限');
    }

    const base = {
      userId: user.id,
      /**
       * 转写任务也要记空间归属。
       *
       * 不加这一列的话，任务详情接口只判「不是自己的 + 是管理员」，
       * A 企业的管理员就能读到 B 企业的任务、甚至删掉别人的录音文件。
       * 它同时是按企业统计 ASR 成本（按分钟计费）的前提。
       */
      tenantId: meeting?.tenantId ?? user.activeTenantId,
      meetingId: meetingId ?? null,
      filename: filename.slice(0, 255),
      storedPath: file.storedPath,
      sizeBytes: file.sizeBytes,
      provider: this.provider.name,
      sourceKey: options?.sourceKey ?? null,
    };

    if (isTextFile(filename)) {
      const absolute = join(process.cwd(), file.storedPath);
      let content: string;
      try { content = await importTranscript(absolute, filename); }
      catch (error) {
        if (error instanceof BadRequestException) throw error;
        throw new BadRequestException('文件无法读取，请确认文字编码为 UTF-8 或另存为 DOCX');
      }

      const job = await this.prisma.asrJob.create({
        data: {
          ...base,
          provider: 'text',
          status: 'SUCCEEDED',
          transcript: content,
        },
      });

      await this.audit.record(user, {
        tenantId: job.tenantId,
      action: 'asr.upload',
        resourceType: 'asr_job',
        resourceId: job.id,
        metadata: { filename: job.filename, sizeBytes: job.sizeBytes, mode: 'text' },
      });

      return this.toApi(job);
    }

    const job = await this.prisma.asrJob.create({
      data: { ...base, ...(options?.requireReal && this.provider.name === 'mock' ? { status: 'FAILED', provider: 'unconfigured', error: '尚未配置真实转写服务' } : { status: 'PENDING' }) },
    });

    await this.audit.record(user, {
      tenantId: job.tenantId,
      action: 'asr.upload',
      resourceType: 'asr_job',
      resourceId: job.id,
      metadata: { filename: job.filename, sizeBytes: job.sizeBytes, mode: 'asr' },
    });

    if (job.status === 'PENDING') void this.run(job.id);

    return this.toApi(job);
  }

  /**
   * 转写主流程：提交 → 轮询 → 落库。
   *
   * 整段都包在 try/catch 里：任何一步失败都要把任务标成 FAILED，
   * 否则前端会永远停在 RUNNING。
   */
  private async run(jobId: number) {
    let job = await this.prisma.asrJob.findUnique({ where: { id: jobId } });

    if (!job) return;

    try {
      if (job.autoGenerate) {
        if (job.provider === 'mock') throw new Error('示例转写不能用于正式纪要，请重新提交录音');
        await this.processingUser(job);
        await this.prisma.asrJob.update({ where: { id: job.id }, data: { status: 'RUNNING', error: null } });
        if (job.transcript !== null) {
          await this.generateFromRecording(job, job.transcript);
          return;
        }
        if (this.provider.name === 'mock') throw new Error('尚未配置真实转写服务');
      }
      if (this.provider.name !== 'mock') {
        if (!job.normalizedPath && extname(job.storedPath) !== '.flac') {
          const previousPath = job.storedPath;
          const converted = `uploads/asr/${randomUUID()}.flac`;
          try {
            await normalizeRecording(join(process.cwd(), previousPath), join(process.cwd(), converted));
            job = await this.prisma.asrJob.update({ where: { id: job.id }, data: {
              normalizedPath: converted,
            } });
          } catch (error) { await unlink(join(process.cwd(), converted)).catch(() => undefined); throw error; }
        }
      }
      const url = buildFileUrl(job.id);

      if (!url) {
        throw new Error('未配置 APP_PUBLIC_URL，转写服务无法拉取文件');
      }

      const format = extname(job.normalizedPath ?? job.storedPath).replace('.', '').toLowerCase();
      const { taskId } = await this.provider.submit(url, format);

      await this.prisma.asrJob.update({
        where: { id: job.id },
        data: { status: 'RUNNING', providerTaskId: taskId },
      });

      const deadline = Date.now() + POLL_TIMEOUT_MS;

      while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);

        const result = await this.provider.poll(taskId);

        if (result.status === 'running') continue;

        if (result.status === 'failed') {
          throw new Error(result.error ?? '转写失败');
        }

        await this.prisma.asrJob.update({
          where: { id: job.id },
          data: {
            status: job.autoGenerate ? 'RUNNING' : 'SUCCEEDED',
            transcript: result.text ?? '',
            durationSec: result.durationSec ?? null,
            error: null,
          },
        });
        if (job.autoGenerate) await this.generateFromRecording(job, result.text ?? '');
        return;
      }

      throw new Error('转写超时（30 分钟），请稍后重试或换更小的文件');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(`转写任务 ${job.id} 失败：${message}`);

      await this.prisma.asrJob
        .update({
          where: { id: jobId },
          data: { status: 'FAILED', error: message.slice(0, 1000) },
        })
        .catch(() => undefined);
    }
  }

  /** 任务详情：本人或管理员可看 */
  async findOne(id: number, user: AuthenticatedUser) {
    const job = await this.prisma.asrJob.findUnique({ where: { id } });

    if (!job) {
      throw new NotFoundException('转写任务不存在');
    }

    if (job.meetingId) {
      await assertCanRead(this.prisma, user, job.meetingId);
    } else if (!canAccessTenantJob(user, job)) {
      throw new NotFoundException('转写任务不存在');
    }

    return this.toApi(job);
  }

  /** 最近的上传记录（只含自己的） */
  async composeSources(meetingId: number, jobIds: number[], user: AuthenticatedUser) {
    const access = await assertCanWrite(this.prisma, user, meetingId);
    const jobs = await this.prisma.asrJob.findMany({ where: { id: { in: jobIds }, meetingId, tenantId: access.tenantId } });
    if (jobs.length !== jobIds.length) throw new NotFoundException('部分资料不属于当前会议或已删除');
    if (jobs.some(job => !['SUCCEEDED', 'FAILED'].includes(job.status) || !job.transcript?.trim())) {
      throw new BadRequestException('请等待全部资料完成转写，或移除没有有效文本的资料');
    }
    const byId = new Map(jobs.map(job => [job.id, job]));
    const content = jobIds.map((id, index) => `【资料 ${index + 1}：${byId.get(id)!.filename}】\n${byId.get(id)!.transcript}`).join('\n\n');
    if (content.length > MAX_TRANSCRIPT_CHARS) throw new BadRequestException('合并内容超过 20 万字，请分批整理');
    return { content, jobIds, requiresEditing: content.length > 10000 };
  }

  async listMine(user: AuthenticatedUser, meetingId?: number) {
    if (meetingId) await assertCanRead(this.prisma, user, meetingId);
    const jobs = await this.prisma.asrJob.findMany({
      where: meetingId ? { meetingId } : { userId: user.id, tenantId: user.activeTenantId },
      orderBy: { id: 'desc' },
      take: meetingId ? 100 : 20,
    });

    return jobs.map((job) => this.toApi(job));
  }

  /** Platform imports keep their own deduplication key and never replace the main recording. */
  async processImportedSources(meetingId: number, jobIds: number[], user: AuthenticatedUser) {
    const access = await assertCanWrite(this.prisma, user, meetingId);
    await assertCanListenAudio(this.prisma, user, meetingId);
    const sources = await this.prisma.asrJob.findMany({ where: { id: { in: jobIds }, meetingId, tenantId: access.tenantId } });
    if (sources.length !== jobIds.length || sources.some(j => j.status !== 'SUCCEEDED' || !j.transcript?.trim() || j.provider === 'mock')) {
      throw new BadRequestException('部分平台资料尚未完成真实转写，请在会议资料中处理后重试');
    }
    const composed = await this.composeSources(meetingId, jobIds, user);
    const sourceKey = `platform-summary:${createHash('sha256').update(composed.content).digest('hex')}`;
    const duplicate = await this.prisma.asrJob.findUnique({ where: { meetingId_sourceKey: { meetingId, sourceKey } } });
    if (duplicate) return duplicate.status === 'FAILED' ? this.retryProcessing(duplicate.id, user) : this.toApi(duplicate);
    const path = `uploads/asr/${randomUUID()}.txt`;
    await mkdir(join(process.cwd(), 'uploads/asr'), { recursive: true });
    await writeFile(join(process.cwd(), path), composed.content, 'utf8');
    let created = false;
    try {
      const job = await this.prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${meetingId}::bigint)`;
        const existing = await tx.asrJob.findUnique({ where: { meetingId_sourceKey: { meetingId, sourceKey } } });
        if (existing) return existing;
        const meeting = await tx.meeting.findUniqueOrThrow({ where: { id: meetingId } });
        if (meeting.minutesVersion || meeting.summary?.trim() || meeting.status === 'PROCESSING') {
          throw new ConflictException('平台资料已保存；会议已有纪要或正在整理，请在会议资料中核对后手动合并');
        }
        const result = await tx.asrJob.create({ data: { meetingId, tenantId: access.tenantId, userId: user.id,
          filename: '平台资料合并原文.txt', storedPath: path, sizeBytes: Buffer.byteLength(composed.content),
          provider: 'platform-transcript', sourceKey, autoGenerate: true, transcript: composed.content, baseContent: meeting.content } });
        created = true;
        return result;
      });
      if (created) void this.run(job.id); else await unlink(join(process.cwd(), path)).catch(() => undefined);
      return this.toApi(job);
    } catch (error) { await unlink(join(process.cwd(), path)).catch(() => undefined); throw error; }
  }

  /** 删除任务，同时清理磁盘文件 */
  async remove(id: number, user: AuthenticatedUser) {
    const job = await this.prisma.asrJob.findUnique({ where: { id } });

    if (!job) {
      throw new NotFoundException('转写任务不存在');
    }

    if (job.meetingId) {
      await assertCanWrite(this.prisma, user, job.meetingId);
    } else if (!canAccessTenantJob(user, job)) {
      throw new NotFoundException('转写任务不存在');
    }

    if (['PENDING', 'RUNNING'].includes(job.status)) throw new ConflictException('整理进行中，请完成后再删除');

    await this.prisma.asrJob.delete({ where: { id } });

    await unlink(join(process.cwd(), job.storedPath)).catch(() => undefined);
    if (job.normalizedPath) await unlink(join(process.cwd(), job.normalizedPath)).catch(() => undefined);

    return { deleted: true };
  }

  /** Playback is subject to the current user's meeting and audio permissions. */
  async assertAudioAccess(id: number, user: AuthenticatedUser) {
    const job = await this.findOne(id, user);
    if (job.meetingId) await assertCanListenAudio(this.prisma, user, job.meetingId);
  }

  private toApi(job: {
    id: number;
    meetingId: number | null;
    filename: string;
    sizeBytes: number;
    status: string;
    transcript: string | null;
    durationSec: number | null;
    error: string | null;
    provider: string;
    createdAt: Date;
    autoGenerate?: boolean;
    generationId?: number | null;
  }) {
    const failure = job.status === 'FAILED'
      ? describeAsrFailure(job.error, job.transcript !== null)
      : null;
    return {
      id: job.id,
      meetingId: job.meetingId,
      filename: job.filename,
      sizeBytes: job.sizeBytes,
      status: job.status,
      transcript: job.transcript,
      durationSec: job.durationSec,
      error: failure?.message ?? null,
      failure,
      provider: job.provider,
      autoGenerate: job.autoGenerate ?? false,
      generationId: job.generationId ?? null,
      /** 用户回听地址；服务商取文件使用单独的限时签名地址。 */
      fileUrl: `/asr/jobs/${job.id}/audio`,
      createdAt: job.createdAt.toISOString(),
    };
  }
}
