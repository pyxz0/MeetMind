import { RequireTenantContext } from '../auth/auth.decorators';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { createReadStream, mkdirSync, statSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { extname, join, relative } from 'node:path';
import { AsrService } from './asr.service';
import { decodeUploadFilename } from './upload-filename';
import { AsrMeetingDto, ComposeSourcesDto } from './asr.dto';
import { PrismaService } from '../common/prisma.service';
import {
  mimeOf,
  MAX_ASR_FILE_BYTES,
  verifyFileToken,
} from './asr-file-url';
import { PERMISSIONS } from '../auth/permissions';
import {
  CurrentUser,
  Public,
  RequirePermissions,
  type AuthenticatedUser,
} from '../auth/auth.decorators';

/** 上传落盘目录：与会议录音分开，便于单独限流与清理 */
const ASR_DIR = join(process.cwd(), 'uploads', 'asr');

/**
 * 用磁盘存储而不是内存：
 * 一小时的 mp3 动辄五六十 MB，300MB 上限塞进内存会把 2G 的机器打爆。
 */
const storage = diskStorage({
  destination: (_request, _file, callback) => {
    mkdirSync(ASR_DIR, { recursive: true });
    callback(null, ASR_DIR);
  },
  filename: (_request, file, callback) => {
    const extension = extname(file.originalname ?? '').toLowerCase();
    callback(null, `${randomUUID()}${extension}`);
  },
});

@Controller('asr')
export class AsrController {
  constructor(
    private readonly asrService: AsrService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('status')
  @RequirePermissions(PERMISSIONS.MEETING_READ_OWN)
  status() {
    return this.asrService.getReadiness();
  }

  /**
   * 上传录音 / 会议文件，创建转写任务。
   *
   * 立即返回任务（PENDING），转写在后台跑，前端轮询 GET /asr/jobs/:id。
   */
  @Post('jobs')
  @RequireTenantContext()
  @RequirePermissions(PERMISSIONS.MEETING_CREATE)
  @UseInterceptors(
    FileInterceptor('file', {
      storage,
      limits: { fileSize: MAX_ASR_FILE_BYTES },
    }),
  )
  async upload(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AsrMeetingDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('请选择要上传的文件');
    }

    try {
    return await this.asrService.createFromUpload(user, {
      originalname: decodeUploadFilename(file.originalname),
      // 相对 backend 运行目录保存，换机器后仍能定位
      storedPath: relative(process.cwd(), file.path).replace(/\\/g, '/'),
      sizeBytes: file.size,
    }, dto.meetingId);
    } catch (error) {
      await unlink(file.path).catch(() => undefined);
      throw error;
    }
  }

  /** 我的上传记录 */
  @Post('meetings/:id/process')
  @RequirePermissions(PERMISSIONS.MEETING_CREATE)
  process(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.asrService.processRecording(id, user);
  }

  @Post('jobs/:id/retry')
  @RequirePermissions(PERMISSIONS.MEETING_CREATE)
  retry(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.asrService.retryProcessing(id, user);
  }

  @Post('meetings/:id/compose')
  @RequirePermissions(PERMISSIONS.MEETING_CREATE)
  compose(@Param('id', ParseIntPipe) id: number, @Body() dto: ComposeSourcesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.asrService.composeSources(id, dto.jobIds, user);
  }

  /** 我的上传记录 */
  @Get('jobs')
  @RequireTenantContext()
  @RequirePermissions(PERMISSIONS.MEETING_READ_OWN)
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: AsrMeetingDto) {
    return this.asrService.listMine(user, query.meetingId);
  }

  /** 任务状态与转写结果 */
  @Get('jobs/:id')
  @RequirePermissions(PERMISSIONS.MEETING_READ_OWN)
  findOne(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.asrService.findOne(id, user);
  }

  @Delete('jobs/:id')
  @RequirePermissions(PERMISSIONS.MEETING_CREATE)
  remove(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.asrService.remove(id, user);
  }

  /** Browser playback uses current account permissions, never a provider URL. */
  @Get('jobs/:id/audio')
  async audio(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    await this.asrService.assertAudioAccess(id, user);
    return this.streamJob(id);
  }

  /**
   * 文件直出（带签名，不需要登录）。
   *
   * 转写服务商是按 URL 拉文件的，所以这条只能公开；
   * 安全性由「jobId + 过期时间 + HMAC」保证，一小时后自动失效。
   */
  @Public()
  @Get('files/:id/:token')
  async download(
    @Param('id', ParseIntPipe) id: number,
    @Param('token') token: string,
  ) {
    if (!verifyFileToken(id, token)) {
      throw new NotFoundException('文件不存在或链接已过期');
    }
    return this.streamJob(id, true);
  }

  private async streamJob(id: number, forProvider = false) {
    const job = await this.prisma.asrJob.findUnique({
      where: { id },
      select: { storedPath: true, normalizedPath: true, filename: true },
    });

    if (!job) {
      throw new NotFoundException('文件不存在或链接已过期');
    }

    const filePath = forProvider ? job.normalizedPath ?? job.storedPath : job.storedPath;
    const absolute = join(process.cwd(), filePath);

    try {
      statSync(absolute);
    } catch {
      throw new NotFoundException('文件已被清理');
    }

    return new StreamableFile(createReadStream(absolute), {
      type: mimeOf(filePath),
      disposition: `inline; filename*=UTF-8''${encodeURIComponent(job.filename.replace(/\.[^.]+$/, '') + extname(filePath))}`,
    });
  }
}
