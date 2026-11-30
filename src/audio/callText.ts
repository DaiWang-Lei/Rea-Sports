/**
 * 裁判报分的说法（纯逻辑）：每分打完先报发球方的分（乒乓球裁判的习惯），打平说「X 平」，下一分能赢就加「局点」，
 * 打完报「比赛结束」和比分（赢的在前）；擦网重发报「重发」。中文用数字（朗读时念成「三比二」），英文用单词。
 */

export type CallLang = 'zh' | 'en';

export type Call =
  | { type: 'score'; server: number; receiver: number; gamePoint: boolean; tie: boolean }
  | { type: 'over'; winner: number; loser: number }
  | { type: 'let' };

const EN = [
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
  'twenty',
];
const en = (n: number) => EN[n] ?? String(n);

export function callText(c: Call, lang: CallLang): string {
  if (lang === 'zh') {
    if (c.type === 'let') return '重发';
    if (c.type === 'over') return `比赛结束，${c.winner}比${c.loser}`;
    if (c.tie) return `${c.server}平`;
    return `${c.server}比${c.receiver}${c.gamePoint ? '，局点' : ''}`;
  }
  if (c.type === 'let') return 'let';
  if (c.type === 'over') return `game, ${en(c.winner)}-${en(c.loser)}`;
  if (c.tie) return `${en(c.server)} all`;
  return `${en(c.server)}-${en(c.receiver)}${c.gamePoint ? ', game point' : ''}`;
}
