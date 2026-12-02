import axios from 'axios';
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export function assertTencentDownloadUrl(raw: string) {
  const url = new URL(raw);
  const domains = ['myqcloud.com', 'tencent.com', 'qq.com', 'qcloud.com', 'tencent-cloud.cn'];
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') ||
      !domains.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) {
    throw new Error('平台文件下载地址不在受信任范围，请手动下载后导入');
  }
  return url;
}

/** Bound disk/memory usage; redirects cannot bypass the source allowlist. */
export async function downloadPlatformFile(raw: string, format: string, limit: number) {
  assertTencentDownloadUrl(raw);
  if (!/^[a-z0-9]{2,5}$/.test(format)) throw new Error('平台文件格式无效');
  const storedPath = `uploads/asr/${randomUUID()}.${format}`;
  const path = join(process.cwd(), storedPath);
  await mkdir(join(process.cwd(), 'uploads/asr'), { recursive: true });
  try {
    const response = await axios.get(raw, { responseType: 'stream', maxRedirects: 0, timeout: 120000,
      signal: AbortSignal.timeout(300000), headers: { 'Accept-Encoding': 'identity' } });
    if (Number(response.headers['content-length']) > limit) { response.data.destroy(); throw new Error('平台文件超过导入容量上限'); }
    let bytes = 0;
    const bounded = new Transform({ transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      callback(bytes > limit ? new Error('平台文件超过导入容量上限') : null, chunk);
    } });
    await pipeline(response.data, bounded, createWriteStream(path, { flags: 'wx' }));
    if (!bytes) throw new Error('平台返回了空文件');
    return { storedPath, sizeBytes: (await stat(path)).size };
  } catch (error) {
    await unlink(path).catch(() => undefined);
    if (axios.isAxiosError(error)) throw new Error('平台文件下载失败，请稍后重试同步或手动导入');
    throw error;
  }
}
