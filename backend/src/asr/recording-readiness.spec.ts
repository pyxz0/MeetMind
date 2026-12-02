import { getRecordingReadiness, hasPublicRecordingUrl } from './recording-readiness';

describe('recording readiness', () => {
  const original = process.env.APP_PUBLIC_URL;
  afterEach(() => { if (original === undefined) delete process.env.APP_PUBLIC_URL; else process.env.APP_PUBLIC_URL = original; });

  it('accepts public HTTPS base URLs and refuses obvious local or credential-bearing addresses', () => {
    expect(hasPublicRecordingUrl('https://meetmind.example.com')).toBe(true);
    expect(hasPublicRecordingUrl('https://meetmind.example.com/meeting')).toBe(true);
    for (const url of [undefined, '', 'wrong', 'http://example.com', 'https://localhost', 'https://127.0.0.1', 'https://10.0.0.1', 'https://192.168.0.1', 'https://172.16.0.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://user:secret@example.com', 'https://example.com?key=secret']) {
      expect(hasPublicRecordingUrl(url)).toBe(false);
    }
  });
  it('never advertises mock transcription as ready even when other checks pass', async () => {
    process.env.APP_PUBLIC_URL = 'https://example.com';
    expect(await getRecordingReadiness('mock', async () => true)).toMatchObject({ ready: false, checks: { provider: false, publicUrl: true, ffmpeg: true } });
  });
  it('reports missing conversion and address configuration without exposing configuration values', async () => {
    process.env.APP_PUBLIC_URL = 'https://user:super-secret@example.com';
    const result = await getRecordingReadiness('tencent', async () => false);
    expect(result).toMatchObject({ ready: false, checks: { provider: true, publicUrl: false, ffmpeg: false } });
    expect(JSON.stringify(result)).not.toContain('super-secret');
  });
  it('marks configured services ready without claiming cloud connectivity was tested', async () => {
    process.env.APP_PUBLIC_URL = 'https://example.com';
    const result = await getRecordingReadiness('tencent', async () => true);
    expect(result.ready).toBe(true);
    expect(result.message).toContain('实际处理');
  });
});
