import { aiEvidence, locateEvidence, readEvidence } from './minutes-evidence';

describe('纪要原文引用', () => {
  const content = '讨论开始。\n张三：周五交付接口。\n李四：同意。';
  it('记录可在原文中准确定位的字符偏移', () => {
    const evidence = locateEvidence(content, '张三：周五交付接口。')!;
    expect(content.slice(evidence.start, evidence.end)).toBe(evidence.quote);
    expect(readEvidence(content, evidence)).toEqual(evidence);
  });
  it.each(['张三承诺周五完成所有接口', '', '   ', null, 3])(
    '拒绝不存在或无效的引用 %p',
    (quote) => {
      expect(locateEvidence(content, quote)).toBeNull();
    },
  );
  it('原文发生变化时不把旧偏移当成可信引用', () => {
    expect(
      readEvidence('新的原文', locateEvidence(content, '李四：同意。')),
    ).toBeNull();
  });
  it('拒绝越界、空片段与异常偏移', () => {
    expect(readEvidence(content, { quote: '', start: 0, end: 0 })).toBeNull();
    expect(
      readEvidence(content, { quote: '。', start: -1, end: content.length }),
    ).toBeNull();
  });
  it('按条目类型和序号绑定，幻觉引用不入库', () => {
    const entries = [
      { kind: 'decision', index: 0, quote: '李四：同意。' },
      { kind: 'todo', index: 0, quote: '不存在的原文' },
    ];
    expect(aiEvidence(content, entries, 'decision', 0)?.quote).toBe(
      '李四：同意。',
    );
    expect(aiEvidence(content, entries, 'todo', 0)).toBeUndefined();
    expect(aiEvidence(content, entries, 'decision', 1)).toBeUndefined();
    expect(aiEvidence(content, undefined, 'decision', 0)).toBeUndefined();
  });
});
