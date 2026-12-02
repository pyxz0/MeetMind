import { describeAsrFailure } from './asr-failure';

describe('ASR recovery guidance', () => {
  it.each([
    ['FailedOperation.UserNotRegistered', 'SERVICE_NOT_ENABLED', 'configure'],
    ['FailedOperation.ServiceIsolate', 'SERVICE_QUOTA_UNAVAILABLE', 'configure'],
    ['FailedOperation.UserHasNoAmount', 'SERVICE_QUOTA_UNAVAILABLE', 'configure'],
    ['FailedOperation.UserHasNoFreeAmount', 'SERVICE_QUOTA_UNAVAILABLE', 'configure'],
    ['AuthFailure.InvalidAuthorization', 'SERVICE_AUTH_FAILED', 'configure'],
    ['FailedOperation.CheckAuthInfoFailed', 'SERVICE_AUTH_FAILED', 'configure'],
    ['RequestLimitExceeded.UinLimitExceeded', 'SERVICE_BUSY', 'retry'],
    ['InternalError.ErrorDownFile', 'AUDIO_DOWNLOAD_FAILED', 'retry'],
  ])('maps %s while hiding account and signed URL details', (error, code, action) => {
    const result = describeAsrFailure(`${error} [appid: private-account] https://private.example/audio?token=private-token`);
    expect(result).toMatchObject({ code, action, retryable: true });
    expect(JSON.stringify(result)).not.toMatch(/private-account|private-token|private.example/);
  });
  it('does not blindly offer retries for changed source, long text or silent audio', () => {
    for (const error of ['录音或原文已被修改', '转写超过当前纪要的 10000 字上限', '未识别到有效语音', '会议记录不存在']) {
      expect(describeAsrFailure(error, true)).toMatchObject({ action: 'review_source', retryable: false });
    }
  });
  it('keeps unknown diagnostics private and distinguishes saved speech from pending speech', () => {
    expect(describeAsrFailure('internal URL secret')).toMatchObject({ code: 'TRANSCRIPTION_FAILED' });
    const result = describeAsrFailure('internal URL secret', true);
    expect(result).toMatchObject({ code: 'MINUTES_FAILED', action: 'retry' });
    expect(result.message).toContain('转写文本已保存');
    expect(result.message).not.toContain('secret');
  });
});
