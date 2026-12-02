/**
 * 裁判报分的说法（纯逻辑）：每分打完先报发球方的分（乒乓球裁判的习惯），打平说「十平」，下一分能赢就加「局点」，
 * 打完报「比赛结束」和比分（赢的在前）；擦网报「重新发球」。
 * 报的是预先生成好的人声（scripts/gen-calls.py 按 allCallPhrases 一段段生成），一句话在逗号处分成几段（「十比九」「局点」），
 * 逗号处本来就停顿，分开生成再接起来听不出接缝，「局点」「比赛结束」也只用生成一遍。
 * 这里的文字就是那一段的名字，也是合成时念的字：中文直接写汉字数字（「三比二」，不用让合成去猜读法）；
 * 不说「重发」，因为「重」会被念成 zhòng。
 */
import type { MatchOptions } from '@/sim/MatchSim';
import { otherSide } from '@/sim/constants';
import { DRAW_AT, Scoring } from '@/sim/rally/Scoring';

export type CallLang = 'zh' | 'en';

export type Call =
  | { type: 'score'; server: number; receiver: number; gamePoint: boolean; tie: boolean }
  | { type: 'over'; winner: number; loser: number }
  | { type: 'let' };

const ZH = '零一二三四五六七八九';

/** 汉字数字（0..99）：十、十一、二十一 */
export function zhNumber(n: number): string {
  if (n < 10) return ZH[n];
  const tens = Math.floor(n / 10);
  return `${tens === 1 ? '' : ZH[tens]}十${n % 10 ? ZH[n % 10] : ''}`;
}

const EN_ONES = [
  'love',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const EN_TENS = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
];

/** 英文的分（0..99）：0 说 love */
export function enNumber(n: number): string {
  if (n < 20) return EN_ONES[n];
  const ones = n % 10;
  return `${EN_TENS[Math.floor(n / 10)]}${ones ? `-${EN_ONES[ones]}` : ''}`;
}

export function callText(c: Call, lang: CallLang): string {
  if (lang === 'zh') {
    const pair = (a: number, b: number) =>
      a === b ? `${zhNumber(a)}平` : `${zhNumber(a)}比${zhNumber(b)}`;
    if (c.type === 'let') return '重新发球';
    if (c.type === 'over') return `比赛结束，${pair(c.winner, c.loser)}`;
    if (c.tie) return `${zhNumber(c.server)}平`;
    return `${zhNumber(c.server)}比${zhNumber(c.receiver)}${c.gamePoint ? '，局点' : ''}`;
  }
  // 两个数之间空一格：合成时两个数各自重读，像裁判一个个报出来
  const pair = (a: number, b: number) =>
    a === b ? `${enNumber(a)} all` : `${enNumber(a)} ${enNumber(b)}`;
  if (c.type === 'let') return 'let';
  if (c.type === 'over') return `game, ${pair(c.winner, c.loser)}`;
  if (c.tie) return `${enNumber(c.server)} all`;
  return `${enNumber(c.server)} ${enNumber(c.receiver)}${c.gamePoint ? ', game point' : ''}`;
}

/** 一句话分成的几段（在逗号处分开） */
export function callPhrases(c: Call, lang: CallLang): string[] {
  return callText(c, lang).split(lang === 'zh' ? '，' : ', ');
}

/** 这一分打完报什么（sc = 已经加上这一分的记分）：打完了报结果，否则先报发球方 */
export function pointCall(sc: Scoring): Call {
  const s = sc.score;
  if (sc.result) {
    return { type: 'over', winner: Math.max(s.near, s.far), loser: Math.min(s.near, s.far) };
  }
  const server = sc.server();
  return {
    type: 'score',
    server: s[server],
    receiver: s[otherSide(server)],
    gamePoint: sc.gamePointFor !== null,
    tie: s.near === s.far && s.near >= sc.cfg.target - 1,
  };
}

/** 比赛的分制（写成表是为了以后加分制时这里会编译不过，提醒把新分制的句子也生成出来） */
const TARGETS = Object.keys({ 6: 0, 11: 0 } satisfies Record<
  NonNullable<MatchOptions['points']>,
  0
>).map(Number);

/** 比赛里可能报到的每一段：两种分制、谁先发球，从 0:0 打到分出胜负或平局的每个比分 */
export function allCallPhrases(lang: CallLang): string[] {
  const out = new Set(callPhrases({ type: 'let' }, lang));
  for (const target of TARGETS) {
    for (const firstServer of ['near', 'far'] as const) {
      const seen = new Set<string>();
      const walk = (near: number, far: number): void => {
        if (seen.has(`${near}:${far}`)) return;
        seen.add(`${near}:${far}`);
        const sc = new Scoring({ target, drawAt: DRAW_AT, firstServer });
        sc.score.near = near;
        sc.score.far = far;
        if (near + far > 0) for (const p of callPhrases(pointCall(sc), lang)) out.add(p);
        if (sc.result) return;
        walk(near + 1, far);
        walk(near, far + 1);
      };
      walk(0, 0);
    }
  }
  return [...out].sort();
}
