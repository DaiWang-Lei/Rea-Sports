import { describe, expect, it } from 'vitest';
import { callText } from '@/audio/callText';

const s = (server: number, receiver: number, gamePoint = false, tie = false) =>
  ({ type: 'score', server, receiver, gamePoint, tie }) as const;

describe('裁判报分', () => {
  it('中文：先报发球方，打平说「平」，局点、比赛结束、重发', () => {
    expect(callText(s(3, 2), 'zh')).toBe('3比2');
    expect(callText(s(5, 3, true), 'zh')).toBe('5比3，局点');
    expect(callText(s(10, 10, false, true), 'zh')).toBe('10平');
    expect(callText({ type: 'over', winner: 6, loser: 4 }, 'zh')).toBe('比赛结束，6比4');
    expect(callText({ type: 'let' }, 'zh')).toBe('重发');
  });

  it('英文：0 说 love，数字用单词', () => {
    expect(callText(s(0, 2), 'en')).toBe('love-two');
    expect(callText(s(10, 9, true), 'en')).toBe('ten-nine, game point');
    expect(callText(s(5, 5, false, true), 'en')).toBe('five all');
    expect(callText({ type: 'over', winner: 11, loser: 7 }, 'en')).toBe('game, eleven-seven');
  });
});
