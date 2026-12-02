import { decodeUploadFilename } from './upload-filename';

describe('uploaded filenames', () => {
  it('recovers UTF-8 Chinese and emoji from multipart Latin-1 headers', () => {
    for (const name of ['验收逐字稿.txt', '产品评审会议（终稿）.docx', '会议🎙️.webm', 'café.txt']) {
      expect(decodeUploadFilename(Buffer.from(name, 'utf8').toString('latin1'))).toBe(name);
    }
  });
  it('preserves already decoded names, ASCII and genuine Latin-1', () => {
    for (const name of ['会议记录.txt', 'meeting.srt', 'café.txt', '会议🎙️.webm', '']) {
      expect(decodeUploadFilename(name)).toBe(name);
    }
  });
});
