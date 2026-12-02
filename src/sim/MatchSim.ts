/**
 * 一局比赛的完整仿真（纯逻辑，固定 240Hz 步长，可无界面运行）：
 * 发球流程、球的物理、裁判、记分、电脑 AI、走位，以及给渲染/音效/震动用的事件队列。
 * 没有电脑的一方由人操作（HumanPlayer）：抛球、挥拍从外面送进来（humanToss / humanSwing）。
 */
import { cpuLevel, type CpuStyle } from '@/config/difficulty';
import { createTuning, type Tuning } from '@/config/tuning';
import { Rng } from '@/core/rng';
import { isFiniteVec, type Vec3, vec3 } from '@/core/vec3';
import { CpuBrain, type BrainHost } from './ai/CpuBrain';
import type { HitDecision, WhiffReason } from './ai/ShotPlanner';
import type { SwingFeatures, SwingInput, SwingOutcome } from './hit/HitResolver';
import { ballState, type BallEvent, type BallState, stepBall } from './ball/physics';
import { BALL, GRAVITY, otherSide, type Side, sideDir, SIM_DT, TABLE } from './constants';
import { HumanPlayer, type HumanMissReason, type HumanShot } from './players/HumanPlayer';
import {
  createPlayer,
  forehandSign,
  keepOffTable,
  type PlayerSim,
  readyPosition,
  serveHandPosition,
  type Stroke,
  COWER_DROP,
} from './players/PlayerSim';
import type { MoverLimits } from './players/Mover';
import { RemotePlayer } from './players/RemotePlayer';
import { tossPhysics, tossSpeed } from './players/serveToss';
import { type PointReason, Referee, type RefereeInput, type RefereeOutput } from './rally/Referee';
import { DRAW_AT, type GameResult, Scoring } from './rally/Scoring';
import {
  buildServe,
  buildShot,
  type ServeSpec,
  type ShotKind,
  type ShotSpec,
} from './shot/ShotSpec';

export interface MatchOptions {
  points?: 6 | 11;
  drawAt?: number | null;
  firstServer?: Side;
  seed?: number;
  /** 由电脑控制的一方及其等级（1..5）、打法 */
  cpu?: Partial<Record<Side, number>>;
  cpuStyle?: Partial<Record<Side, CpuStyle>>;
  handed?: Partial<Record<Side, 1 | -1>>;
  tune?: Tuning;
  /** 人类玩家的走位参数 */
  humanLimits?: MoverLimits;
  /** 人类玩家的宽容度 0..1 */
  leniency?: number;
  /**
   * 远程对打：这一边由对方的电脑控制。对方的击球在他自己那边判定，结果经网络传过来（remoteToss / remoteHit / remotePoint）。
   * 谁接球谁判：球朝对方飞的时候（我方击出、对方抛球）本机裁判不判分，等对方传来回球或这一分的结果
   */
  remote?: Side;
}

/** 对方传来的一拍（已换算成本机的坐标和仿真时间） */
export interface RemoteHit {
  /** 击球时刻（本机仿真时间） */
  at: number;
  p: Vec3;
  v: Vec3;
  w: Vec3;
  kind: ShotKind;
  serve: boolean;
  smash: boolean;
  oops: boolean;
  power: boolean;
  stroke: Stroke;
}

export type MatchEvent =
  | {
      type: 'hit';
      t: number;
      side: Side;
      /** 击球点 */
      p: Vec3;
      kind: ShotKind;
      speed: number;
      oops: boolean;
      smash: boolean;
      serve: boolean;
      rallyHits: number;
      /** 强力发球（在抛球最高点附近击中） */
      powerServe?: boolean;
      /** 人这一拍的时机、力度、旋转（电脑击球没有） */
      human?: HumanShot;
      /** 刚击出时球的状态、用的正反手（远程对打时发给对方） */
      state?: { p: Vec3; v: Vec3; w: Vec3 };
      stroke?: Stroke;
      /** 对方传来的击球（远程对打） */
      remote?: boolean;
    }
  | {
      type: 'whiff';
      t: number;
      side: Side;
      /** 人挥空的原因（未落台击球也会先给一个 whiff 事件，紧接着是失分），以及时机偏差（毫秒） */
      reason?: HumanMissReason | 'volley';
      timingMs?: number;
      stroke?: Stroke;
      serve?: boolean;
    }
  | { type: 'bounce'; t: number; side: Side; edge: boolean; impact: number; p: Vec3 }
  | { type: 'net'; t: number; part: 'cord' | 'body'; impact: number; p: Vec3 }
  | { type: 'floor'; t: number; impact: number; p: Vec3 }
  | { type: 'sideHit'; t: number; impact: number; p: Vec3 }
  /** 球落到接球方台面后没被接住，打到了接球人的脸上 / 身上（side = 被打中的人） */
  | { type: 'bodyHit'; t: number; side: Side; part: 'face' | 'body'; p: Vec3 }
  | { type: 'toss'; t: number; side: Side; height: number }
  | {
      type: 'point';
      t: number;
      winner: Side;
      reason: PointReason;
      score: Record<Side, number>;
      rallyHits: number;
      /** 对方判的（远程对打：不用再发回去） */
      remote?: boolean;
    }
  | { type: 'let'; t: number; remote?: boolean }
  /** 这一分被中断（暂停、手柄断开），不记分，重新发球 */
  | { type: 'replay'; t: number }
  | { type: 'gameOver'; t: number; result: Exclude<GameResult, null>; score: Record<Side, number> };

export type MatchPhase =
  | { kind: 'preServe'; server: Side; since: number }
  | { kind: 'toss'; server: Side; since: number; handZ: number }
  | { kind: 'play'; since: number }
  | { kind: 'pointOver'; winner: Side; reason: PointReason; since: number }
  | { kind: 'let'; since: number }
  | { kind: 'gameOver'; result: Exclude<GameResult, null>; since: number };

/** 正在飞的这一球的信息 */
export interface InFlight {
  hitter: Side;
  kind: ShotKind;
  popup: boolean;
  smash: boolean;
  serve: boolean;
  /** 强力发球：画面上带拖尾 */
  power?: boolean;
  /** 出手时刻 */
  t: number;
}

export interface MatchStats {
  hits: number;
  solverFailures: number;
  whiffs: number;
  /** 两次击球之间的间隔（秒） */
  hitIntervals: number[];
  pointDurations: number[];
  rallyLengths: number[];
  reasons: Partial<Record<PointReason, number>>;
  whiffReasons: Partial<Record<WhiffReason, number>>;
}

const DEFAULT_HUMAN_LIMITS: MoverLimits = { vMax: 3.4, aMax: 16, gain: 6, yFactor: 0.6 };
const LET_PAUSE = 1.2;
/**
 * 人的身体（球打到人用），和画面上的人物大致一样（站成准备姿势、膝盖微弯时），往球台方向偏 fwd 米：
 * 头是球（头心高 z、半径 r），躯干是竖着的胶囊（从 z0 到 z1、半径 r）；
 * 缩头弯腰躲扣杀时整个人矮 COWER_DROP 米（和画面上一样）
 */
const HEAD = { z: 1.4, r: 0.2 };
const TORSO = { z0: 0.78, z1: 1.22, r: 0.17 };
const BODY_FWD = 0.03;
/** 球从脸上弹开：法向留下多少速度、旋转留下多少 */
const FACE_BOUNCE = { e: 0.45, spin: 0.3 };
/** 轮到人发球后，多久可以抛球（秒）；抛球没打到、球落下后再等这么久 */
const HUMAN_TOSS_DELAY = 0.5;
const HUMAN_RETOSS_DELAY = 0.3;
const SIDES = ['near', 'far'] as const;
const IGNORE: SwingOutcome = { type: 'ignore' };

export class MatchSim implements BrainHost {
  readonly tune: Tuning;
  readonly rng: Rng;
  readonly scoring: Scoring;
  readonly referee = new Referee();
  readonly players: Record<Side, PlayerSim>;
  readonly brains: Partial<Record<Side, CpuBrain>> = {};
  readonly humans: Partial<Record<Side, HumanPlayer>> = {};
  readonly remotes: Partial<Record<Side, RemotePlayer>> = {};
  /** 远程对打里对方那一边 */
  readonly remoteSide: Side | null;
  /** 正在应用对方传来的结果：不压裁判 */
  private applyingRemote = false;
  readonly points: 6 | 11;

  t = 0;
  ball: BallState = ballState();
  /** 球是否在自由飞行（否则跟着发球手） */
  ballFree = false;
  phase: MatchPhase;
  inFlight: InFlight | null = null;
  rallyHits = 0;
  /** 渲染/音效/震动消费的事件队列 */
  events: MatchEvent[] = [];
  readonly stats: MatchStats = {
    hits: 0,
    solverFailures: 0,
    whiffs: 0,
    hitIntervals: [],
    pointDurations: [],
    rallyLengths: [],
    reasons: {},
    whiffReasons: {},
  };

  private lastBallEventT = 0;
  private lastHitT = NaN;
  private pointStartT = 0;
  private readonly ballEvents: BallEvent[] = [];

  constructor(opts: MatchOptions = {}) {
    this.tune = opts.tune ?? createTuning();
    this.rng = new Rng(opts.seed ?? 1);
    this.points = opts.points ?? 6;
    this.scoring = new Scoring({
      target: this.points,
      drawAt: opts.drawAt === undefined ? DRAW_AT : opts.drawAt,
      firstServer: opts.firstServer ?? 'near',
    });
    this.remoteSide = opts.remote ?? null;
    const mk = (side: Side): PlayerSim => {
      const level = opts.cpu?.[side];
      const isCpu = level !== undefined;
      const limits = isCpu
        ? this.cpuLimits(level)
        : this.paced(opts.humanLimits ?? DEFAULT_HUMAN_LIMITS);
      if (isCpu) this.brains[side] = new CpuBrain(side, level, this.rng, opts.cpuStyle?.[side]);
      else if (opts.remote === side) this.remotes[side] = new RemotePlayer(side);
      else {
        this.humans[side] = new HumanPlayer(side, this.rng, this.tune, this.windowMs, {
          leniency: opts.leniency,
        });
      }
      return createPlayer(side, opts.handed?.[side] ?? 1, isCpu, limits, this.tune);
    };
    this.players = { near: mk('near'), far: mk('far') };
    this.phase = { kind: 'preServe', server: this.scoring.server(), since: 0 };
    this.startPoint();
  }

  /** 节奏倍率（6 / 11 分制），每次读取都按当前参数（调参面板改了立即生效） */
  get pace(): number {
    return this.points === 11 ? this.tune.shot.pace11 : this.tune.shot.pace6;
  }

  /** 时机归一化窗口 H（毫秒） */
  get windowMs(): number {
    return this.points === 11 ? this.tune.timing.window11Ms : this.tune.timing.window6Ms;
  }

  private cpuLimits(level: number): MoverLimits {
    const lv = cpuLevel(level);
    return this.paced({
      vMax: lv.vMax,
      aMax: lv.aMax,
      gain: this.tune.mover.gain,
      yFactor: this.tune.mover.yFactor,
    });
  }

  /**
   * 走位限制跟着节奏缩放（速度 × pace、加速度 × pace²）：11 分制的球快 40%，要跑的距离没变，
   * 不跟着快的话两边都更容易跑不到位（电脑回出「哎呀」高球、人够不着），11 分制就不只是「更快」而是另一个游戏
   */
  private paced(l: MoverLimits): MoverLimits {
    const k = this.pace;
    return { ...l, vMax: l.vMax * k, aMax: l.aMax * k * k };
  }

  /** 调参面板改了参数：刷新开局时算好的东西（人的判定窗口、电脑的走位限制） */
  applyTuning(): void {
    for (const side of SIDES) {
      this.humans[side]?.applyTuning(this.tune, this.windowMs);
      const b = this.brains[side];
      if (b) Object.assign(this.players[side].limits, this.cpuLimits(b.level));
    }
  }

  player(side: Side): PlayerSim {
    return this.players[side];
  }

  get server(): Side {
    return this.scoring.server();
  }

  get result(): GameResult {
    return this.scoring.result;
  }

  /** 推进一个仿真步（1/240 秒） */
  tick(): void {
    const dt = SIM_DT;
    this.updatePhase();

    for (const side of SIDES) this.brains[side]?.tick(this);
    for (const side of SIDES) this.humans[side]?.tick(this);
    for (const side of SIDES) this.remotes[side]?.tick(this);
    for (const side of SIDES) {
      const p = this.players[side];
      p.mover.update(dt, p.limits);
      keepOffTable(p.mover, this.tune);
    }

    if (this.ballFree) this.stepBallOnce(this.t);
    else if (this.phase.kind === 'preServe') this.holdBall(this.phase.server);

    this.t += dt;
  }

  /** 球走一步（事件按时刻 t 算） */
  private stepBallOnce(t: number): void {
    this.ballEvents.length = 0;
    // 抛球那一段重力放慢（见 serve.tossGravity）
    const pp = this.phase.kind === 'toss' ? tossPhysics(this.tune) : this.tune.physics;
    stepBall(this.ball, SIM_DT, t, pp, this.rng, this.ballEvents);
    for (const e of this.ballEvents) this.onBallEvent(e);
    this.checkFace();
    if (!isFiniteVec(this.ball.p) || !isFiniteVec(this.ball.v)) {
      throw new Error(`球的状态出现非法数值 t=${t.toFixed(3)}`);
    }
    // 落地后基本静止就不再模拟
    if (this.ball.p.z <= 0.021 && Math.hypot(this.ball.v.x, this.ball.v.y, this.ball.v.z) < 0.05) {
      this.ballFree = false;
    }
  }

  // ---------------------------------------------------------------- 阶段流转

  private startPoint(): void {
    const server = this.scoring.server();
    this.phase = { kind: 'preServe', server, since: this.t };
    this.referee.reset(server);
    this.inFlight = null;
    this.rallyHits = 0;
    this.pointStartT = this.t;
    this.lastHitT = NaN;
    for (const side of SIDES) {
      const p = this.players[side];
      p.swing = null;
      p.cowering = false;
      const r = readyPosition(side, 0, this.tune);
      // 发球方：电脑随机站位，人站在中间偏正手一点
      let x = r.x;
      if (side === server) {
        x =
          this.humans[side] || this.remotes[side]
            ? 0.15 * forehandSign(p)
            : this.rng.uniform(-0.35, 0.35);
      }
      p.mover.setTarget(x, r.y);
      this.controller(side)?.cancel();
    }
    this.holdBall(server);
    this.prepareServe(server, this.humans[server] ? HUMAN_TOSS_DELAY : this.tune.rules.serveDelay);
  }

  private controller(side: Side): CpuBrain | HumanPlayer | RemotePlayer | undefined {
    return this.brains[side] ?? this.humans[side] ?? this.remotes[side];
  }

  private prepareServe(server: Side, delay: number): void {
    this.controller(server)?.prepareServe(this.t + delay);
  }

  private updatePhase(): void {
    const ph = this.phase;
    const rules = this.tune.rules;
    switch (ph.kind) {
      case 'toss': {
        const tooLow = this.ball.p.z < ph.handZ - rules.tossDropBelow && this.ball.v.z < 0;
        if (tooLow || this.t - ph.since > rules.tossTimeout) {
          // 没打到：重新抛球，不罚分
          this.ballFree = false;
          this.phase = { kind: 'preServe', server: ph.server, since: this.t };
          this.holdBall(ph.server);
          this.prepareServe(
            ph.server,
            this.humans[ph.server] ? HUMAN_RETOSS_DELAY : rules.serveDelay * 0.6
          );
        }
        break;
      }
      case 'play': {
        const p = this.ball.p;
        const stale = this.t - this.lastBallEventT > rules.deadBallSeconds;
        if (
          (stale || Math.abs(p.y) > 8 || Math.abs(p.x) > 6 || p.z < -0.5) &&
          this.referee.state !== 'idle'
        ) {
          this.judge({ type: 'dead' });
        }
        break;
      }
      case 'pointOver':
        if (this.t - ph.since >= rules.betweenPoints) {
          const result = this.scoring.result;
          if (result) {
            this.phase = { kind: 'gameOver', result, since: this.t };
            this.events.push({
              type: 'gameOver',
              t: this.t,
              result,
              score: { ...this.scoring.score },
            });
          } else {
            this.startPoint();
          }
        }
        break;
      case 'let':
        if (this.t - ph.since >= LET_PAUSE) this.startPoint();
        break;
      default:
        break;
    }
  }

  /** 两分之间：允许提前跳过停顿（玩家按键） */
  skipBetweenPoints(): void {
    const ph = this.phase;
    if (ph.kind === 'pointOver' && this.t - ph.since >= this.tune.rules.betweenPointsSkippable) {
      ph.since = this.t - this.tune.rules.betweenPoints;
    }
  }

  private holdBall(server: Side): void {
    const h = serveHandPosition(this.players[server]);
    this.ball.p = { ...h };
    this.ball.v = vec3();
    this.ball.w = vec3();
    this.ballFree = false;
  }

  // ---------------------------------------------------------------- 发球与击球

  /** 抛球（电脑或玩家）。返回到最高点所需时间 */
  toss(side: Side, height: number): number {
    if (this.phase.kind !== 'preServe' || this.phase.server !== side) return 0;
    const hand = serveHandPosition(this.players[side]);
    const vz = tossSpeed(height, this.tune);
    this.ball.p = { ...hand };
    this.ball.v = vec3(0, 0, vz);
    this.ball.w = vec3();
    this.ballFree = true;
    this.phase = { kind: 'toss', server: side, since: this.t, handZ: hand.z };
    this.players[side].tossAt = this.t;
    this.lastBallEventT = this.t;
    this.events.push({ type: 'toss', t: this.t, side, height });
    return vz / (GRAVITY * this.tune.serve.tossGravity);
  }

  cpuToss(side: Side, height: number): number {
    return this.toss(side, height);
  }

  /** 发球击球（电脑或玩家）；shot = 人这一拍的情况 */
  serve(side: Side, spec: ServeSpec, shot?: HumanShot): void {
    if (this.phase.kind !== 'toss' || this.phase.server !== side) return;
    const built = buildServe({ ...this.ball.p }, spec, this.tune);
    if (!built.ok) this.stats.solverFailures++;
    this.ball.v = built.v0;
    this.ball.w = built.w0;
    this.phase = { kind: 'play', since: this.t };
    this.rallyHits = 1;
    this.inFlight = {
      hitter: side,
      kind: 'serve',
      popup: false,
      smash: false,
      serve: true,
      power: !!spec.power,
      t: this.t,
    };
    this.lastBallEventT = this.t;
    this.recordHit();
    this.events.push({
      type: 'hit',
      t: this.t,
      side,
      p: { ...this.ball.p },
      kind: 'serve',
      speed: Math.hypot(built.v0.x, built.v0.y),
      oops: false,
      smash: false,
      serve: true,
      rallyHits: this.rallyHits,
      ...(spec.power ? { powerServe: true } : {}),
      ...(shot ? { human: shot } : {}),
      state: { p: { ...this.ball.p }, v: { ...built.v0 }, w: { ...built.w0 } },
      stroke: this.players[side].stance,
    });
    this.judge({ type: 'serveHit', side }, false);
  }

  cpuServe(side: Side, spec: ServeSpec): void {
    this.serve(side, spec);
  }

  canHit(side: Side): boolean {
    return (
      this.phase.kind === 'play' &&
      this.referee.state === 'rallyBounced' &&
      this.referee.receiver === side
    );
  }

  cpuHit(side: Side, decision: HitDecision): void {
    if (decision.type === 'whiff') {
      this.stats.whiffs++;
      this.stats.whiffReasons[decision.reason] =
        (this.stats.whiffReasons[decision.reason] ?? 0) + 1;
      this.events.push({ type: 'whiff', t: this.t, side });
      return;
    }
    this.hit(side, decision.spec);
  }

  /**
   * 击球：按 ShotSpec 解出手速度，交给裁判。玩家的击球也走这里（shot = 人这一拍的情况）。
   * 不在可击球状态（例如这一分已经结束）时忽略。
   */
  hit(side: Side, spec: ShotSpec, shot?: HumanShot): void {
    if (this.phase.kind !== 'play' || !this.ballFree) return;
    const custody = this.remoteCustody;
    const built = buildShot({ ...this.ball.p }, spec, this.tune);
    if (!built.ok) this.stats.solverFailures++;
    this.ball.v = built.v0;
    this.ball.w = built.w0;
    this.rallyHits++;
    this.inFlight = {
      hitter: side,
      kind: spec.kind,
      popup: !!spec.oops,
      smash: !!spec.smash,
      serve: false,
      t: this.t,
    };
    this.lastBallEventT = this.t;
    this.recordHit();
    this.events.push({
      type: 'hit',
      t: this.t,
      side,
      p: { ...this.ball.p },
      kind: spec.kind,
      speed: Math.hypot(built.v0.x, built.v0.y),
      oops: !!spec.oops,
      smash: !!spec.smash,
      serve: false,
      rallyHits: this.rallyHits,
      ...(shot ? { human: shot } : {}),
      state: { p: { ...this.ball.p }, v: { ...built.v0 }, w: { ...built.w0 } },
      stroke: this.players[side].stance,
    });
    const out = this.judge({ type: 'hit', side }, custody);
    if (out.type === 'continue') {
      this.controller(otherSide(side))?.onIncoming(this, !!spec.oops, !!spec.smash);
    }
  }

  // ---------------------------------------------------------------- 人的输入

  human(side: Side): HumanPlayer | null {
    return this.humans[side] ?? null;
  }

  /** 人抛球（按键或向上抖手柄），height = 手以上的高度（米）。返回是否抛出去了 */
  humanToss(side: Side, height: number): boolean {
    return this.humans[side]?.toss(this, height) ?? false;
  }

  /** 人挥拍（时间已换算成仿真时间） */
  humanSwing(side: Side, sw: SwingInput): SwingOutcome {
    return this.humans[side]?.swing(this, sw) ?? IGNORE;
  }

  /** 挥拍峰值：更新还没执行的击球的峰值与拍面特征 */
  humanRefine(side: Side, id: number, wPeak: number, features: SwingFeatures | null): void {
    this.humans[side]?.refine(id, wPeak, features);
  }

  humanWhiff(
    side: Side,
    reason: HumanMissReason,
    timingMs: number,
    stroke: Stroke,
    serve: boolean
  ): void {
    this.stats.whiffs++;
    this.events.push({ type: 'whiff', t: this.t, side, reason, timingMs, stroke, serve });
  }

  /** 人犯规（未落台击球）：回合还在进行就把这一分判给对方 */
  foul(side: Side, reason: 'volley', timingMs: number, stroke: Stroke): void {
    if (this.phase.kind !== 'play') return;
    this.events.push({ type: 'whiff', t: this.t, side, reason, timingMs, stroke, serve: false });
    this.handleReferee(this.referee.foul(side, reason));
  }

  /** 中断这一分（暂停、手柄断开）：正在发球或对打时不记分，重新发球 */
  interruptPoint(): void {
    const k = this.phase.kind;
    if (k !== 'toss' && k !== 'play') return;
    this.events.push({ type: 'replay', t: this.t });
    this.startPoint();
  }

  private recordHit(): void {
    this.stats.hits++;
    if (!Number.isNaN(this.lastHitT)) this.stats.hitIntervals.push(this.t - this.lastHitT);
    this.lastHitT = this.t;
  }

  // ---------------------------------------------------------------- 球的事件 → 裁判

  private onBallEvent(e: BallEvent): void {
    this.lastBallEventT = e.t;
    let input: RefereeInput;
    switch (e.type) {
      case 'table':
        this.events.push({
          type: 'bounce',
          t: e.t,
          side: e.side!,
          edge: !!e.edge,
          impact: e.impact,
          p: e.p,
        });
        input = { type: 'table', side: e.side!, edge: e.edge };
        break;
      case 'net':
        this.events.push({ type: 'net', t: e.t, part: e.part!, impact: e.impact, p: e.p });
        input = { type: 'net', part: e.part! };
        break;
      case 'floor':
        this.events.push({ type: 'floor', t: e.t, impact: e.impact, p: e.p });
        input = { type: 'floor' };
        break;
      case 'side':
        this.events.push({ type: 'sideHit', t: e.t, impact: e.impact, p: e.p });
        input = { type: 'side' };
        break;
    }
    if (this.phase.kind !== 'play') return;
    const before = this.referee.state;
    const out = this.judge(input);
    if (out.type !== 'continue' || !this.inFlight) return;
    const receiver = otherSide(this.inFlight.hitter);
    // 发球已落在发球方半台：接发球方开始规划
    if (before === 'serve1' && this.referee.state === 'serve2') {
      this.controller(receiver)?.onIncoming(this, false, false);
    } else if (e.type === 'net' || (e.type === 'table' && e.edge)) {
      // 擦网、擦边会改变轨迹：重新规划
      if (
        this.referee.state === 'rallyIn' ||
        this.referee.state === 'serve2' ||
        this.referee.state === 'rallyBounced'
      ) {
        this.controller(receiver)?.onIncoming(this, this.inFlight.popup, this.inFlight.smash);
      }
    }
  }

  /**
   * 球打到人：接不住扣杀、缩头躲着的人（见 CpuBrain：等级越低越容易愣住），球合法落在他这边台面后
   * 撞上了他的头或身子。球弹开，这一分归击球方（像 WSR 的「打到脸上」，打低等级的对手时常有）。
   * 正常站位、只是没打到的人不算：他站在球的侧面，球从身边过去
   */
  private checkFace(): void {
    if (this.phase.kind !== 'play' || this.referee.state !== 'rallyBounced' || !this.inFlight)
      return;
    const side = otherSide(this.inFlight.hitter);
    if (!this.players[side].cowering) return;
    const p = this.players[side];
    const m = p.mover;
    const b = this.ball.p;
    const x = m.x;
    const y = m.y + sideDir(side) * BODY_FWD;
    const drop = COWER_DROP;
    // 离球最近的身体上的点：头心，或躯干中轴上最近的一点
    const head = vec3(x, y, HEAD.z - drop);
    const torso = vec3(x, y, Math.min(TORSO.z1 - drop, Math.max(TORSO.z0 - drop, b.z)));
    const dHead = Math.hypot(b.x - head.x, b.y - head.y, b.z - head.z);
    const dTorso = Math.hypot(b.x - torso.x, b.y - torso.y, b.z - torso.z);
    const part = dHead - HEAD.r < dTorso - TORSO.r ? 'face' : 'body';
    const c = part === 'face' ? head : torso;
    const d = part === 'face' ? dHead : dTorso;
    const rad = part === 'face' ? HEAD.r : TORSO.r;
    if (d > rad + BALL.radius || d < 1e-6) return;
    const n = vec3((b.x - c.x) / d, (b.y - c.y) / d, (b.z - c.z) / d);
    const v = this.ball.v;
    const vn = v.x * n.x + v.y * n.y + v.z * n.z;
    if (vn >= 0) return;
    const k = (1 + FACE_BOUNCE.e) * vn;
    v.x -= k * n.x;
    v.y -= k * n.y;
    v.z -= k * n.z;
    const w = this.ball.w;
    w.x *= FACE_BOUNCE.spin;
    w.y *= FACE_BOUNCE.spin;
    w.z *= FACE_BOUNCE.spin;
    const r = rad + BALL.radius;
    b.x = c.x + n.x * r;
    b.y = c.y + n.y * r;
    b.z = c.z + n.z * r;
    this.events.push({ type: 'bodyHit', t: this.t, side, part, p: { ...b } });
    if (!this.remoteCustody)
      this.handleReferee({ type: 'point', winner: this.inFlight.hitter, reason: part });
  }

  // ---------------------------------------------------------------- 远程对打

  /** 球现在归对方判：我方击出后、对方回球之前（包括我方发球），以及对方抛球的时候 */
  private get remoteCustody(): boolean {
    const r = this.remoteSide;
    if (!r || this.applyingRemote) return false;
    const ph = this.phase;
    if (ph.kind === 'toss') return ph.server === r;
    return ph.kind === 'play' && !!this.inFlight && this.inFlight.hitter !== r;
  }

  /** 交给裁判；球归对方判时不判分（裁判的状态退回去，等对方的结果） */
  private judge(input: RefereeInput, custody = this.remoteCustody): RefereeOutput {
    const r = this.referee;
    const snap = { state: r.state, server: r.server, last: r.last, netTouched: r.netTouched };
    const out = r.feed(input);
    if (custody && out.type !== 'continue') {
      Object.assign(r, snap);
      return { type: 'continue' };
    }
    return this.handleReferee(out);
  }

  /** 对方传来的结果之前，本机还停在两分之间：直接开始这一分 */
  private catchUpPoint(): void {
    if (this.phase.kind === 'pointOver' || this.phase.kind === 'let') this.startPoint();
  }

  /** 球追上晚到的时间：从 at 走到现在 */
  private catchUp(at: number): void {
    const steps = Math.min(120, Math.max(0, Math.round((this.t - at) / SIM_DT)));
    for (let i = 0; i < steps && this.ballFree; i++) this.stepBallOnce(at + i * SIM_DT);
  }

  /** 对方抛球（at = 抛球时刻，本机仿真时间） */
  remoteToss(height: number, at: number): void {
    const r = this.remoteSide;
    if (!r) return;
    this.catchUpPoint();
    if (this.phase.kind !== 'preServe' || this.phase.server !== r) return;
    this.toss(r, height);
    this.catchUp(at);
  }

  /** 对方击球（包括发球）：用他那边击出的球，按晚到的时间追上 */
  remoteHit(h: RemoteHit): void {
    const r = this.remoteSide;
    if (!r) return;
    if (h.serve) {
      this.catchUpPoint();
      const ph = this.phase;
      if ((ph.kind !== 'preServe' && ph.kind !== 'toss') || ph.server !== r) return;
      this.referee.reset(r);
      this.referee.feed({ type: 'serveHit', side: r });
      this.rallyHits = 1;
    } else {
      if (this.phase.kind !== 'play') return;
      Object.assign(this.referee, { state: 'rallyIn', last: r, netTouched: false });
      this.rallyHits++;
    }
    this.phase = { kind: 'play', since: h.at };
    this.ball = ballState({ ...h.p }, { ...h.v }, { ...h.w });
    this.ballFree = true;
    this.inFlight = {
      hitter: r,
      kind: h.serve ? 'serve' : h.kind,
      popup: h.oops,
      smash: h.smash,
      serve: h.serve,
      power: h.power,
      t: h.at,
    };
    this.lastBallEventT = this.t;
    this.recordHit();
    const me = this.players[r];
    me.stance = h.stroke;
    me.swing = {
      start: h.at - 0.3,
      hit: h.at,
      end: h.at + 0.3,
      stroke: h.stroke,
      height: TABLE.height + 0.15,
      kind: h.serve ? 'serve' : h.kind,
      contact: { ...h.p },
    };
    this.events.push({
      type: 'hit',
      t: h.at,
      side: r,
      p: { ...h.p },
      kind: h.serve ? 'serve' : h.kind,
      speed: Math.hypot(h.v.x, h.v.y),
      oops: h.oops,
      smash: h.smash,
      serve: h.serve,
      rallyHits: this.rallyHits,
      ...(h.power ? { powerServe: true } : {}),
      remote: true,
    });
    this.catchUp(h.at);
    if (!h.serve && this.phase.kind === 'play') {
      this.controller(otherSide(r))?.onIncoming(this, h.oops, h.smash);
    }
  }

  /** 对方判的这一分（winner 已换算成本机这边） */
  remotePoint(winner: Side, reason: PointReason): void {
    const k = this.phase.kind;
    if (k === 'pointOver' || k === 'gameOver') return;
    this.applyingRemote = true;
    this.handleReferee({ type: 'point', winner, reason });
    this.applyingRemote = false;
  }

  /** 对方判的重发（擦网） */
  remoteLet(): void {
    if (this.phase.kind !== 'play') return;
    this.applyingRemote = true;
    this.handleReferee({ type: 'let' });
    this.applyingRemote = false;
  }

  private handleReferee(out: RefereeOutput): RefereeOutput {
    if (out.type === 'point') {
      // 人还挂着的挥早 / 未落台（判定比挥拍晚一点）：这一分结束前算数；未落台击球就是这一分的失分原因
      let reason = out.reason;
      for (const side of SIDES) {
        const miss = this.humans[side]?.flushHeld(this);
        if (miss?.type !== 'volley' || out.winner === side) continue;
        reason = 'volley';
        this.events.push({
          type: 'whiff',
          t: this.t,
          side,
          reason,
          timingMs: Math.round(miss.tau * this.windowMs),
          stroke: miss.stroke,
          serve: false,
        });
      }
      this.scoring.addPoint(out.winner);
      this.phase = { kind: 'pointOver', winner: out.winner, reason, since: this.t };
      this.stats.reasons[reason] = (this.stats.reasons[reason] ?? 0) + 1;
      this.stats.pointDurations.push(this.t - this.pointStartT);
      this.stats.rallyLengths.push(this.rallyHits);
      for (const side of SIDES) {
        this.controller(side)?.cancel();
        // 球过去了 / 打到身上了：不用再缩着
        this.players[side].cowering = false;
      }
      this.events.push({
        type: 'point',
        t: this.t,
        winner: out.winner,
        reason,
        score: { ...this.scoring.score },
        rallyHits: this.rallyHits,
        ...(this.applyingRemote ? { remote: true } : {}),
      });
      this.inFlight = null;
      return reason === out.reason ? out : { ...out, reason };
    } else if (out.type === 'let') {
      this.phase = { kind: 'let', since: this.t };
      for (const side of SIDES) this.controller(side)?.cancel();
      this.events.push({
        type: 'let',
        t: this.t,
        ...(this.applyingRemote ? { remote: true } : {}),
      });
      this.inFlight = null;
    }
    return out;
  }

  /** 取走累计的事件 */
  drainEvents(): MatchEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
}
