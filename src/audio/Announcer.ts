/**
 * 裁判的声音：用浏览器自带的朗读（不用录音、不用联网）。挑系统里对应语言的声音（Mac 上中文是婷婷 / 美嘉），
 * 新的一句会打断还没念完的上一句。浏览器不支持朗读时什么也不做。
 */
import type { CallLang } from './callText';

export function announce(text: string, lang: CallLang): void {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'zh' ? 'zh-CN' : 'en-US';
    const want = lang === 'zh' ? /^zh[-_]?(CN|Hans)?/i : /^en[-_]?(US|GB)?/i;
    const voices = synth.getVoices();
    u.voice =
      voices.find((v) => want.test(v.lang) && v.localService) ??
      voices.find((v) => want.test(v.lang)) ??
      null;
    u.rate = lang === 'zh' ? 1.05 : 1;
    synth.cancel();
    synth.speak(u);
  } catch {
    // 朗读出错不影响比赛
  }
}
