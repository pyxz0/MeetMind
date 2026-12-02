import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { extname } from 'node:path';
const exec = promisify(execFile);
let queue: Promise<void> = Promise.resolve();

/** Convert browser WebM/Opus to a format accepted by Tencent file ASR. No shell involved. */
export function normalizeRecording(input: string, output: string): Promise<void> {
  const result = queue.then(() => convert(input, output));
  queue = result.catch(() => undefined);
  return result;
}

async function convert(input: string, output: string): Promise<void> {
  try {
    await exec(process.env.FFMPEG_PATH?.trim() || 'ffmpeg', [
      '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-threads', '1', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'flac', '-threads', '1', output,
    ], { windowsHide: true, timeout: 10 * 60 * 1000, maxBuffer: 1024 * 1024 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(code === 'ENOENT' ? '服务器未安装 FFmpeg，录音已保留；请配置后重试整理。' : `录音格式转换失败（${extname(input)}），录音已保留，可下载检查后重试。`);
  }
}
