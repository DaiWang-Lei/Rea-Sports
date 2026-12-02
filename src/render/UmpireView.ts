/**
 * 场边的裁判（网的位置、球台侧面）：一张小桌子，桌上一块两面的翻分牌，裁判站在桌子旁边（略靠远端，
 * 离近端镜头远一点：站在桌子后面时离镜头太近，显得很大、还被画面边缘切掉）。
 * 每分打完翻牌（数字翻一下换掉），裁判举起靠得分一方那一侧的手臂指过去。
 * 翻分牌朝着两边的球员：近端镜头看到的那面左边是近端的分、右边是远端的；远端（分屏时）看到的那面反过来。
 * 放在 −x 一侧（回放的转播机位在 +x 一侧，不挡镜头）。人物是自己画的简单 Q 版，和看台、选人物里的风格一致。
 * 坐标是仿真的（z 朝上），挂在 Renderer 的 root 下。
 */
import * as THREE from 'three';
import type { Side } from '@/sim/constants';

/** 桌子中心离球台中线多远（x）；裁判站在桌子旁边（往外 UMP_OUT、往远端 UMP_FAR） */
const DESK_X = -2.15;
const UMP_OUT = 0.1;
const UMP_FAR = 0.75;
const NEAR_COLOR = '#2f80ed';
const FAR_COLOR = '#e2583e';
/** 翻牌：一半时间合上、换数字、一半时间打开 */
const FLIP_S = 0.32;
/** 举手：抬起、停住、放下 */
const RAISE = { up: 0.25, hold: 1.3, down: 0.35 };

function mat(color: number, roughness = 0.7): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness });
}

function shadowed<T extends THREE.Mesh>(m: T): T {
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/**
 * 一块牌怎么翻（纯逻辑）：要显示的数字变了才翻，同一个数字重复给（每帧都会给一遍）不打断正在翻的；
 * 合上一半时换成新数字。时间倒回去（换了一局，仿真时间从头算）就直接翻完。
 */
export class CardFlip {
  /** 牌面上现在的数字 */
  shown: number;
  /** 翻完以后的数字 */
  private target: number;
  private t0 = NaN;

  constructor(v: number) {
    this.shown = this.target = v;
  }

  set(v: number, animate: boolean, t: number): void {
    if (v === this.target) return;
    this.target = v;
    if (!animate) {
      this.t0 = NaN;
      this.shown = v;
      return;
    }
    // 正在合上的牌接着合，打开时换上的就是新数字；已经在打开了就重新翻一次
    if (Number.isNaN(this.t0) || (t - this.t0) / FLIP_S >= 0.5) this.t0 = t;
  }

  /** 推进到时刻 t，返回牌面的纵向缩放（1 = 完全打开） */
  update(t: number): number {
    if (Number.isNaN(this.t0)) return 1;
    const k = (t - this.t0) / FLIP_S;
    if (k >= 0.5 || k < 0) this.shown = this.target;
    if (k >= 1 || k < 0) {
      this.t0 = NaN;
      return 1;
    }
    return Math.max(0.02, Math.abs(Math.cos(k * Math.PI)));
  }
}

/** 一块数字牌：彩色底、白色大数字 */
class NumberCard {
  readonly mesh: THREE.Mesh;
  private readonly canvas = document.createElement('canvas');
  private readonly tex: THREE.CanvasTexture;
  private readonly flip = new CardFlip(0);
  private drawn = -1;

  constructor(private readonly color: string) {
    this.canvas.width = 128;
    this.canvas.height = 128;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.3, 0.3),
      new THREE.MeshBasicMaterial({ map: this.tex })
    );
    this.draw();
  }

  set(v: number, animate: boolean, t: number): void {
    this.flip.set(v, animate, t);
    if (!animate) {
      this.mesh.scale.y = 1;
      this.draw();
    }
  }

  update(t: number): void {
    this.mesh.scale.y = this.flip.update(t);
    this.draw();
  }

  /** 牌面数字变了才重画 */
  private draw(): void {
    const v = this.flip.shown;
    if (v === this.drawn) return;
    this.drawn = v;
    const g = this.canvas.getContext('2d')!;
    g.fillStyle = this.color;
    g.fillRect(0, 0, 128, 128);
    g.fillStyle = '#ffffff';
    g.font = `900 ${v >= 10 ? 74 : 92}px -apple-system, "PingFang SC", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(v), 64, 70);
    this.tex.needsUpdate = true;
  }
}

export class UmpireView {
  readonly group = new THREE.Group();
  /** 翻分牌：近端看的那面 [近端, 远端]，远端看的那面 [远端, 近端] */
  private readonly cards: Record<'front' | 'back', [NumberCard, NumberCard]>;
  private readonly arms: Record<Side, THREE.Object3D>;
  private raiseSide: Side | null = null;
  private raiseT = NaN;
  private lastT = 0;

  constructor(root: THREE.Object3D) {
    root.add(this.group);
    this.group.position.set(DESK_X, 0, 0);

    // 桌子：深蓝桌面、白边
    const desk = shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.95, 0.72), mat(0x1f3a5f)));
    desk.position.z = 0.36;
    const top = shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.99, 0.04), mat(0xf4f6f8)));
    top.position.z = 0.74;
    this.group.add(desk, top);

    // 翻分牌：立在桌上，牌面朝着两边的球员（±y）
    const frame = shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.05, 0.38), mat(0x2b2d38)));
    frame.position.set(0, 0, 0.95);
    this.group.add(frame);
    const card = (color: string, x: number, face: 1 | -1): NumberCard => {
      const c = new NumberCard(color);
      c.mesh.position.set(x, face * 0.027, 0.95);
      // 平面默认朝 +z：转到朝 −y（近端）或 +y（远端）
      c.mesh.rotation.set(Math.PI / 2, face === 1 ? Math.PI : 0, 0);
      this.group.add(c.mesh);
      return c;
    };
    // 近端镜头朝 +y 看，左手是 −x；远端镜头朝 −y 看，左手是 +x
    this.cards = {
      front: [card(NEAR_COLOR, -0.17, -1), card(FAR_COLOR, 0.17, -1)],
      back: [card(FAR_COLOR, 0.17, 1), card(NEAR_COLOR, -0.17, 1)],
    };

    // 裁判：站在桌子旁边，面朝球台（+x）
    const ump = new THREE.Group();
    ump.position.set(-UMP_OUT, UMP_FAR, 0);
    this.group.add(ump);
    const trousers = mat(0x2b2d38);
    for (const y of [-0.08, 0.08]) {
      const leg = shadowed(
        new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.74, 10), trousers)
      );
      leg.rotation.x = Math.PI / 2;
      leg.position.set(0, y, 0.37);
      ump.add(leg);
    }
    const jacket = mat(0x1f3a5f);
    const torso = shadowed(new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.32, 4, 12), jacket));
    torso.rotation.x = Math.PI / 2;
    torso.position.z = 1.0;
    const shirt = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.22), mat(0xffffff, 0.5));
    shirt.position.set(0.171, 0, 1.06);
    shirt.rotation.set(Math.PI / 2, Math.PI / 2, 0);
    const skin = mat(0xf1c9a5, 0.6);
    const head = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.19, 24, 16), skin));
    head.position.z = 1.46;
    const hair = shadowed(
      new THREE.Mesh(
        new THREE.SphereGeometry(0.2, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
        mat(0x3a2a1f)
      )
    );
    hair.rotation.x = Math.PI / 2;
    hair.position.set(-0.02, 0, 1.48);
    const eyes = mat(0x1d1d1d, 0.4);
    for (const y of [-0.06, 0.06]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), eyes);
      eye.position.set(0.175, y, 1.47);
      ump.add(eye);
    }
    ump.add(torso, shirt, head, hair);
    // 手臂：肩膀处转，平时垂着
    const arm = (side: Side): THREE.Object3D => {
      const y = side === 'near' ? -0.22 : 0.22;
      const pivot = new THREE.Object3D();
      pivot.position.set(0, y, 1.2);
      const a = shadowed(new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.36, 4, 10), jacket));
      a.rotation.x = Math.PI / 2;
      a.position.z = -0.24;
      const hand = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.065, 12, 10), skin));
      hand.position.z = -0.47;
      pivot.add(a, hand);
      ump.add(pivot);
      return pivot;
    };
    this.arms = { near: arm('near'), far: arm('far') };
  }

  set visible(v: boolean) {
    this.group.visible = v;
  }

  /** 翻分牌上的比分（animate = 翻一下） */
  setScore(score: Record<Side, number>, animate = true): void {
    const t = this.lastT;
    this.cards.front[0].set(score.near, animate, t);
    this.cards.front[1].set(score.far, animate, t);
    this.cards.back[0].set(score.far, animate, t);
    this.cards.back[1].set(score.near, animate, t);
  }

  /** 这一分是 winner 的：举起靠他那一侧的手臂指过去 */
  point(winner: Side): void {
    this.raiseSide = winner;
    this.raiseT = this.lastT;
  }

  update(t: number): void {
    this.lastT = t;
    for (const c of [...this.cards.front, ...this.cards.back]) c.update(t);
    for (const side of ['near', 'far'] as const) {
      let k = 0;
      if (side === this.raiseSide && !Number.isNaN(this.raiseT)) {
        const e = t - this.raiseT;
        if (e < 0 || e > RAISE.up + RAISE.hold + RAISE.down) this.raiseSide = null;
        else if (e < RAISE.up) k = e / RAISE.up;
        else if (e < RAISE.up + RAISE.hold) k = 1;
        else k = 1 - (e - RAISE.up - RAISE.hold) / RAISE.down;
      }
      const ease = k * k * (3 - 2 * k);
      // 绕肩膀（前后轴 x）往外上方抬到 130°：近端一侧往 −y，远端一侧往 +y
      this.arms[side].rotation.x = (side === 'near' ? -1 : 1) * ease * 2.27;
    }
  }
}
