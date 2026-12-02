import { isUtf8 } from 'node:buffer';

/** Multipart parsers default to Latin-1 for filename headers; browsers send UTF-8. */
export function decodeUploadFilename(name: string): string {
  // Already decoded Unicode must never pass through a lossy Latin-1 conversion.
  if ([...name].some((character) => character.codePointAt(0)! > 255)) return name;
  const bytes = Buffer.from(name, 'latin1');
  return isUtf8(bytes) ? bytes.toString('utf8') : name;
}
