import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { documentXmlToText, importTranscript } from './import-transcript';

function zipDocument(xml: string) {
  const name = Buffer.from('word/document.xml'), body = Buffer.from(xml);
  let crc = 0xffffffff;
  for (const byte of body) { crc ^= byte; for (let bit=0; bit<8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  crc = (crc ^ 0xffffffff) >>> 0;
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt32LE(crc,14); local.writeUInt32LE(body.length,18); local.writeUInt32LE(body.length,22); local.writeUInt16LE(name.length,26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20,4); central.writeUInt16LE(20,6); central.writeUInt32LE(crc,16); central.writeUInt32LE(body.length,20); central.writeUInt32LE(body.length,24); central.writeUInt16LE(name.length,28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1,8); end.writeUInt16LE(1,10); end.writeUInt32LE(central.length+name.length,12); end.writeUInt32LE(local.length+name.length+body.length,16);
  return Buffer.concat([local,name,body,central,name,end]);
}
const doc = (content: string) => `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${content}</w:body></w:document>`;
describe('meeting source import', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'meetmind-import-')); });
  afterEach(async () => { await rm(dir, { recursive:true, force:true }); });
  it('imports DOCX paragraphs, speaker labels, escaped characters and timestamps', async () => {
    const path = join(dir, 'meeting.docx');
    await writeFile(path, zipDocument(doc('<w:p><w:r><w:t>00:01 张三：A &amp; B</w:t></w:r></w:p><w:p><w:r><w:t>决定周五验收</w:t></w:r></w:p>')));
    expect(await importTranscript(path,'meeting.docx')).toBe('00:01 张三：A & B\n决定周五验收');
  });
  it.each(['srt','vtt'])('preserves complete %s cues without flattening their timestamps', async ext => {
    const value = '1\n00:00:01.000 --> 00:00:03.000\n张三：确定周五交付。';
    const path = join(dir, `meeting.${ext}`); await writeFile(path, '\uFEFF'+value.replace(/\n/g,'\r\n'));
    expect(await importTranscript(path, `meeting.${ext}`)).toBe(value);
  });
  it('rejects encrypted/broken DOCX, external entities, oversized and empty text', async () => {
    const path = join(dir,'broken.docx'); await writeFile(path,'not zip');
    await expect(importTranscript(path,'broken.docx')).rejects.toThrow('DOCX');
    expect(() => documentXmlToText('<!DOCTYPE foo [<!ENTITY external SYSTEM "file:///private">]>'+doc('<w:p><w:r><w:t>&external;</w:t></w:r></w:p>'))).toThrow('外部声明');
    await writeFile(path,'字'.repeat(200001)); await expect(importTranscript(path,'long.txt')).rejects.toThrow('20 万字');
    await writeFile(path,'\n  '); await expect(importTranscript(path,'empty.txt')).rejects.toThrow('没有可导入');
    await writeFile(path,Buffer.from([0xff,0xfe,0xff])); await expect(importTranscript(path,'invalid.txt')).rejects.toThrow();
  });
});
