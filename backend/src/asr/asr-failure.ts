export interface AsrFailure {
  code: string;
  message: string;
  action: 'configure' | 'retry' | 'review_source';
  retryable: boolean;
}

/** Map both old stored errors and new failures without exposing cloud account details. */
export function describeAsrFailure(error: string | null, hasTranscript = false): AsrFailure {
  const text = error ?? '';
  const failure = (code: string, message: string, action: AsrFailure['action'] = 'retry'): AsrFailure =>
    ({ code, message, action, retryable: action !== 'review_source' });

  if (text.includes('FailedOperation.UserNotRegistered')) {
    return failure('SERVICE_NOT_ENABLED', '录音转写服务尚未开通，请联系网站管理员开通语音识别服务后重试，无需重新上传录音。', 'configure');
  }
  if (/FailedOperation\.(ServiceIsolate|UserHasNoAmount|UserHasNoFreeAmount)/.test(text)) {
    return failure('SERVICE_QUOTA_UNAVAILABLE', '录音转写服务的账户余额或额度不足，请联系网站管理员处理后重试，无需重新上传录音。', 'configure');
  }
  if (/AuthFailure|UnauthorizedOperation|FailedOperation.CheckAuthInfoFailed/.test(text)) {
    return failure('SERVICE_AUTH_FAILED', '录音转写服务授权异常，请联系网站管理员检查服务配置后重试。', 'configure');
  }
  if (/RequestLimitExceeded/.test(text)) {
    return failure('SERVICE_BUSY', '录音转写服务繁忙，请稍后重试，无需重新上传录音。');
  }
  if (/(FailedOperation|InternalError).ErrorDownFile/.test(text)) {
    return failure('AUDIO_DOWNLOAD_FAILED', '转写服务暂时无法读取录音，请稍后重试；如果仍然失败，请联系网站管理员检查录音访问配置。');
  }
  if (/未安装 FFmpeg|未配置 APP_PUBLIC_URL|尚未配置真实转写服务/.test(text)) {
    return failure('SERVICE_NOT_CONFIGURED', '录音整理服务配置尚未完成，请联系网站管理员处理后重试，录音无需重新上传。', 'configure');
  }
  if (text.includes('录音格式转换失败')) {
    return failure('AUDIO_FORMAT_INVALID', '录音格式处理失败，请先回听或下载检查录音，必要时重新上传完整、清晰的音频。', 'review_source');
  }
  if (text.includes('10000 字上限')) {
    return failure('TRANSCRIPT_TOO_LONG', '完整转写已保留，但超过纪要生成的 10000 字上限。请查看转写文本，下载留存并精简后生成纪要。', 'review_source');
  }
  if (text.includes('录音或原文已被修改')) {
    return failure('SOURCE_CHANGED', '会议录音或原文已更新，自动整理已停止。请查看已保存的转写文本，核对后再保存或生成纪要。', 'review_source');
  }
  if (text.includes('未识别到有效语音')) {
    return failure('NO_SPEECH', '录音中未识别到有效语音，请先回听录音，补充文字或上传更清晰的录音后再整理。', 'review_source');
  }
  if (text.includes('示例转写不能用于正式纪要')) {
    return failure('DEMO_TRANSCRIPT', '示例转写不能用于正式纪要，请在真实转写服务配置完成后重新提交录音。', 'review_source');
  }
  if (/账号已停用|没有权限|无权|会议(?:记录)?不存在/.test(text)) {
    return failure('ACCESS_CHANGED', '会议权限或发起账号状态已变化，请联系会议负责人处理。', 'review_source');
  }
  return hasTranscript
    ? failure('MINUTES_FAILED', '转写文本已保存，纪要生成暂未完成。可以直接重试生成纪要，或查看、下载转写文本。')
    : failure('TRANSCRIPTION_FAILED', '录音转写暂未完成，请稍后重试；如果仍然失败，请联系网站管理员。');
}
