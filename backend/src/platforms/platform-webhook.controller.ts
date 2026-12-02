import { Body, Controller, Get, Headers, HttpCode, Post, Query, Res, UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { Public } from '../auth/auth.decorators';
import { verifyWebhookSignature } from './tencent-signature';
import { decodeTencentWebhook, normalizeTencentEvents } from './tencent-webhook-payload';
import { TencentTicketService } from './tencent-ticket.service';
import { PlatformEventService } from './platform-event.service';

@Controller('platforms/tencent')
export class PlatformWebhookController {
  constructor(private readonly events: PlatformEventService, private readonly tickets: TencentTicketService) {}

  private decode(data: string, headers: Record<string, string>) {
    const passed = verifyWebhookSignature({ token: process.env.TENCENT_MEETING_WEBHOOK_TOKEN?.trim() ?? '',
      timestamp: headers.timestamp ?? '', nonce: headers.nonce ?? '', signature: headers.signature ?? '', data });
    if (!passed) throw new UnauthorizedException('签名校验失败');
    try { return decodeTencentWebhook(data, process.env.TENCENT_MEETING_WEBHOOK_AES_KEY?.trim()); }
    catch { throw new UnauthorizedException('回调数据无法解密'); }
  }

  @Public()
  @Get('webhook')
  verifyUrl(@Query('check_str') checkStr: string, @Headers() headers: Record<string,string>, @Res() res: Response) {
    if (!checkStr) throw new UnauthorizedException('缺少 check_str');
    res.type('text/plain; charset=utf-8').send(this.decode(checkStr, headers));
  }

  @Public()
  @Post('webhook')
  @HttpCode(200)
  async receive(@Body() body: Record<string, unknown>, @Headers() headers: Record<string,string>, @Res() res: Response) {
    if (typeof body?.data !== 'string') throw new UnauthorizedException('回调格式不正确');
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(this.decode(body.data, headers));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error();
    } catch { throw new UnauthorizedException('回调格式或签名不正确'); }
    if (payload.event === 'common.sts-token') {
      // Consume credentials before event persistence. Never store raw STS payloads.
      if (Array.isArray(payload.payload)) for (const item of payload.payload) if (item?.token_info) this.tickets.receive(item.token_info);
    } else {
      const supported = new Set(['meeting.created', 'meeting.updated', 'meeting.canceled', 'meeting.end', 'recording.completed']);
      let entries: ReturnType<typeof normalizeTencentEvents>;
      try { entries = normalizeTencentEvents(payload); } catch { throw new UnauthorizedException('回调内容无效'); }
      const trace = typeof payload.trace_id === 'string' ? payload.trace_id : typeof payload.unique_sequence === 'string' ? payload.unique_sequence : body.data;
      for (const event of entries) {
        if (!supported.has(event.eventType)) continue;
        const externalEventId = createHash('sha256').update(`${event.eventType}:${trace}:${event.index}`).digest('hex');
        await this.events.ingest({ platform: 'tencent', eventType: event.eventType, externalEventId, payload: event.payload });
      }
    }
    res.type('text/plain').send('successfully received callback');
  }
}
