import { describe, expect, it } from 'vitest';
import { type Box, nextIndex } from '@/ui/tv/FocusNav';

const box = (left: number, top: number, w: number, h: number): Box => ({
  left,
  top,
  right: left + w,
  bottom: top + h,
});

// 对阵画面：两行整宽的「◀ 值 ▶」设置，下面并排两个按钮（开始、回到菜单）
const opp = box(276, 365, 727, 48);
const points = box(255, 418, 771, 51);
const start = box(276, 491, 359, 56);
const home = box(645, 491, 359, 56);
const items = [opp, points, start, home];
const go = (from: Box, dir: 'up' | 'down' | 'left' | 'right') => {
  const others = items.filter((b) => b !== from);
  const i = nextIndex(from, others, dir);
  return i < 0 ? null : others[i];
};

describe('焦点按边移动', () => {
  it('并排的按钮之间左右切换，不会被上面整行宽的设置抢走', () => {
    expect(go(start, 'right')).toBe(home);
    expect(go(home, 'left')).toBe(start);
    expect(go(start, 'left')).toBeNull();
    expect(go(home, 'right')).toBeNull();
  });

  it('从整行宽的设置往下到排在前面的主按钮；最下面一行再往下不动', () => {
    expect(go(points, 'down')).toBe(start);
    expect(go(home, 'down')).toBeNull();
    expect(go(start, 'down')).toBeNull();
    expect(go(home, 'up')).toBe(points);
    expect(go(points, 'up')).toBe(opp);
  });

  it('选中的那一项放大了一点、和旁边的按钮重叠几个像素：照样能往右', () => {
    const bigStart = box(266, 486, 379, 66);
    const others = [opp, points, home];
    expect(others[nextIndex(bigStart, others, 'right')]).toBe(home);
  });
});
