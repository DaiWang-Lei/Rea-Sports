# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["kokoro>=0.9.4", "misaki[zh,en]>=0.9.4", "lameenc>=1.7", "numpy"]
# ///
"""
生成裁判报分的人声：src/audio/calls/<声音>.mp3（所有段落拼在一起）+ <声音>.json（每段的开始时间、长度，秒）。
要念的段落和声音都从游戏代码里来（scripts/call-lines.ts 打印 src/audio/callText.ts 的 allCallPhrases 和 callVoices.ts 的声音表），
改了报分的说法或者加了声音，重跑这个脚本。

合成用 Kokoro（https://github.com/hexgrad/kokoro，模型 Apache-2.0）：中文 hexgrad/Kokoro-82M-v1.1-zh，英文 hexgrad/Kokoro-82M。
第一次运行会从 Hugging Face 下载模型（各 300 多 MB）。

用法（Python 3.10–3.12）：
  python3.12 -m venv .venv-tts && .venv-tts/bin/pip install "kokoro>=0.9.4" "misaki[zh,en]>=0.9.4" lameenc
  .venv-tts/bin/python scripts/gen-calls.py            # 全部声音
  .venv-tts/bin/python scripts/gen-calls.py zm_010     # 只重做某几个
"""

import json
import subprocess
import sys
from pathlib import Path

import lameenc
import numpy as np

# 报分只用常见词，不需要 espeak 给生词注音；espeakng-loader 带的库在 Mac 上找不到它的数据会直接退出进程，所以关掉
from misaki import espeak


class _NoEspeak:
    def __init__(self, *args, **kwargs):
        raise RuntimeError('不用 espeak')


espeak.EspeakFallback = _NoEspeak

from kokoro import KModel, KPipeline  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'src/audio/calls'
SR = 24000
MODELS = {'zh': 'hexgrad/Kokoro-82M-v1.1-zh', 'en': 'hexgrad/Kokoro-82M'}
# 语速：比默认慢一点，裁判报分一个字一个字清楚
SPEED = 0.95
# 段落之间的静音（秒）：MP3 编解码会让时间前后差几十毫秒，留出空白，按索引切出来的一段不会带上邻段
GAP = 0.2
# 切掉首尾静音时，句首、句尾各留一点（秒）
HEAD, TAIL = 0.03, 0.08
# 每个声音统一到同样的响度（有声部分的均方根），峰值不超过 PEAK
RMS, PEAK = 0.1, 0.9
BITRATE = 32


def trim(wav: np.ndarray) -> np.ndarray:
    """切掉首尾的静音：10ms 窗口的均方根低于句中最响处的 3% 算静音"""
    win = int(SR * 0.01)
    n = len(wav) // win
    env = np.sqrt((wav[: n * win].reshape(n, win) ** 2).mean(axis=1))
    loud = np.nonzero(env > env.max() * 0.03)[0]
    a = max(0, loud[0] * win - int(SR * HEAD))
    b = min(len(wav), (loud[-1] + 1) * win + int(SR * TAIL))
    return wav[a:b]


def mp3(wav: np.ndarray) -> bytes:
    enc = lameenc.Encoder()
    enc.set_bit_rate(BITRATE)
    enc.set_in_sample_rate(SR)
    enc.set_channels(1)
    enc.set_quality(2)
    pcm = (np.clip(wav, -1, 1) * 32767).astype(np.int16).tobytes()
    return enc.encode(pcm) + enc.flush()


def main() -> None:
    info = json.loads(
        subprocess.run(
            ['npx', 'tsx', 'scripts/call-lines.ts'], cwd=ROOT, check=True, capture_output=True, text=True
        ).stdout
    )
    only = set(sys.argv[1:])
    OUT.mkdir(parents=True, exist_ok=True)
    for lang, voices in info['voices'].items():
        voices = [v for v in voices if not only or v in only]
        if not voices:
            continue
        lines = info['lines'][lang]
        model = KModel(repo_id=MODELS[lang]).eval()
        pipes: dict[str, KPipeline] = {}
        for voice in voices:
            # 中文用 z；英文按声音名的第一个字母：a = 美式、b = 英式
            code = 'z' if lang == 'zh' else voice[0]
            if code not in pipes:
                pipes[code] = KPipeline(lang_code=code, repo_id=MODELS[lang], model=model)
            pipe = pipes[code]
            clips = []
            for text in lines:
                parts = list(pipe(text, voice=voice, speed=SPEED))
                if not parts or any(not p.phonemes for p in parts):
                    raise SystemExit(f'{voice}：「{text}」没有念出来')
                clips.append(trim(np.concatenate([p.audio.numpy() for p in parts])))
            voiced = np.concatenate([c[np.abs(c) > 0.01] for c in clips])
            gain = min(RMS / np.sqrt((voiced**2).mean()), PEAK / max(np.abs(c).max() for c in clips))
            gap = np.zeros(int(SR * GAP), dtype=np.float32)
            parts, index, t = [gap], {}, GAP
            for text, clip in zip(lines, clips):
                index[text] = [round(t, 3), round(len(clip) / SR, 3)]
                parts += [clip * gain, gap]
                t += len(clip) / SR + GAP
            data = mp3(np.concatenate(parts))
            (OUT / f'{voice}.mp3').write_bytes(data)
            (OUT / f'{voice}.json').write_text(json.dumps(index, ensure_ascii=False, separators=(',', ':')) + '\n')
            print(f'{voice}: {len(lines)} 句，{t:.0f} 秒，{len(data) // 1024} KB', flush=True)


if __name__ == '__main__':
    main()
