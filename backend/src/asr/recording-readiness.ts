import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isIP } from 'node:net';

const exec = promisify(execFile);
let cached: { binary: string; expires: number; result: Promise<boolean> } | undefined;

export const hasPublicRecordingUrl = (value: string | undefined): boolean => {
  try {
    const url = new URL(value?.trim() || '');
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
    if (isIP(host) === 4) {
      const [a, b] = host.split('.').map(Number);
      return ![0, 10, 127, 169].includes(a) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168);
    }
    if (isIP(host) === 6) return host !== '::' && host !== '::1' && !/^(?:f[cd]|fe[89ab]|::ffff:)/i.test(host);
    return host.includes('.');
  } catch { return false; }
};

export const canRunFfmpeg = (): Promise<boolean> => {
  const binary = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
  if (cached?.binary === binary && cached.expires > Date.now()) return cached.result;
  const result = exec(binary, ['-version'], { windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024 })
    .then(({ stdout }) => stdout.startsWith('ffmpeg version ')).catch(() => false);
  cached = { binary, result, expires: Date.now() + 10_000 };
  return result;
};

/** Configuration checks only: this does not validate cloud credentials or public reachability. */
export async function getRecordingReadiness(provider: string, probe = canRunFfmpeg) {
  const checks = { provider: provider !== 'mock', publicUrl: hasPublicRecordingUrl(process.env.APP_PUBLIC_URL), ffmpeg: await probe() };
  const ready = Object.values(checks).every(Boolean);
  const message = !checks.provider ? '录音自动整理尚未启用，请联系管理员。你仍可保存录音或按文字生成纪要。'
    : !checks.publicUrl ? '录音转写的服务地址尚未就绪，请联系管理员。录音可先保存。'
    : !checks.ffmpeg ? '录音格式处理服务暂不可用，请联系管理员。录音可先保存。'
    : '录音整理已配置；转写结果以实际处理为准。';
  return { ready, provider, checks, message };
}
