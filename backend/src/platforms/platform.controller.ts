import { Controller, Get, Inject, Param, ParseIntPipe, Post } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/auth.decorators';
import { PlatformEventService } from './platform-event.service';
import { PLATFORM_PROVIDER } from './platform-core.module';
import type { MeetingPlatformProvider } from './platform-provider';

/**
 * 平台接入状态。
 *
 * 前端需要知道「腾讯会议到底能不能用」才好决定要不要显示同步勾选框 ——
 * 没配置却给个勾选框，用户勾了发现没链接，比不显示更糟。
 */
@Controller('platforms')
export class PlatformController {
  constructor(
    @Inject(PLATFORM_PROVIDER)
    private readonly platform: MeetingPlatformProvider,
    private readonly events: PlatformEventService,
  ) {}

  @Get('meetings/:id/sync')
  meetingStatus(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) { return this.events.status(id, user); }

  @Post('meetings/:id/sync')
  sync(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) { return this.events.syncNow(id, user); }

  @Get('status')
  status(@CurrentUser() user: AuthenticatedUser) {
    const labels: Record<string, string> = {
      tencent: '腾讯会议',
      mock: '腾讯会议（模拟）',
    };

    return {
      /** tencent / mock / off */
      name: this.platform.name,
      /** 能否真正建会；false 时前端不显示同步入口 */
      enabled: this.platform.enabled && (this.platform.name !== 'tencent' || user.activeTenantId === process.env.TENCENT_MEETING_TENANT_ID?.trim()),
      label: labels[this.platform.name] ?? '',
    };
  }
}
