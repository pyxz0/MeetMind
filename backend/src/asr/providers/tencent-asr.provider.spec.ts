import { TencentAsrProvider } from './tencent-asr.provider';

describe('Tencent file ASR protocol', () => {
  afterEach(() => jest.restoreAllMocks());
  const provider = () => new TencentAsrProvider({ secretId: 'test-id', secretKey: 'test-key', region: 'ap-guangzhou' });
  it('submits a URL using the official model/source fields', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ json: async () => ({ Response: { Data: { TaskId: 123 } } }) } as Response);
    expect(await provider().submit('https://example.test/signed.flac', 'flac')).toEqual({ taskId: '123' });
    const body = JSON.parse(fetcher.mock.calls[0][1]!.body as string);
    expect(body).toMatchObject({ EngineModelType: '16k_zh', SourceType: 0, Url: 'https://example.test/signed.flac' });
    expect(body).not.toHaveProperty('VoiceFormat'); expect(body).not.toHaveProperty('EngSerViceType');
  });
  it('reads Status and seconds from a completed response', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ json: async () => ({ Response: { Data: { Status: 2, Result: '会议原文', AudioDuration: 96.4 } } }) } as Response);
    expect(await provider().poll('123')).toEqual({ status: 'done', text: '会议原文', durationSec: 96 });
  });
  it('reports malformed status rather than polling until timeout', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ json: async () => ({ Response: { Data: {} } }) } as Response);
    await expect(provider().poll('123')).rejects.toThrow('无法识别');
  });
});
