import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  allCallPhrases,
  callPhrases,
  callText,
  enNumber,
  pointCall,
  zhNumber,
} from '@/audio/callText';
import { CALL_VOICES, voiceName } from '@/audio/callVoices';
import { DRAW_AT, Scoring } from '@/sim/rally/Scoring';

const s = (server: number, receiver: number, gamePoint = false, tie = false) =>
  ({ type: 'score', server, receiver, gamePoint, tie }) as const;

describe('裁判报分', () => {
  it('数字的读法', () => {
    expect([0, 2, 10, 11, 20, 21].map(zhNumber)).toEqual([
      '零',
      '二',
      '十',
      '十一',
      '二十',
      '二十一',
    ]);
    expect([0, 7, 19, 20, 21].map(enNumber)).toEqual([
      'love',
      'seven',
      'nineteen',
      'twenty',
      'twenty-one',
    ]);
  });

  it('中文：先报发球方，打平说「平」，局点、比赛结束、重新发球', () => {
    expect(callText(s(3, 2), 'zh')).toBe('三比二');
    expect(callText(s(5, 3, true), 'zh')).toBe('五比三，局点');
    expect(callText(s(10, 10, false, true), 'zh')).toBe('十平');
    expect(callText({ type: 'over', winner: 6, loser: 4 }, 'zh')).toBe('比赛结束，六比四');
    expect(callText({ type: 'over', winner: 20, loser: 20 }, 'zh')).toBe('比赛结束，二十平');
    expect(callText({ type: 'let' }, 'zh')).toBe('重新发球');
  });

  it('英文：0 说 love，数字用单词', () => {
    expect(callText(s(0, 2), 'en')).toBe('love two');
    expect(callText(s(10, 9, true), 'en')).toBe('ten nine, game point');
    expect(callText(s(5, 5, false, true), 'en')).toBe('five all');
    expect(callText({ type: 'over', winner: 11, loser: 7 }, 'en')).toBe('game, eleven seven');
  });

  it('一句话在逗号处分段', () => {
    expect(callPhrases(s(10, 9, true), 'zh')).toEqual(['十比九', '局点']);
    expect(callPhrases({ type: 'over', winner: 11, loser: 7 }, 'en')).toEqual([
      'game',
      'eleven seven',
    ]);
  });

  it('按记分报：发球方在前、局点、平分、比赛结束', () => {
    const sc = new Scoring({ target: 11, drawAt: DRAW_AT, firstServer: 'near' });
    const set = (near: number, far: number) => {
      sc.score.near = near;
      sc.score.far = far;
      return callText(pointCall(sc), 'zh');
    };
    // 3 分打完轮到远端发第 2 个球：远端的分在前
    expect(set(1, 2)).toBe('二比一');
    expect(set(10, 8)).toBe('八比十，局点');
    expect(set(10, 10)).toBe('十平');
    expect(set(11, 7)).toBe('比赛结束，十一比七');
    expect(set(20, 20)).toBe('比赛结束，二十平');
  });
});

describe('裁判的声音', () => {
  it('设置里的名字', () => {
    expect(voiceName('zm_010')).toBe('男声 1');
    expect(voiceName('zf_005')).toBe('女声 2');
    expect(voiceName('am_michael')).toBe('美式男声');
    expect(voiceName('bm_lewis')).toBe('英式男声 2');
  });

  // 生成的声音文件要能报出比赛里的每一句（改了说法或者分制，要重跑 scripts/gen-calls.py）
  for (const lang of ['zh', 'en'] as const) {
    for (const voice of CALL_VOICES[lang]) {
      it(`${voice} 有每一段`, () => {
        const index = JSON.parse(
          readFileSync(new URL(`../../src/audio/calls/${voice}.json`, import.meta.url), 'utf8')
        ) as Record<string, [number, number]>;
        const missing = allCallPhrases(lang).filter((p) => !index[p]);
        expect(missing).toEqual([]);
        for (const [start, dur] of Object.values(index)) {
          expect(start).toBeGreaterThan(0);
          expect(dur).toBeGreaterThan(0.2);
          expect(dur).toBeLessThan(3);
        }
      });
    }
  }
});
