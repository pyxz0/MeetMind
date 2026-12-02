import { Injectable } from '@nestjs/common';

/** Short-lived credentials are kept only in process memory, never in event payloads/logs. */
@Injectable()
export class TencentTicketService {
  private ticket: { token: string; expires: number } | null = null;
  private pending: Promise<string> | null = null;
  receive(info: Record<string, unknown>) {
    const expires = Number(info.expire_ts) * (Number(info.expire_ts) < 1e12 ? 1000 : 1);
    if (typeof info.sts_token !== 'string' || !info.sts_token || !Number.isFinite(expires) || expires <= Date.now() || expires > Date.now() + 25 * 3600000) return;
    this.ticket = { token: info.sts_token, expires };
  }
  async get(requestTicket: () => Promise<unknown>) {
    const configured = process.env.TENCENT_MEETING_STS_TOKEN?.trim();
    if (configured) return configured;
    if (process.env.TENCENT_MEETING_STS_AUTO === 'false') return '';
    if (this.ticket && this.ticket.expires > Date.now() + 60000) return this.ticket.token;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      await requestTicket();
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (this.ticket && this.ticket.expires > Date.now() + 60000) return this.ticket.token;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      throw new Error('尚未收到腾讯会议访问票据，请检查 common.sts-token 回调配置后重试');
    })();
    try { return await this.pending; } finally { this.pending = null; }
  }
}
