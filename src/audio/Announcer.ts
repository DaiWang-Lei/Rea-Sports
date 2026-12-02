/**
 * 裁判的声音：预先生成好的人声（Kokoro 开源神经语音，见 scripts/gen-calls.py）。每个声音一个 MP3，所有段落拼在一起，
 * 外加一份索引（每段从第几秒开始、多长）。一句话按段接着放（「十比九」停一下「局点」），新的一句打断还没报完的。
 * 文件按需下载：开始比赛、在设置里换声音时下载、解码选中的那个。
 * 解开的声音很占内存（三分多钟的浮点数，二十来 MB），整页只留一个：换了声音就放掉旧的，换回来再从浏览器缓存里解。
 */
import { type Call, callPhrases } from './callText';
import { type CallVoice, voiceLang } from './callVoices';
import type { Sfx } from './Sfx';

type CallIndex = Record<string, [start: number, dur: number]>;
interface Loaded {
  buf: AudioBuffer;
  index: CallIndex;
}

const MP3 = import.meta.glob<string>('./calls/*.mp3', {
  query: '?url',
  import: 'default',
  eager: true,
});
const INDEX = import.meta.glob<CallIndex>('./calls/*.json', { import: 'default' });

/** 段与段之间多停一下（秒）：加上每段首尾留的一点空白，正好是念到逗号的停顿 */
const PAUSE = 0.15;
/** 按索引切的时候前后多带一点（秒）：MP3 编解码会让时间差几十毫秒；段落之间是空白，多带一点不会带上别的段 */
const PAD = 0.05;
/** 下载太慢，晚了这么多（秒）就不报了：已经是上一分的事了 */
const STALE = 1.5;
/**
 * 按文件本身的采样率解码（LAME 把 32 kbps 的单声道降到了 22.05 kHz）：解出来的浮点数按采样率算内存，
 * 不按输出设备的 48 kHz 解能省一半多；放的时候浏览器再转。解好的音频不属于哪个音频上下文，哪里都能放。
 */
const DECODE_RATE = 22050;

/** 现在解好（或正在解）的那一个声音 */
let current: { voice: CallVoice; data: Promise<Loaded | null> } | null = null;

function load(voice: CallVoice): Promise<Loaded | null> {
  if (current?.voice !== voice) current = { voice, data: fetchVoice(voice) };
  return current.data;
}

async function fetchVoice(voice: CallVoice): Promise<Loaded | null> {
  const url = MP3[`./calls/${voice}.mp3`];
  const index = INDEX[`./calls/${voice}.json`];
  if (!url || !index) return null;
  try {
    const [idx, bytes] = await Promise.all([
      index(),
      fetch(url).then((r) => {
        if (!r.ok) throw new Error(`${r.status} ${url}`);
        return r.arrayBuffer();
      }),
    ]);
    const buf = await new OfflineAudioContext(1, 1, DECODE_RATE).decodeAudioData(bytes);
    return { buf, index: idx };
  } catch {
    // 下载或解码失败：下次报的时候再试
    if (current?.voice === voice) current = null;
    return null;
  }
}

export class Announcer {
  private stops: (() => void)[] = [];
  /** 每报一句加 1：还在下载时又来了新的一句（或者叫停了），旧的那句就不报了 */
  private seq = 0;

  constructor(private readonly sfx: Sfx) {}

  /** 先下载、解码好（开始比赛、换声音时） */
  prepare(voice: CallVoice): void {
    void load(voice);
  }

  /** delay 秒后报这一句（声音还没下载好就等它，晚太多就不报） */
  async say(voice: CallVoice, c: Call, delay = 0): Promise<void> {
    const seq = ++this.seq;
    const due = performance.now() / 1000 + delay;
    const v = await load(voice);
    if (seq !== this.seq || !v) return;
    const segs = callPhrases(c, voiceLang(voice)).map((p) => v.index[p]);
    // 不在生成的段落里（比如不判平局的比赛打到了 21 分以上）就不报，不念半句
    if (segs.some((s) => !s)) return;
    const late = performance.now() / 1000 - due;
    if (late > STALE) return;
    this.hush();
    let t = Math.max(0, -late);
    for (const [start, dur] of segs) {
      this.stops.push(this.sfx.playClip(v.buf, start - PAD, dur + 2 * PAD, t));
      t += dur + PAUSE;
    }
  }

  /** 停掉正在报的，还在下载的那句也不报了 */
  hush(): void {
    this.seq++;
    for (const stop of this.stops) stop();
    this.stops = [];
  }
}
