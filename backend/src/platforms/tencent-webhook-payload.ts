import { createDecipheriv } from 'node:crypto';

export function decodeTencentWebhook(encoded: string, encodingKey?: string): string {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Invalid event encoding');
  const content = Buffer.from(encoded, 'base64');
  if (!encodingKey) return new TextDecoder('utf-8', { fatal: true }).decode(content);
  const key = Buffer.from(encodingKey + '=', 'base64');
  if (key.length !== 32 || !content.length || content.length % 16) throw new Error('Invalid event encryption');
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat([decipher.update(content), decipher.final()]));
}

export function normalizeTencentEvents(payload: Record<string, unknown>) {
  const eventType = typeof payload.event === 'string' ? payload.event : typeof payload.event_type === 'string' ? payload.event_type : 'unknown';
  const entries = Array.isArray(payload.payload) ? payload.payload : [payload];
  if (entries.length > 100) throw new Error('Too many callback entries');
  return entries.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid callback entry');
    const entry = item as Record<string, unknown>;
    const info = entry.meeting_info && typeof entry.meeting_info === 'object' ? entry.meeting_info as Record<string, unknown> : entry;
    return { eventType, index, payload: info };
  });
}
