/**
 * 电视界面的焦点：摇杆 / 方向键在一屏里的可选项（带 data-focus 的元素）之间移动，A 确定（等于点一下）、B 返回。
 * 往哪个方向移：按各项的边算（见 nextIndex），那边没有了就原地不动、低音一声。
 * 鼠标移上去也会选中（鼠标真的动了才算）。默认选中带 data-focus-default 的那一项（没有就第一项）。
 * 带 data-spin 的一项（「◀ 值 ▶」那样的设置）：左右不移动焦点，而是在它上面发一个 tv-spin 事件（detail = −1 / 1），
 * 由面板去改值；点 ◀ / ▶ 也一样。
 */
import type { NavDir } from '@/input/types';

export type UiSound = 'move' | 'ok' | 'back' | 'deny';

/** 键盘的方向键 */
export const KEY_NAV: Readonly<Record<string, NavDir>> = {
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
};

export interface FocusNavOptions {
  sound?: (k: UiSound) => void;
  /** B 返回；不给就没有返回 */
  onBack?: () => void;
}

export class FocusNav {
  current: HTMLElement | null = null;
  private items: HTMLElement[] = [];

  constructor(
    private readonly root: HTMLElement,
    private readonly opts: FocusNavOptions = {}
  ) {
    root.addEventListener('click', (e) => {
      const arrow = (e.target as Element).closest<HTMLElement>('[data-spin-dir]');
      const row = arrow?.closest<HTMLElement>('[data-spin]');
      if (!arrow || !row) return;
      e.stopPropagation();
      this.spin(row, Number(arrow.dataset.spinDir) as -1 | 1);
    });
    // 鼠标真的动了才跟着选中：面板刚出现在一动不动的鼠标下面时，焦点留在默认那一项
    root.addEventListener('pointermove', (e) => {
      if (!e.movementX && !e.movementY) return;
      const el = (e.target as Element).closest<HTMLElement>('[data-focus]');
      if (el && root.contains(el) && !el.hasAttribute('disabled')) this.focus(el, false);
    });
    this.refresh();
  }

  /** 这一屏的内容变了：重新找可选项（当前那一项还在就留着） */
  refresh(): void {
    this.items = [...this.root.querySelectorAll<HTMLElement>('[data-focus]')].filter(
      (el) => !el.hasAttribute('disabled') && el.getClientRects().length > 0
    );
    if (!this.current || !this.items.includes(this.current)) {
      const def =
        this.items.find((el) => el.hasAttribute('data-focus-default')) ?? this.items[0] ?? null;
      this.current = null;
      this.focus(def, false);
    }
  }

  focus(el: HTMLElement | null, sound = true): void {
    if (el === this.current) return;
    this.current?.classList.remove('tv-focused');
    this.current = el;
    el?.classList.add('tv-focused');
    // 在放不下、上下滚的一列里（设置）：滚到能看见这一项
    if (el?.parentElement?.closest('.tv-list')) el.scrollIntoView({ block: 'nearest' });
    if (sound && el) this.opts.sound?.('move');
  }

  move(dir: NavDir): void {
    this.refresh();
    const cur = this.current;
    if (!cur) return;
    if (cur.hasAttribute('data-spin') && (dir === 'left' || dir === 'right')) {
      this.spin(cur, dir === 'left' ? -1 : 1);
      return;
    }
    const others = this.items.filter((el) => el !== cur);
    const i = nextIndex(
      cur.getBoundingClientRect(),
      others.map((el) => el.getBoundingClientRect()),
      dir
    );
    if (i >= 0) this.focus(others[i]);
    else this.opts.sound?.('deny');
  }

  /** 改一项「◀ 值 ▶」设置 */
  private spin(row: HTMLElement, d: -1 | 1): void {
    this.opts.sound?.('move');
    row.dispatchEvent(new CustomEvent('tv-spin', { detail: d, bubbles: true }));
  }

  /** A：点一下当前这一项 */
  activate(): void {
    if (!this.current) return;
    this.opts.sound?.('ok');
    this.current.click();
  }

  /** B：返回（这一屏没有返回就不响） */
  back(): void {
    if (!this.opts.onBack) return;
    this.opts.sound?.('back');
    this.opts.onBack();
  }
}

/**
 * 按住方向连续移动：按下立刻走一步，0.4 秒后每 0.14 秒再走一步，松开就停
 * （键盘有自己的连发，摇杆和手机方向键用这个）
 */
export class NavRepeat {
  private timer = 0;
  private held: NavDir | null = null;

  constructor(private readonly step: (dir: NavDir) => void) {}

  press(dir: NavDir): void {
    this.release();
    this.held = dir;
    this.step(dir);
    this.timer = window.setTimeout(() => this.tick(), 400);
  }

  release(dir?: NavDir): void {
    if (dir && dir !== this.held) return;
    window.clearTimeout(this.timer);
    this.held = null;
  }

  private tick(): void {
    if (!this.held) return;
    this.step(this.held);
    this.timer = window.setTimeout(() => this.tick(), 140);
  }
}

/** 一项在屏幕上占的地方（像素） */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 选中的那一项会放大一点、弹一下：边上容这么多像素的重叠 */
const EDGE_SLACK = 8;
/** 中心对得齐差不到这么多像素算一样齐（排版的零头），取排在前面的 */
const ALIGN_SLACK = 24;

/**
 * 往 dir 方向挑下一项（返回下标，没有返回 −1）。按边算，不按中心算——中心算会被很宽的一项带偏
 * （比如整行宽的「◀ 值 ▶」设置，中心在面板正中，比旁边的按钮还「近」，按右就跳回上面那一行）：
 *  1. 只看完全在那个方向上的（它的近边越过了当前这一项的远边）；
 *  2. 和当前这一项在另一个方向上有重叠的（同一行 / 同一列）优先：不重叠的按隔开的距离加两倍罚分；
 *  3. 再看隔得多远；一样远取和当前这一项中心对得齐的；再一样取排在前面的（一般是主按钮）
 */
export function nextIndex(cur: Box, items: readonly Box[], dir: NavDir): number {
  const across = dir === 'left' || dir === 'right';
  const mid = (b: Box) => (across ? (b.top + b.bottom) / 2 : (b.left + b.right) / 2);
  let best = -1;
  let bestScore = Infinity;
  let bestOff = Infinity;
  items.forEach((b, i) => {
    const gap =
      dir === 'right'
        ? b.left - cur.right
        : dir === 'left'
          ? cur.left - b.right
          : dir === 'down'
            ? b.top - cur.bottom
            : cur.top - b.bottom;
    if (gap < -EDGE_SLACK) return;
    const apart = across
      ? Math.max(0, b.top - cur.bottom, cur.top - b.bottom)
      : Math.max(0, b.left - cur.right, cur.left - b.right);
    const score = Math.max(0, gap) + 2 * apart;
    const off = Math.abs(mid(b) - mid(cur));
    if (
      score < bestScore - 0.5 ||
      (Math.abs(score - bestScore) <= 0.5 && off < bestOff - ALIGN_SLACK)
    ) {
      best = i;
      bestScore = score;
      bestOff = off;
    }
  });
  return best;
}
