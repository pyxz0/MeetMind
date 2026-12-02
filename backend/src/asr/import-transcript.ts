import { BadRequestException } from '@nestjs/common';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { open, type ZipFile, type Entry } from 'yauzl';
import { SaxesParser } from 'saxes';

export const MAX_TRANSCRIPT_CHARS = 200_000;
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

function readDocumentXml(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    open(path, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (error, zip?: ZipFile) => {
      if (error || !zip) return reject(new BadRequestException('无法读取 DOCX，请确认文件未损坏或加密'));
      let found = false;
      let entries = 0;
      const fail = () => { zip.close(); reject(new BadRequestException('DOCX 内容过大或格式无效，请导出为 TXT 后上传')); };
      zip.on('error', fail);
      zip.on('end', () => { if (!found) reject(new BadRequestException('DOCX 中没有可读取的正文')); });
      zip.on('entry', (entry: Entry) => {
        if (++entries > 5000) return fail();
        if (entry.fileName !== 'word/document.xml') { zip.readEntry(); return; }
        found = true;
        if (entry.uncompressedSize > MAX_DOCUMENT_BYTES || entry.isEncrypted()) return fail();
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return fail();
          const chunks: Buffer[] = [];
          let bytes = 0;
          stream.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > MAX_DOCUMENT_BYTES) { stream.destroy(); fail(); return; }
            chunks.push(chunk);
          });
          stream.on('error', fail);
          stream.on('end', () => { zip.close(); resolve(Buffer.concat(chunks).toString('utf8')); });
        });
      });
      zip.readEntry();
    });
  });
}

export function documentXmlToText(xml: string): string {
  const parser = new SaxesParser({ xmlns: true });
  let inText = false;
  let text = '';
  const append = (value: string) => {
    text += value;
    if (text.length > MAX_TRANSCRIPT_CHARS) throw new BadRequestException('正文超过 20 万字，请拆分文件后导入');
  };
  parser.on('doctype', () => { throw new BadRequestException('不支持包含外部声明的文档'); });
  parser.on('opentag', tag => {
    if (!/wordprocessingml/.test(tag.uri)) return;
    if (tag.local === 't') inText = true;
    if (tag.local === 'tab') append('\t');
    if (tag.local === 'br') append('\n');
  });
  parser.on('text', value => { if (inText) append(value); });
  parser.on('closetag', tag => {
    if (!/wordprocessingml/.test(tag.uri)) return;
    if (tag.local === 't') inText = false;
    if (tag.local === 'p') append('\n');
  });
  try { parser.write(xml).close(); }
  catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException('DOCX 正文无法解析，请另存为 TXT 后上传');
  }
  return text.trim();
}

export async function importTranscript(path: string, filename: string): Promise<string> {
  if ((await stat(path)).size > MAX_DOCUMENT_BYTES) throw new BadRequestException('文本或 DOCX 文件上限为 10MB');
  const text = extname(filename).toLowerCase() === '.docx'
    ? documentXmlToText(await readDocumentXml(path))
    : new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path)).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text.trim()) throw new BadRequestException('文件中没有可导入的文字；扫描图片请先转换为文字');
  if (text.length > MAX_TRANSCRIPT_CHARS) throw new BadRequestException('正文超过 20 万字，请拆分文件后导入');
  // Subtitles are kept verbatim, including speaker labels, cue order and timestamps.
  return text;
}
