import dotenv from 'dotenv';
import { createAsrProvider } from '../dist/asr/providers/index.js';
import { getRecordingReadiness } from '../dist/asr/recording-readiness.js';

dotenv.config({ path: ['.env', '../.env'], quiet: true });
try {
  const status = await getRecordingReadiness(createAsrProvider().name);
  console.log(`真实转写配置：${status.checks.provider ? '已启用' : '未启用，请设置 ASR_PROVIDER=tencent 及 TENCENT_SECRET_ID / TENCENT_SECRET_KEY'}`);
  console.log(`服务地址格式：${status.checks.publicUrl ? '通过' : '未通过，请设置 APP_PUBLIC_URL 为该后端对应的公网 HTTPS 地址'}`);
  console.log(`录音转码工具：${status.checks.ffmpeg ? '可用' : '不可用，请安装 FFmpeg 或设置 FFMPEG_PATH'}`);
  console.log('此检查不调用云端转写、不上传录音，也不验证密钥权限或外网连通性。');
  process.exitCode = status.ready ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
