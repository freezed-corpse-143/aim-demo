/**
 * 共享契约。唯一来源：docs/architecture/data-model.md、runtime-model.md、tech-stack.md。
 * 任何模块都从这里 import type，不在别处重新声明同名结构。
 */

export type Mode = "balls";

/* ------------------------------------------------------------------ 持久化 */

export interface Calibration {
  schemaVersion: 1;
  method: "swipe360" | "manual";
  pxPer360: number;
  dpiDeclared: number | null;
  pxPerCountEstimate: number | null;
  cmPer360Estimate: number | null;
  measuredAt: string;
  quality: { samples: number; spreadPct: number };
}

/** 配置仍保存原始 musicId；解析后的来源决定读取哪个库。 */
export type MusicRef =
  | { source: "none" }
  | { source: "indexeddb"; id: string }
  | { source: "library"; id: string };

export interface MusicTrack {
  /** 原始字节的 SHA-256，不含 library: 前缀。 */
  id: string;
  displayName: string;
  format: "mp3" | "wav" | "ogg" | "m4a";
  sizeBytes: number;
  durationMs: number;
  importedAt: string;
}

export interface MusicLibrary {
  location: string;
  tracks: (MusicTrack & {
    analysis: { status: "rhythm" | "background"; analyzerVersion: string } | null;
  })[];
}

export interface MusicStore {
  list(signal: AbortSignal): Promise<MusicLibrary>;
  audio(id: string, signal: AbortSignal): Promise<Blob>;
  upload(file: Blob, name: string, signal: AbortSignal): Promise<MusicTrack>;
  remove(id: string, signal: AbortSignal): Promise<void>;
  beatmap(id: string, signal: AbortSignal): Promise<BeatMap | null>;
  saveBeatmap(id: string, map: BeatMap, signal: AbortSignal): Promise<void>;
}

export interface MusicLibraryView {
  library?: MusicLibrary;
  currentId: string;
  currentName: string;
  loading: boolean;
  error: string;
  playing: boolean;
  durationMs: number;
  waveform: number[];
  bpm: number;
  cached: boolean;
  migrating: boolean;
  confirming: boolean;
  ready: boolean;
}

export interface MusicTimebase {
  origin: "pcm-start";
  sampleRate: number;
  frames: number;
}

export interface BeatMap {
  schemaVersion: 1;
  trackId: string;
  analyzerVersion: string;
  timebase: MusicTimebase;
  segments: {
    startMs: number;
    endMs: number;
    bpm: number;
    /** 段内网格相位；弱拍可以缺失，不重新编号。 */
    anchorIndex: number;
    beats: { index: number; timeMs: number; strength: number; confidence: number }[];
  }[];
}

/** 独立于拍谱的历史摘要，不持有音频或整局时间表。 */
export interface RhythmSnapshot {
  trackId: string;
  displayName: string;
  analyzerVersion: string;
  targetsShown: number;
  windowMs: number;
}

/** 由快照与命中偏差派生，不落库。 */
export interface BeatStats {
  windowMs: number;
  shown: number;
  onBeat: number;
  ratio: number | null;
  /** 正为偏晚、负为偏早；无偏差记录时为 null。 */
  biasMedianMs: number | null;
  absP90Ms: number | null;
}

export type PlayPolicy = "fixed" | "rounds" | "endless-single" | "endless-list";

export interface Preferences {
  rawInput: boolean;
  background: string;
  imageId: string;
  musicId: string;
  musicName: string;
  brightness: number;
  musicVolume: number;
  targetColor: string;
  hollow: boolean;
  marker: boolean;
  trail: boolean;
  /** 移动轨迹存活策略：hit 每次命中重起笔，length 累计移动路径，time 按局内时长衰减。 */
  trailMode: "hit" | "length" | "time";
  /** trailMode = length 时的累计路径长度（CSS px）。 */
  trailLengthPx: number;
  /** trailMode = time 时的局内存活时长（ms）。 */
  trailLengthMs: number;
  mode: "afterHit" | "interval" | "music";
  intervalMs: number;
  beatStep: number;
  leadMs: number;
  /** 命中音乐反馈策略：slice=重放最近拍点回声；boost=短时放大背景音乐。 */
  echoStrategy: "slice" | "boost";
  /** boost 策略的请求增益（dB，0–12 整数）；命中音量按比例缩放。 */
  echoBoostDb: number;
  /** boost 策略的持续时长（ms，50–400 整数）。 */
  echoBoostMs: number;
  /** 跟拍靶点存活策略；time 用 aliveMs，count 用 aliveLimit。 */
  aliveMode: "sticky" | "time" | "count";
  aliveMs: number;
  aliveLimit: number;
  /** 生成位置策略：uniform 区域内随机；center 画布中心；circle 中心圆内随机；x/y/distance 限制与上一生成靶的坐标/距离变化。 */
  position: "uniform" | "center" | "circle" | "x" | "y" | "distance";
  /** circle 策略的圆半径（CSS px，0–10000）；实际半径按生成区域半宽/半高收窄。 */
  positionRadiusPx: number;
  /** x/y/distance 策略的相邻生成阈值（CSS px，0–10000）；0 表示坐标/位置不变。 */
  positionThresholdPx: number;
  /** 进行策略：fixed=单局 training.durationSec；rounds=同曲 x 局后结算；endless-single=同曲无限至退出；endless-list=无限按库顺序轮换。 */
  playPolicy: PlayPolicy;
  /** rounds 策略下的同曲局数 x（1–50）。 */
  playRounds: number;
  saveHistory: boolean;
  /** 开启后录制训练画面与声音，录像仅留在当前结算页供手动下载。 */
  recordTraining: boolean;
}

export interface Settings {
  preferences?: Preferences;
  crosshairScale?: number;
  schemaVersion: 1;
  sensitivity: number;
  dpi: number;
  yawPerCountDeg: number;
  invertY: boolean;
  calibration: Calibration | null;
  crosshairId: string;
  hitSoundPackId: string;
  hitFxId: string;
  voicePackId: string | null;
  /** muted 是总静音；hitMuted 只关命中音，musicMuted 只关背景音乐。 */
  audio: { masterVolume: number; hitVolume: number; muted: boolean; hitMuted: boolean; musicMuted: boolean };
  logSampleHz: 0 | 60 | 120;
}

export interface RoundParams {
  durationSec: number;
  radiusPx: number;
  areaW: number;
  areaH: number;
  refreshDelayMs: number;
  preset: "custom" | "casual" | "standard" | "competitive";
}

export interface Hit {
  beatOffsetMs?: number;
  /** 0–1，相对画布宽度 */
  x: number;
  /** 0–1，相对画布高度 */
  y: number;
  /** ms，目标出现 → 命中 */
  rt: number;
  /** 运行时目标实例 id，用于与行为日志对齐 */
  targetId?: string;
  /** 命中的靶点属性定义 id → TargetSpec */
  targetSpecId?: string;
  /** 局内时间戳 ms，命中发生时刻（重放/热图按时间排序） */
  tMs?: number;
}

export interface Round {
  id: string;
  schemaVersion: 1;
  mode: Mode;
  startedAt: string;
  durationMs: number;
  params: RoundParams;
  canvas: { w: number; h: number; dpr: number };
  input: { sensitivity: number; dpi: number; yawPerCountDeg: number };
  calibration: Calibration | null;
  seed: number;
  crosshairId: string;
  spawner: SpawnerConfig;
  hitSoundPackId: string;
  hitFxId: string;
  logId: string | null;
  clicks: number;
  /** 到期漏球数；旧记录可缺失，null 表示无法由旧记录还原。 */
  misses?: number | null;
  hits: Hit[];
  /** 仅节奏局写入；普通局缺失或 null。曲库删除不影响历史。 */
  rhythm?: RhythmSnapshot | null;
}

export interface Meta {
  schemaVersion: 1;
  installedAt: string;
  appVersion: string;
}

/* ------------------------------------------------------------------ 准星 */

export interface LineGroup {
  visible: boolean;
  segments: 1 | 2 | 4;
  lengthPx: number;
  thicknessPx: number;
  offsetPx: number;
  opacity: number;
  rotationDeg: 0 | 45;
}

export interface CrosshairPreset {
  schemaVersion: 1;
  id: string;
  name: string;
  color: string;
  scaleWithResolution: boolean;
  outline: { enabled: boolean; thicknessPx: number; opacity: number };
  dot: { visible: boolean; thicknessPx: number; opacity: number };
  inner: LineGroup;
  outer: LineGroup;
  error: {
    movement: { enabled: boolean; multiplierPxPerPx: number };
    firing: { enabled: boolean; multiplierPxPerPx: number };
  };
  sprite?: {
    assetId: string;
    sizePx: number;
    anchor: "center";
    replacesLines: boolean;
    opacity: number;
  };
}

export interface InputMapping {
  schemaVersion: 1;
  dpi: number;
  sensitivity: number;
  yawPerCountDeg: number;
  mapping: "screen2d" | "camera3d";
  fovYDeg: number;
  acceleration: { enabled: boolean; exponent: number; capMultiplier: number };
  filter: { mode: "none" | "ema" | "critDamped"; tauMs: number };
  clamp: { maxPxPerFrame: number };
}

export interface MotionFx {
  schemaVersion: 1;
  id: string;
  trail: {
    enabled: boolean;
    mode: Preferences["trailMode"];
    /** 固定路径长度策略的累计上限（CSS px）。 */
    lengthPx: number;
    lengthMs: number;
    widthFromPx: number;
    widthToPx: number;
    opacityFrom: number;
    opacityTo: number;
    blend: "normal" | "additive";
    spline: "linear" | "catmullRom";
  };
  lag: { enabled: boolean; follow: number };
  kick: { enabled: boolean; pxPerHit: number; decayMs: number; axis: "random" | "up" };
}

/* ------------------------------------------------------------------ 靶点属性 */

export type TargetMotion =
  | { kind: "static" }
  | { kind: "linear"; vxPxPerSec: number; vyPxPerSec: number; bounce: boolean }
  | { kind: "sine"; axis: "x" | "y"; amplitudePx: number; periodMs: number }
  | {
      kind: "path";
      points: Array<{ x: number; y: number }>;
      speedPxPerSec: number;
      loop: boolean;
    };

/** 存活期内的半径变化：缩小=难度递增，放大=消失前的可见性提示。 */
export interface TargetSizeCurve {
  fromPx: number;
  toPx: number;
  overMs: number;
  easing: "linear" | "easeOut";
}

/**
 * 靶点属性：池中一种靶点的完整定义。一局可混用多种，按 targetPick 抽取。
 * radiusPx 覆盖 RoundParams.radiusPx；其余字段缺省由迁移层补齐。
 */
export interface TargetSpec {
  id: string;
  name: string;
  /** targetPick = "weighted" 时的相对权重，必须 > 0 */
  weight: number;
  radiusPx: number;
  sizeCurve?: TargetSizeCurve;
  /** null = 一直存活到被命中 */
  lifetimeMs: number | null;
  /** 到期待消失是否计入漏球（分母进准确率） */
  countsAsMiss: boolean;
  /** 出现后不可命中的保护期，防预瞄刷分；0 = 立即可命中 */
  armedMs: number;
  motion: TargetMotion;
  /** 1 = 一击消失；>1 = 多段靶，累计命中数达到才消失 */
  hitsRequired: number;
  /** 结算加权，1 = 标准；难靶可 > 1 */
  scoreWeight: number;
  visualId: string | null;
  spawnFxId: string | null;
  /** 覆盖全局 hitFxId；null = 用全局 */
  hitFxId: string | null;
  /** 覆盖全局 hitSoundPackId；null = 用全局 */
  hitSoundPackId: string | null;
}

/* ------------------------------------------------------------------ 生成 */

export interface SpawnerConfig {
  schemaVersion: 1;
  id: string;
  name: string;
  timing: {
    mode: "afterHit" | "interval" | "manual" | "music";
    beatsMs?: number[];
    /** 音乐模式：目标拍之后多久未命中即到期；缺省 120 ms（旧的单靶行为）。 */
    expireAfterMs?: number;
    /** 显式存活策略优先于 expireAfterMs。 */
    lifetime?: { mode: "sticky" | "time" | "count"; ms?: number; limit?: number };
    leadMs?: number;
    initialLeadMs?: number;
    beatStep?: number;
    delayMs: number;
    jitterMs: number;
    intervalMs: number;
    maxAlive: number;
  };
  lifetime: { ms: number | null; countsAsMiss: boolean };
  placement: {
    strategy: "uniform" | "sequence" | "script" | "center" | "circle" | "x" | "y" | "distance";
    region: { cx: number; cy: number; w: number; h: number };
    minDistancePx: number;
    sequence?: Array<{ x: number; y: number }>;
    /** circle：中心圆半径（CSS px），实际按区域半宽/半高收窄。 */
    circleRadiusPx?: number;
    /** x：连续生成目标 |x2-x1| 上限（CSS px）。 */
    maxDeltaXPx?: number;
    /** y：连续生成目标 |y2-y1| 上限（CSS px）。 */
    maxDeltaYPx?: number;
    /** distance：连续生成目标欧氏距离上限（CSS px）。 */
    maxDistancePx?: number;
  };
  size: { radiusPx: number };
  drift?: { vxPxPerSec: number; vyPxPerSec: number; bounce: boolean };
  /** 靶点池抽取规则：weighted 按 weight，cycle 按数组顺序循环 */
  targetPick: "weighted" | "cycle";
  /** 至少一个；同一局可混用多种靶点 */
  targets: TargetSpec[];
  seed: number;
}

export interface TargetView {
  id: string;
  specId: string;
  /** 画布 CSS px，原点左上 */
  x: number;
  y: number;
  radiusPx: number;
  /** 局内出现时刻 ms（反应时间与 armed 判定的基准） */
  bornAtMs: number;
  /** 跟拍模式下该靶对应的鼓点时刻 ms；过密被跳过的靶没有这个字段。 */
  beatMs?: number;
  /** 已累计命中次数（多段靶） */
  hits: number;
}

export type SpawnAction =
  | {
      type: "spawn";
      x: number;
      y: number;
      radiusPx?: number;
      id?: string;
      specId?: string;
      hits?: number;
      bornAtMs?: number;
    }
  | { type: "remove"; id: string }
  | { type: "none" };

export interface SpawnerScript {
  apiVersion: 1;
  init(ctx: { rng: () => number; region: SpawnerConfig["placement"]["region"]; config: SpawnerConfig }): void;
  tick(ctx: { tMs: number; alive: TargetView[]; lastHit: Hit | null }): SpawnAction[];
}

/* ------------------------------------------------------------------ 音频 */

export interface VoiceLine {
  id: string;
  assetId: string;
  durationMs: number;
  subtitle: string;
  triggers: Array<{ on: "roundStart" | "roundEnd" | "streak" | "lowTime" | "missStreak"; threshold?: number }>;
  weight: number;
  priority: number;
}

export interface VoicePack {
  schemaVersion: 1;
  id: string;
  name: string;
  policy: { concurrency: 1; cooldownMs: number; duckDb: number; noRepeatWindow: number };
  lines: VoiceLine[];
}

export interface SoundAsset {
  id: string;
  sha256: string;
  mime: "audio/wav" | "audio/mpeg" | "audio/ogg";
  durationMs: number;
  sampleRate: number;
  channels: number;
  bytes: number;
  gainDb: number;
}

export interface HitSoundPack {
  schemaVersion: 1;
  id: string;
  name: string;
  hit: { assetId: string; gainDb: number; pitchJitterSemitones: number };
  /** 可选的五段命中循环；第 1/6 次命中取索引 0。 */
  sequence?: Array<{ assetId: string; gainDb: number }>;
  streak?: { assetId: string; everyN: number };
  polyphony: number;
  retriggerMs: number;
}

export interface HitFx {
  schemaVersion: 1;
  id: string;
  marker: {
    enabled: boolean;
    color: string;
    scaleFrom: number;
    scaleTo: number;
    rotateDeg: number;
    durationMs: number;
    easing: "linear" | "easeOut" | "easeOutBack";
    style: "cross" | "x" | "dot";
  };
  ring: { enabled: boolean; fromScale: number; toScale: number; widthPx: number; durationMs: number; easing: string };
  burst: {
    enabled: boolean;
    count: number;
    speedPxPerSec: number;
    spreadDeg: number;
    gravityPxPerSec2: number;
    lifetimeMs: number;
    sizePx: number;
  };
  freezeMs: number;
  shakePx: number;
}

/* ------------------------------------------------------------------ 日志 */

export type LogEventType = "spawn" | "hit" | "click" | "miss" | "pause" | "resume" | "focus" | "spawnerError";

export interface LogEvent {
  t: number;
  type: LogEventType;
  targetId?: string;
  x?: number;
  y?: number;
  rtMs?: number;
  meta?: Record<string, string | number>;
}

export interface RoundLog {
  schemaVersion: 1;
  roundId: string;
  sampleHz: 0 | 60 | 120;
  inputHz: number;
  durationMs: number;
  columns: {
    t: Int32Array;
    px: Int16Array;
    py: Int16Array;
    tx: Int16Array;
    ty: Int16Array;
    targetId: Uint8Array;
    flags: Uint8Array;
  };
  events: LogEvent[];
  dropped: number;
}

/* ------------------------------------------------------------------ 派生 */

/** 从行为日志派生的轨迹指标（读取时计算，不落库）。 */
export interface BehaviorStats {
  samples: number;
  /** 轨迹总长，CSS px */
  pathPx: number;
  avgSpeedPxPerSec: number;
  peakSpeedPxPerSec: number;
  /** 速度低于阈值的采样占比，0–1 */
  idleRatio: number;
  /** 方向反转次数（速度点积为负且超过移动阈值） */
  reversals: number;
  /** 每步位移的标准差，px */
  jitterPx: number;
  /** 有目标时的平均距离，px；无目标采样不计 */
  avgDistanceToTargetPx: number | null;
}

/** 历史视图的时间范围。 */
export type StatsRange = "all" | "7d" | "30d";

export interface RoundStats {
  hits: number;
  clicks: number;
  empty: number;
  /** 0–1；缺失旧局漏球数时为 null，不伪造历史准确率。 */
  accuracy: number | null;
  rtAvg: number | null;
  rtMin: number | null;
  rtMax: number | null;
  rtP90: number | null;
}

/* ------------------------------------------------------------------ 校验 */

export interface ValidationIssue {
  path: string;
  message: string;
}

/* ------------------------------------------------------------------ 存储 */

export interface StorageLike {
  /** 键总数；与 key(index) 一起用于枚举本应用的键。 */
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SettingsStore {
  load(): Promise<Settings>;
  save(s: Settings): Promise<void>;
}

/** 单个配置值的持久化（训练参数等）。 */
export interface ValueStore<T> {
  load(): Promise<T>;
  save(value: T): Promise<void>;
}

export interface RoundStore {
  /** 新局在前 */
  list(): Promise<Round[]>;
  add(r: Round): Promise<void>;
  clear(): Promise<void>;
}

export interface PresetStore<T> {
  list(): Promise<T[]>;
  put(item: T): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface MetaStore {
  load(): Promise<Meta | null>;
  save(m: Meta): Promise<void>;
}

export interface AssetStore {
  put(id: string, blob: Blob): Promise<void>;
  get(id: string): Promise<Blob | null>;
  remove(id: string): Promise<void>;
}

export interface LogStore {
  put(roundId: string, buf: ArrayBuffer): Promise<void>;
  get(roundId: string): Promise<ArrayBuffer | null>;
  /** 只保留最近 keep 条，返回删除数量 */
  prune(keep: number): Promise<number>;
}

/* ------------------------------------------------------------------ 时钟与循环 */

export interface Clock {
  now(): number;
  requestFrame(cb: (tMs: number) => void): number;
  cancelFrame(handle: number): void;
}

export interface LoopOptions {
  /** 固定步长，默认 1000/120 */
  stepMs: number;
  /** 单帧最多追多少 ms */
  maxCatchUpMs: number;
  onStep(dtMs: number): void;
  onRender(alpha: number, tMs: number): void;
}

export interface Loop {
  start(): void;
  stop(): void;
  setPaused(paused: boolean): void;
  readonly running: boolean;
  readonly paused: boolean;
}

/* ------------------------------------------------------------------ 输入 */

export interface PointerSample {
  tMs: number;
  dx: number;
  dy: number;
}

export interface PointerTracker {
  push(s: PointerSample): void;
  clear(): void;
  consume(): PointerSample[];
  /** nowMs 指定统计锚点（默认取最后事件时间）；传入当前时间可避免事件停止后频率“冻结”。 */
  stats(nowMs?: number): { events: number; hz: number; totalDx: number; totalDy: number };
}

/* ------------------------------------------------------------------ 日志 */

export interface LogDetail {
  [key: string]: unknown;
}

/** 错误与告警的唯一出口；由 main 注入，模块内不直接调用 console。 */
export interface Logger {
  warn(event: string, detail?: LogDetail): void;
  error(event: string, detail?: LogDetail): void;
}

/* ------------------------------------------------------------------ 会话 */

export type SessionState = "idle" | "countdown" | "playing" | "paused" | "result";

export interface SessionConfig {
  durationMs: number;
  /** 开局倒数，默认 3000 */
  countdownMs: number;
  /** 逻辑画布尺寸（CSS px） */
  canvas: { w: number; h: number };
  params: RoundParams;
  /** 已含 targets 池与 seed 的快照 */
  spawner: SpawnerConfig;
  seed: number;
  /** 行为日志采样率；缺省 0 = 不记录 */
  logSampleHz?: 0 | 60 | 120;
  /** 节奏局的开局快照来源；普通局不设。 */
  rhythm?: Pick<RhythmSnapshot, "trackId" | "displayName" | "analyzerVersion">;
}

export interface RenderHud {
  state: SessionState;
  remainingMs: number;
  /** 3/2/1；不在倒数时为 null */
  countdown: number | null;
  hits: number;
  clicks: number;
  /** 0–1；分母为 clicks + misses，全为 0 时为 0 */
  accuracy: number;
}

/** 一次命中的视觉锚点；渲染器按 nowMs - tMs 决定动画进度。 */
export interface Impact {
  /** 画布 CSS px */
  x: number;
  y: number;
  /** 局内命中时刻 ms */
  tMs: number;
  targetId: string | null;
}

/** 渲染层唯一输入：纯数据，不含会话内部状态。 */
export interface RenderFrame {
  canvas: { w: number; h: number };
  /** 准星位置，画布 CSS px，原点左上 */
  crosshair: { x: number; y: number };
  targets: TargetView[];
  hud: RenderHud;
  /** 局内时间 ms，所有动效的进度基准 */
  nowMs: number;
  /** 最近命中，按时间升序；渲染器自行丢弃过期项 */
  impacts: Impact[];
}

export interface Renderer {
  render(frame: RenderFrame): void;
  resize(w: number, h: number): void;
  dispose(): void;
}

export interface SessionResult {
  /** 实际计时（不含倒数与暂停） */
  durationMs: number;
  hits: Hit[];
  clicks: number;
  seed: number;
  /** 本局生成过的目标总数（含已命中/到期） */
  targetsSeen: number;
  /** 到期消失且 countsAsMiss 的目标数，计入准确率分母 */
  misses: number;
  /** 行为日志；未开启采样时为 null */
  log: RoundLog | null;
}

export interface SessionSnapshot {
  state: SessionState;
  elapsedMs: number;
  remainingMs: number;
  frame: RenderFrame;
  result: SessionResult | null;
}

export interface SessionController {
  start(): void;
  pause(): void;
  resume(): void;
  restart(): void;
  dispose(): void;
  /** 输入层调用：相对移动准星（CSS px） */
  moveBy(dx: number, dy: number): void;
  /** 一次点击；返回本次是否命中 */
  click(): boolean;
  snapshot(): SessionSnapshot;
  /** 结束回调；返回取消订阅函数 */
  onEnd(fn: (result: SessionResult) => void): () => void;
}

export interface SessionDeps {
  clock: Clock;
  /** seeded PRNG，取自 model/prng */
  rng: () => number;
  /** 每帧渲染回调 */
  onFrame?: (frame: RenderFrame) => void;
  /** 本局实测输入事件频率，结束写进日志；缺省 0 = 未测量 */
  inputHz?: () => number;
  /** 采样状态位：bit1 失焦、bit2 按下 */
  flags?: () => number;
  /** 成功命中时触发命中音并返回诊断；索引从 0 起，与日志是否开启无关 */
  onHitAudio?: (index: number) => LogEvent["meta"];
}

/* ------------------------------------------------------------------ UI */

export interface VNode {
  tag: string;
  props?: Record<string, string | number | boolean>;
  children?: Array<VNode | string>;
}
