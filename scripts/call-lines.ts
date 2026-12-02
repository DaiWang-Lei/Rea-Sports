/**
 * 打印裁判可能报到的每一段话和每种语言的声音（JSON：{ lines: { zh, en }, voices: { zh, en } }），
 * scripts/gen-calls.py 按这个生成人声。用法：pnpm tsx scripts/call-lines.ts
 */
import { allCallPhrases } from '../src/audio/callText';
import { CALL_VOICES } from '../src/audio/callVoices';

console.log(
  JSON.stringify({
    lines: { zh: allCallPhrases('zh'), en: allCallPhrases('en') },
    voices: CALL_VOICES,
  })
);
