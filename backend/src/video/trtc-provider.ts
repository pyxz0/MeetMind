import { Injectable } from '@nestjs/common';
import { createHash, createHmac } from 'node:crypto';
// Explicit official entry avoids the package's duplicate main fields. Secrets stay on the server.
const { Api } = require('tls-sig-api-v2/TLSSigAPIv2.js') as { Api: new (id: number, key: string) => {
  genUserSig(user: string, ttl: number): string;
  genPrivateMapKey(user: string, ttl: number, room: number, privileges: number): string;
} };
export const VIDEO_TICKET_SECONDS = 300;

@Injectable()
export class TrtcProvider {
  get ready() {
    const id = Number(process.env.TRTC_SDK_APP_ID);
    return process.env.TRTC_ENABLED === 'true' && Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff &&
      !!process.env.TRTC_SDK_SECRET_KEY?.trim() && process.env.TRTC_PRIVATE_MAP_KEY_ENABLED === 'true' &&
      !!process.env.TRTC_API_SECRET_ID?.trim() && !!process.env.TRTC_API_SECRET_KEY?.trim();
  }
  ticket(roomId: number, userId: string) {
    if (!this.ready) throw new Error('视频会议服务尚未配置');
    const sdkAppId = Number(process.env.TRTC_SDK_APP_ID);
    const signer = new Api(sdkAppId, process.env.TRTC_SDK_SECRET_KEY!.trim());
    return { sdkAppId, roomId, userId, userSig: signer.genUserSig(userId, VIDEO_TICKET_SECONDS),
      // Create, enter, publish microphone/camera/screen. No unrestricted room token.
      privateMapKey: signer.genPrivateMapKey(userId, VIDEO_TICKET_SECONDS, roomId, 255) };
  }
  async removeUser(roomId: number, userId: string) {
    const secretId = process.env.TRTC_API_SECRET_ID?.trim(), key = process.env.TRTC_API_SECRET_KEY?.trim();
    if (!secretId || !key) throw new Error('视频会议移出权限未配置');
    const body = JSON.stringify({ SdkAppId: Number(process.env.TRTC_SDK_APP_ID), RoomId: roomId, UserIds: [userId] });
    const time = Math.floor(Date.now() / 1000), date = new Date(time * 1000).toISOString().slice(0, 10);
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    const hmac = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest();
    const scope = `${date}/trtc/tc3_request`;
    const canonical = ['POST', '/', '', 'content-type:application/json; charset=utf-8\nhost:trtc.tencentcloudapi.com\n', 'content-type;host', hash(body)].join('\n');
    const signature = createHmac('sha256', hmac(hmac(hmac(`TC3${key}`, date), 'trtc'), 'tc3_request'))
      .update(['TC3-HMAC-SHA256', String(time), scope, hash(canonical)].join('\n')).digest('hex');
    const response = await fetch('https://trtc.tencentcloudapi.com', { method: 'POST', signal: AbortSignal.timeout(10000), body,
      headers: { Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`,
        'Content-Type': 'application/json; charset=utf-8', 'X-TC-Action': 'RemoveUser', 'X-TC-Version': '2019-07-22',
        'X-TC-Timestamp': String(time), 'X-TC-Region': 'ap-guangzhou' } });
    const data = await response.json() as { Response?: { Error?: { Code?: string }; RequestId?: string } };
    if (response.ok && data.Response?.Error?.Code === 'FailedOperation.RoomNotExist') return;
    if (!response.ok || data.Response?.Error || !data.Response?.RequestId) {
      throw new Error(`视频会议移出失败：${data.Response?.Error?.Code ?? response.status}`);
    }
  }
}
