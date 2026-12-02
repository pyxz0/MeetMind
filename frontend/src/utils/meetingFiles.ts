type SourceFile = Pick<File, 'name' | 'size' | 'lastModified'>
const documents = new Set(['txt', 'md', 'docx', 'srt', 'vtt'])
const media = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'amr', 'mp4', 'mov', 'mkv', 'webm', 'm4v'])
const mb = 1024 * 1024

/** Same limits for creation, drag/drop and existing-meeting uploads. The server also validates. */
export function validateMeetingFile(file: SourceFile, batch: SourceFile[] = []): string {
  const extension = file.name.trim().toLowerCase().match(/\.([^.]+)$/)?.[1] ?? ''
  if (!documents.has(extension) && !media.has(extension)) return '不支持此格式，请选择音视频或 TXT、MD、DOCX、SRT、VTT 文件'
  if (!Number.isFinite(file.size) || file.size <= 0) return '文件为空，请重新选择'
  if (documents.has(extension) && file.size > 10 * mb) return '文本、字幕和 DOCX 文件每份不能超过 10MB'
  if (file.size > 300 * mb) return '音视频文件每份不能超过 300MB'
  if (batch.some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) return '这份文件已在本批列表中'
  if (batch.length >= 20) return '每批最多选择 20 份文件'
  if (batch.reduce((size, item) => size + item.size, file.size) > 600 * mb) return '本批文件总量不能超过 600MB'
  return ''
}
