export type SourceEvidence = {
  quote: string;
  start: number;
  end: number;
};

/** 只接受原文中真实存在的连续片段，不做模糊匹配或补造时间戳。 */
export function locateEvidence(
  content: string,
  quote: unknown,
): SourceEvidence | null {
  if (typeof quote !== 'string' || !quote.trim()) return null;
  const text = quote.trim();
  if (text.length > 3000) return null;
  const start = content.indexOf(text);
  return start < 0 ? null : { quote: text, start, end: start + text.length };
}

export function readEvidence(
  content: string,
  value: unknown,
): SourceEvidence | null {
  if (!value || typeof value !== 'object') return null;
  const evidence = value as Partial<SourceEvidence>;
  if (
    typeof evidence.quote !== 'string' ||
    !evidence.quote.trim() ||
    !Number.isInteger(evidence.start) ||
    !Number.isInteger(evidence.end) ||
    evidence.start! < 0 ||
    evidence.end! <= evidence.start! ||
    evidence.end! > content.length ||
    content.slice(evidence.start, evidence.end) !== evidence.quote
  )
    return null;
  return evidence as SourceEvidence;
}

/** 引用是模型输出的辅助字段；模型漏填或编造引用时，保留“无依据”状态。 */
export function aiEvidence(
  content: string,
  evidence: unknown,
  kind: 'decision' | 'todo',
  index: number,
) {
  if (!Array.isArray(evidence)) return undefined;
  const item = evidence.find(
    (entry) => entry?.kind === kind && entry?.index === index,
  );
  return locateEvidence(content, item?.quote) ?? undefined;
}

export const EVIDENCE_PROMPT = `
额外输出 evidence 数组，为每条决策和待办提供原文依据。
格式：[{"kind":"decision","index":0,"quote":"原文中的连续片段"}]。
kind 为 decision 或 todo，index 是对应数组从 0 开始的位置。
quote 必须逐字复制用户提供的原文（保留标点），最长 3000 字。
没有直接依据就省略该条引用，禁止编造或把总结当作引文。`;
