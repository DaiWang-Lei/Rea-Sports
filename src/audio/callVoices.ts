/**
 * 裁判的声音（设置里选）：scripts/gen-calls.py 用 Kokoro 预先生成，每个声音一个文件，放在 src/audio/calls/。
 * 名字是 Kokoro 的声音编号：z = 中文，a = 美式英语，b = 英式英语；第二个字母 f = 女声，m = 男声。
 * 每种语言排在第一个的是默认的。
 */
import type { CallLang } from './callText';

export const CALL_VOICES = {
  zh: [
    'zm_010',
    'zm_014',
    'zm_031',
    'zm_045',
    'zm_054',
    'zm_068',
    'zm_091',
    'zm_100',
    'zf_001',
    'zf_005',
    'zf_018',
    'zf_032',
    'zf_048',
    'zf_076',
    'zf_088',
  ],
  en: ['bm_george', 'bm_lewis', 'am_michael', 'af_heart', 'bf_emma'],
} as const satisfies Record<CallLang, readonly string[]>;

/** 每种语言选的声音 */
export type CallVoices = { [L in CallLang]: (typeof CALL_VOICES)[L][number] };
export type CallVoice = CallVoices[CallLang];

export const DEFAULT_VOICES: CallVoices = { zh: CALL_VOICES.zh[0], en: CALL_VOICES.en[0] };

/** 这个声音是哪种语言的 */
export function voiceLang(v: CallVoice): CallLang {
  return v.startsWith('z') ? 'zh' : 'en';
}

const KIND: Record<string, string> = {
  zm: '男声',
  zf: '女声',
  am: '美式男声',
  af: '美式女声',
  bm: '英式男声',
  bf: '英式女声',
};

/** 设置里显示的名字：男声 1、女声 2、英式男声 1、美式女声（同一类只有一个时不编号） */
export function voiceName(v: CallVoice): string {
  const kind = v.slice(0, 2);
  const same = (CALL_VOICES[voiceLang(v)] as readonly CallVoice[]).filter((x) =>
    x.startsWith(kind)
  );
  return same.length > 1 ? `${KIND[kind]} ${same.indexOf(v) + 1}` : KIND[kind];
}
