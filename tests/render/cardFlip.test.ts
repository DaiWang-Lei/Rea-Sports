import { describe, expect, it } from 'vitest';
import { CardFlip } from '@/render/UmpireView';

describe('翻分牌', () => {
  it('每帧都给同一个比分：照样翻完，翻到一半换数字', () => {
    const f = new CardFlip(0);
    let scale = 1;
    let t = 10;
    // 得分那一帧给一次，之后每帧再给一遍（GameView 就是这样调的）
    for (let i = 0; i < 40; i++, t += 1 / 60) {
      f.set(1, true, t);
      scale = f.update(t);
      if (i === 5) expect(f.shown).toBe(0);
    }
    expect(f.shown).toBe(1);
    expect(scale).toBe(1);
  });

  it('不动画：马上换', () => {
    const f = new CardFlip(3);
    f.set(0, false, 0);
    expect(f.shown).toBe(0);
    expect(f.update(0)).toBe(1);
  });

  it('时间倒回去（换了一局）：直接翻完', () => {
    const f = new CardFlip(4);
    f.set(5, true, 100);
    f.update(100.05);
    expect(f.update(0.1)).toBe(1);
    expect(f.shown).toBe(5);
  });

  it('合上的时候又来了新比分：打开时就是最新的', () => {
    const f = new CardFlip(2);
    f.set(3, true, 0);
    f.update(0.1);
    f.set(4, true, 0.1);
    for (let t = 0.1; t < 1; t += 1 / 60) f.update(t);
    expect(f.shown).toBe(4);
  });
});
