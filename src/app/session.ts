import { createLoop } from "../game/loop";
import type {
  Hit,
  LogEventV2,
  LogMeta,
  LuaContextInput,
  LuaLastHit,
  LuaNextResult,
  LuaScriptRunner,
  LuaSpawnIntent,
  LuaTargetInput,
  RenderFrame,
  RoundLogConfig,
  SessionConfig,
  SessionController,
  SessionDeps,
  SessionResult,
  SessionSnapshot,
  SessionState,
  Impact,
  SpawnerConfig,
  TargetSpec,
  TargetView,
} from "../model/types";
import {
  currentRadiusPx,
  pickSpawnPosition,
  pickTargetSpec,
  resetTargetCycle,
} from "./spawn";
import { createLogRecorder, snapshotLogSettings, type LogRecorder } from "./log";
import { autoLeadMs, validReactionMs } from "./lead";
import { POSITION_MIN_LEAD_MS } from "../game/lua/position";
import {
  createScriptBeatCursor,
  scriptMaxSpawns,
  SCRIPT_MAX_LATE_RETRIES,
  SCRIPT_MAX_TARGETS,
  SCRIPT_MIN_SPAWN_GAP_MS,
  SCRIPT_PLAN_LATE_MS,
  validateScriptIntent,
} from "./script-spawn";

const STEP_MS = 1000 / 120;
/** 出靶时刻已过去这么久说明被卡顿拖过，宁可跳过也不补靶。 */
const LATE_MS = 50;
const EXPIRE_AFTER_MS = 120;
const MAX_CATCH_UP_MS = 250;
const TIME_EPS = 1e-6;
const SCRIPT_ERROR_META_MAX = 300;
const toUs = (tMs: number): number => Math.max(0, Math.round(tMs * 1000));

type ActiveState = "countdown" | "playing";

/**
 * 一局训练的状态机：idle → countdown → playing → result，
 * paused 叠在 countdown/playing 之上（恢复时回到暂停前的状态）。
 * 所有推进都走 createLoop 的固定步长，不使用 setTimeout。
 */
export function createSession(deps: SessionDeps, config: SessionConfig): SessionController {
  const { clock, rng } = deps;
  const canvas = config.canvas;
  const spawner = config.spawner;
  const durationMs = config.durationMs;
  const countdownUnitMs = config.countdownMs > 0 ? config.countdownMs / 3 : 0;
  const specById = new Map<string, TargetSpec>(spawner.targets.map((spec) => [spec.id, spec]));
  const specIndexById = new Map<string, number>(spawner.targets.map((spec, index) => [spec.id, index]));

  let scriptInitError: string | null = deps.scriptError !== undefined
    ? (deps.scriptError || "脚本初始化失败")
    : null;
  const scriptMode = scriptInitError !== null || deps.script !== undefined || deps.recreateScript !== undefined;
  if (scriptMode && scriptInitError === null && deps.script === undefined) {
    scriptInitError = "脚本运行器未提供";
  }
  let activeScript: LuaScriptRunner | undefined = deps.script;
  let knownScriptId: string | null = activeScript?.scriptId ?? null;
  let knownScriptHash: string | null = activeScript?.scriptHash ?? null;
  let scriptIdForLog: string | null = config.scriptId ?? deps.script?.scriptId ?? null;
  let scriptHashForLog: string | null = config.scriptHash ?? deps.script?.scriptHash ?? null;
  const timing = spawner.timing;

  // 未实现的调度/运动模式必须立即失败，避免静默退化成别的行为。
  // 脚本模式由 Lua 控制生成时刻与位置；timing/placement 仅在回退内置均匀生成时使用。
  if (!scriptMode) {
    if (timing.mode === "manual" || (timing.mode === "interval" && !(timing.intervalMs > 0))
        || (timing.mode === "music" && (!timing.beatsMs?.length || (timing.beatStep ?? 1) < 1))) {
      throw new Error(`无效的 timing.mode=${timing.mode}`);
    }
    if (!["uniform", "center", "circle", "x", "y", "distance"].includes(spawner.placement.strategy)) {
      throw new Error(`未实现 placement.strategy=${spawner.placement.strategy}`);
    }
  }
  const moving = spawner.targets.find((spec) => spec.motion.kind !== "static");
  if (moving) {
    throw new Error(`未实现 target motion=${moving.motion.kind}（${moving.id}），当前仅支持 static`);
  }
  // 回退始终保持“内置均匀生成”：保留区域与最小间距，强制 uniform 位置；时序按命中补位（afterHit）。
  const fallbackSpawner: SpawnerConfig = {
    ...spawner,
    placement: { ...spawner.placement, strategy: "uniform" },
  };
  const maxAliveLimit = Number.isFinite(timing.maxAlive) && timing.maxAlive >= 1
    ? Math.min(64, Math.floor(timing.maxAlive))
    : 1;
  // 脚本音乐模式（内置脚本由 config.scriptParams.leadMs 显式启用跟拍）才把请求中的
  // nextBeatMs 带入靶点；普通背景音乐下的位置脚本不产生虚假的合拍统计。
  const configuredLeadMs = config.scriptParams?.leadMs;
  const scriptTracksBeats = config.rhythm !== undefined && (
    (typeof configuredLeadMs === "number" && Number.isFinite(configuredLeadMs))
    || (timing.mode === "music" && config.scriptBeats !== undefined && config.scriptBeats.length > 0)
  );
  // 内置跟拍位置脚本：宿主按 setup 显式给出的策略跳过已来不及的拍（与原生排程一致），
  // 使 next_beat_ms 始终是最早可排拍点；策略不依赖运行时/日志中的脚本名。
  const beatSkipLeadMs = config.scriptBeatPolicy
    && typeof config.scriptBeatPolicy.skipLeadMs === "number"
    && Number.isFinite(config.scriptBeatPolicy.skipLeadMs)
    ? Math.max(0, config.scriptBeatPolicy.skipLeadMs)
    : null;
  const scriptLifetime = timing.lifetime;
  const fallbackDelayMs = Number.isFinite(timing.delayMs) ? Math.min(10_000, Math.max(0, timing.delayMs)) : 0;
  const fallbackJitterMs = Number.isFinite(timing.jitterMs) ? Math.min(10_000, Math.max(0, timing.jitterMs)) : 0;
  let fallbackActive = scriptInitError !== null;
  let disposed = false;
  let restartPending = false;
  let restartToken = 0;

  let state: SessionState = "idle";
  let stateBeforePause: ActiveState = "countdown";
  let countdownRemainingMs = 0;
  let elapsedMs = 0;

  let clicks = 0;
  let targetsSeen = 0;
  let misses = 0;
  let hits: Hit[] = [];
  let alive: TargetView[] = [];
  /** 最近一次生成的位置（按生成顺序），不随目标命中/过期/替换而清除。 */
  let lastSpawnPosition: { x: number; y: number } | null = null;
  let spawnSeq = 0;
  let nextIndex = 0;
  let reactionSum = 0;
  let reactionCount = 0;
  let pendingReloads: Array<{ atMs: number }> = [];
  let result: SessionResult | null = null;
  let endFired = false;
  let recorder: LogRecorder | null = null;
  // 脚本/回退调度状态
  let pendingPlan: { atMs: number; x: number; y: number; beatMs: number | null } | null = null;
  let scriptInFlight = false;
  let scriptDirty = false;
  let scriptGeneration = 0;
  let scriptSpawnCount = 0;
  let maxScriptSpawns = scriptMaxSpawns(durationMs);
  let latePlanStreak = 0;
  let lastScriptSpawnAtMs: number | null = null;
  let lastSpawnAtMs = 0;
  let lastHitSnapshot: LuaLastHit | null = null;
  let pendingRoundScriptError: { code: string; message: string } | null = null;
  const scriptBeats = createScriptBeatCursor(config.scriptBeats);
  const logHz = config.logSampleHz ?? 0;
  const sampleIntervalMs = logHz > 0 ? 1000 / logHz : Infinity;
  let nextSampleMs = 0;

  const crosshair = { x: canvas.w / 2, y: canvas.h / 2 };
  const endListeners = new Set<(r: SessionResult) => void>();

  function notifyScriptError(message: string): void {
    try {
      deps.onScriptError?.(message);
    } catch {
      /* 错误回调失败不打断训练 */
    }
  }

  function disposeRunner(runner: LuaScriptRunner | undefined): void {
    if (!runner) return;
    try {
      runner.dispose();
    } catch {
      /* Worker 已释放 */
    }
  }

  function disposeActiveScript(): void {
    const runner = activeScript;
    activeScript = undefined;
    disposeRunner(runner);
  }

  const loop = createLoop(clock, {
    stepMs: STEP_MS,
    maxCatchUpMs: MAX_CATCH_UP_MS,
    onStep: step,
    onRender: () => {
      takeSample();
      deps.onFrame?.(buildFrame());
    },
  });

  function logConfig(): RoundLogConfig {
    return {
      settings: snapshotLogSettings(config.settings),
      training: config.params,
      spawner: config.spawner,
      durationMs: config.durationMs,
      countdownMs: config.countdownMs,
      ...(config.rhythm ? { rhythm: config.rhythm } : {}),
      // createLogRecorder 会 cloneJson 整个 config，这里不重复深拷贝。
      ...(config.scriptParams !== undefined ? { scriptParams: config.scriptParams } : {}),
    };
  }

  function buildFrame(): RenderFrame {
  const impacts: Impact[] = [];
  for (let i = hits.length - 1; i >= 0 && impacts.length < 8; i--) {
    const hit = hits[i]!;
    if (hit.tMs === undefined) continue;
    impacts.push({
      x: hit.x * canvas.w,
      y: hit.y * canvas.h,
      tMs: hit.tMs,
      targetId: hit.targetId ?? null,
    });
  }
  impacts.reverse();
  return {
    canvas: { w: canvas.w, h: canvas.h },
    crosshair: { x: crosshair.x, y: crosshair.y },
    nowMs: elapsedMs,
    impacts,
      // 半径按当前存活时间重算，避免渲染尺寸与命中判定使用不同半径。
      targets: alive.map((view) => {
        const spec = specById.get(view.specId);
        return spec
          ? { ...view, radiusPx: currentRadiusPx(spec, elapsedMs - view.bornAtMs) }
          : view;
      }),
      hud: {
        state,
        remainingMs: Math.max(0, durationMs - elapsedMs),
        // 暂停在倒数阶段时仍要显示被冻结的数字，否则倒数浮层会凭空消失。
        countdown:
          (state === "countdown" || (state === "paused" && stateBeforePause === "countdown")) &&
          countdownUnitMs > 0
            ? Math.max(1, Math.ceil(countdownRemainingMs / countdownUnitMs))
            : null,
        hits: hits.length,
        clicks,
        accuracy: clicks + misses > 0 ? hits.length / (clicks + misses) : 0,
      },
    };
  }

  /** 日志里的目标编号：局内从 1 单调递增，不取模。 */
  const targetIdOf = (view: TargetView): number => Number(view.id.slice(1));

  function logSpawnerErrorEvent(code: string, message: string): void {
    const clipped = message.length > SCRIPT_ERROR_META_MAX
      ? `${message.slice(0, SCRIPT_ERROR_META_MAX)}…`
      : message;
    recorder?.event({ tUs: toUs(elapsedMs), type: "spawnerError", meta: { code, message: clipped } });
  }

  function resetRoundState(): void {
    scriptGeneration++;
    pendingPlan = null;
    scriptInFlight = false;
    scriptDirty = false;
    scriptSpawnCount = 0;
    maxScriptSpawns = scriptMaxSpawns(durationMs);
    latePlanStreak = 0;
    lastScriptSpawnAtMs = null;
    lastSpawnAtMs = 0;
    lastHitSnapshot = null;
    scriptBeats.reset();
    elapsedMs = 0;
    countdownRemainingMs = 0;
    clicks = 0;
    targetsSeen = 0;
    misses = 0;
    hits = [];
    alive = [];
    lastSpawnPosition = null;
    spawnSeq = 0;
    nextIndex = 0;
    reactionSum = 0;
    reactionCount = 0;
    pendingReloads = [];
    result = null;
    endFired = false;
    recorder = null;
    nextSampleMs = 0;
    crosshair.x = canvas.w / 2;
    crosshair.y = canvas.h / 2;
    resetTargetCycle(spawner);
    resetTargetCycle(fallbackSpawner);
  }

  function resetRun(): void {
    resetRoundState();
    recorder = logHz === 0 ? null : createLogRecorder(logHz, {
      runId: config.runId,
      canvas: { width: canvas.w, height: canvas.h, dpr: config.dpr ?? 1 },
      seed: config.seed,
      config: logConfig(),
      specs: spawner.targets,
      scriptId: scriptIdForLog,
      scriptHash: scriptHashForLog,
    });
    if (scriptInitError !== null) logSpawnerErrorEvent("init", scriptInitError);
    if (pendingRoundScriptError !== null) {
      const pendingError = pendingRoundScriptError;
      pendingRoundScriptError = null;
      logSpawnerErrorEvent(pendingError.code, pendingError.message);
    }
  }

  function spawnTargetAt(spec: TargetSpec, position: { x: number; y: number }, beatMs?: number): void {
    lastSpawnPosition = position;
    lastSpawnAtMs = elapsedMs;
    spawnSeq++;
    const radiusPx = currentRadiusPx(spec, 0);
    const nx = position.x / canvas.w;
    const ny = position.y / canvas.h;
    alive.push({
      id: `t${spawnSeq}`,
      specId: spec.id,
      x: position.x,
      y: position.y,
      radiusPx,
      bornAtMs: elapsedMs,
      ...(beatMs === undefined ? {} : { beatMs }),
      hits: 0,
    });
    targetsSeen++;
    recorder?.spawnTarget({
      targetId: spawnSeq,
      specId: specIndexById.get(spec.id) ?? 0,
      tMs: elapsedMs,
      x: nx,
      y: ny,
      radiusPx,
    });
    recorder?.event({
      tUs: toUs(elapsedMs),
      type: "spawn",
      targetId: spawnSeq,
      x: nx,
      y: ny,
    });
  }

  function spawnOne(beatMs?: number): void {
    const active = fallbackActive ? fallbackSpawner : spawner;
    const spec = pickTargetSpec(active, rng);
    const position = active.placement.strategy === "center"
      ? { x: canvas.w / 2, y: canvas.h / 2 }
      : pickSpawnPosition(active, rng, canvas, alive, lastSpawnPosition);
    spawnTargetAt(spec, position, beatMs);
  }

  /** 固定间隔新靶替换旧靶：旧靶记数量替换与漏球。 */
  function replaceScheduled(): void {
    const previous = alive.pop();
    if (!previous) return;
    misses++;
    recorder?.event({ tUs: toUs(elapsedMs), type: "miss", targetId: targetIdOf(previous) });
    recorder?.endTarget(targetIdOf(previous), elapsedMs, 3);
  }

  /** count 策略：新靶挤掉最老的未命中靶。 */
  function evictOldest(): void {
    const oldest = alive.shift();
    if (!oldest) return;
    misses++;
    recorder?.event({ tUs: toUs(elapsedMs), type: "miss", targetId: targetIdOf(oldest) });
    recorder?.endTarget(targetIdOf(oldest), elapsedMs, 3);
  }

  function naturalExpiryMs(view: TargetView): number | null {
    if (scriptMode) {
      if (scriptLifetime) {
        if (scriptLifetime.mode === "sticky" || scriptLifetime.mode === "count") return null;
        if (scriptLifetime.mode === "time") {
          const ms = scriptLifetime.ms;
          if (typeof ms === "number" && Number.isFinite(ms)) return view.bornAtMs + ms;
        }
      }
      const spec = specById.get(view.specId);
      if (!spec || spec.lifetimeMs === null) return null;
      return view.bornAtMs + spec.lifetimeMs;
    }
    if (timing.mode === "music") {
      const policy = timing.lifetime;
      if (policy?.mode === "time") return view.bornAtMs + (policy.ms ?? 1200);
      if (policy) return null; // count 出靶时淘汰；sticky 留到命中/截断
      if (view.beatMs === undefined) return null;
      return view.beatMs + (timing.expireAfterMs ?? EXPIRE_AFTER_MS);
    }
    const spec = specById.get(view.specId);
    if (!spec || spec.lifetimeMs === null) return null;
    return view.bornAtMs + spec.lifetimeMs;
  }

  function expiryCountsAsMiss(view: TargetView): boolean {
    if (scriptMode) {
      if (scriptLifetime) return true;
      return specById.get(view.specId)?.countsAsMiss ?? false;
    }
    if (timing.mode === "music") return true;
    return specById.get(view.specId)?.countsAsMiss ?? false;
  }

  /** 跟拍：出靶在拍前，过期在拍后；过密与被卡顿拖过的拍直接跳过，不压缩提前量、不补靶。 */
  function scheduledSpawn(): void {
    if (timing.mode === "afterHit") return;
    if (timing.mode === "music") {
      const step = timing.beatStep ?? 1;
      // 手动提前量原样使用；自动值只取有效反应时间均值并钳制，异常长存活靶不参与。
      const lead = timing.leadMs || autoLeadMs(
        reactionCount > 0 ? reactionSum / reactionCount : null,
        timing.initialLeadMs ?? 280,
      );
      for (;;) {
        const nextBeat = timing.beatsMs?.[nextIndex];
        if (nextBeat === undefined || nextBeat >= durationMs) return;
        const due = nextBeat - lead;
        if (elapsedMs + 1e-6 < due) return;
        if (due < elapsedMs - LATE_MS) {
          // 这一拍已被卡顿拖过：跳过，不补靶。
          nextIndex += step;
          continue;
        }
        const lifetime = timing.lifetime;
        if (!lifetime && alive.length) {
          // 未配置存活策略时保持旧的单靶行为：整拍跳过，绝不压缩提前量。
          nextIndex += step;
          continue;
        }
        if (lifetime?.mode === "count" && alive.length >= (lifetime.limit ?? 3)) evictOldest();
        nextIndex += step;
        spawnOne(nextBeat);
        return;
      }
    }
    const due = timing.delayMs + nextIndex * timing.intervalMs;
    if (elapsedMs + 1e-6 < due || due >= durationMs) return;
    // 固定间隔：新靶替换旧靶，旧靶记漏球。
    replaceScheduled();
    nextIndex += 1;
    spawnOne();
  }

  function firstSpawn(): void {
    if (scriptMode) {
      if (fallbackActive) {
        pendingReloads = [];
        if (alive.length < maxAliveLimit) spawnOne();
        return;
      }
      scriptBeats.advance(elapsedMs);
      requestScript();
      return;
    }
    if (timing.mode === "afterHit") spawnOne();
    else scheduledSpawn();
  }

  function scheduleReload(): void {
    const timing = spawner.timing;
    if (timing.mode !== "afterHit") return;
    pushReload(timing.delayMs, timing.jitterMs);
  }

  /** 到期的补位：maxAlive 满员时保留待办，等空位出现再补。 */
  function flushReloads(): void {
    const maxAlive = fallbackActive ? maxAliveLimit : spawner.timing.maxAlive;
    let i = 0;
    while (i < pendingReloads.length) {
      const pending = pendingReloads[i];
      if (pending.atMs > elapsedMs) {
        i++;
        continue;
      }
      if (alive.length >= maxAlive) {
        i++;
        continue;
      }
      pendingReloads.splice(i, 1);
      spawnOne();
    }
  }

  /** sticky/time 存活策略下无驱逐；达到运行时上下文上限时明确抑制后续生成，等待命中/到期。 */
  function scriptTargetsAtCap(): boolean {
    if (alive.length < SCRIPT_MAX_TARGETS) return false;
    return scriptLifetime === undefined
      ? false
      : scriptLifetime.mode === "sticky" || scriptLifetime.mode === "time";
  }

  function buildScriptContext(): LuaContextInput {
    const count = Math.min(alive.length, SCRIPT_MAX_TARGETS);
    const targets: LuaTargetInput[] = [];
    for (let i = 0; i < count; i++) {
      const view = alive[i]!;
      const spec = specById.get(view.specId);
      const radiusPx = spec ? currentRadiusPx(spec, elapsedMs - view.bornAtMs) : view.radiusPx;
      targets.push({
        id: view.id,
        x: view.x / canvas.w,
        y: view.y / canvas.h,
        radiusPx,
        bornAtMs: view.bornAtMs,
      });
    }
    return {
      timeMs: elapsedMs,
      remainingMs: Number.isFinite(durationMs) ? Math.max(0, durationMs - elapsedMs) : null,
      nextBeatMs: scriptBeats.next(),
      width: canvas.w,
      height: canvas.h,
      crosshair: { x: crosshair.x / canvas.w, y: crosshair.y / canvas.h },
      targets,
      lastSpawn: lastSpawnPosition
        ? { x: lastSpawnPosition.x / canvas.w, y: lastSpawnPosition.y / canvas.h, atMs: lastSpawnAtMs }
        : null,
      lastHit: lastHitSnapshot,
      stats: { clicks, hits: hits.length, misses },
    };
  }

  function pushReload(delayMs: number, jitterMs: number): void {
    const jitter = (rng() * 2 - 1) * jitterMs;
    pendingReloads.push({ atMs: elapsedMs + Math.max(0, delayMs + jitter) });
  }

  function scheduleFallbackReload(): void {
    pushReload(fallbackDelayMs, fallbackJitterMs);
  }

  /** 程序错误/超限/非法输出：记 spawnerError、通知界面并切到内置均匀生成。 */
  function handleScriptFailure(code: string, message: string): void {
    if (fallbackActive || state === "result" || state === "idle") return;
    fallbackActive = true;
    pendingPlan = null;
    scriptInFlight = false;
    scriptDirty = false;
    scriptGeneration++;
    disposeActiveScript();
    logSpawnerErrorEvent(code, message);
    notifyScriptError(message);
    if (alive.length < maxAliveLimit) pendingReloads.push({ atMs: elapsedMs });
    if (state === "playing") flushReloads();
  }

  function handleScriptResult(runner: LuaScriptRunner, raw: unknown, requestBeatMs: number | null): void {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw) || !("kind" in raw)) {
      handleScriptFailure("invalid-output", "脚本运行器返回了无效结果");
      return;
    }
    const result = raw as Partial<LuaNextResult> & { kind?: unknown };
    if (typeof result.runId === "string" && result.runId !== runner.runId) return;
    if (result.kind === "stale") return;
    if (result.kind === "wait") {
      latePlanStreak = 0;
      if (scriptDirty && state === "playing") {
        scriptDirty = false;
        requestScript();
      }
      return;
    }
    if (result.kind === "error") {
      const error = result.error as { code?: unknown; message?: unknown } | undefined;
      const code = typeof error?.code === "string" ? error.code : "runtime";
      const message = typeof error?.message === "string" && error.message.length > 0
        ? error.message
        : "脚本运行失败";
      handleScriptFailure(code, message);
      return;
    }
    if (result.kind !== "spawn") {
      handleScriptFailure("invalid-output", "脚本运行器返回了未知结果");
      return;
    }
    const invalid = validateScriptIntent(result.intent);
    if (invalid) {
      handleScriptFailure(invalid.code, invalid.message);
      return;
    }
    if (scriptTargetsAtCap()) {
      scriptDirty = false;
      latePlanStreak = 0;
      return;
    }
    const intent = result.intent as LuaSpawnIntent;
    // 过去的计划不补发。场上无靶且无未来拍点时没有任何事件会再唤醒脚本，
    // 因此做有界立即重试；持续迟到则记 spawnerError 并回退均匀生成，避免静默死锁。
    if (intent.atMs < elapsedMs - TIME_EPS) {
      scriptDirty = false;
      if (alive.length === 0 && scriptBeats.next() === null) {
        latePlanStreak++;
        if (latePlanStreak <= SCRIPT_MAX_LATE_RETRIES) {
          requestScript();
        } else {
          handleScriptFailure("invalid-output", "脚本计划持续迟到，已退回内置均匀生成");
        }
      } else {
        latePlanStreak = 0;
      }
      return;
    }
    if (lastScriptSpawnAtMs !== null
        && intent.atMs < lastScriptSpawnAtMs + SCRIPT_MIN_SPAWN_GAP_MS - TIME_EPS) {
      handleScriptFailure("invalid-output", `脚本生成频率超过上限（最小间隔 ${SCRIPT_MIN_SPAWN_GAP_MS} ms）`);
      return;
    }
    if (scriptSpawnCount >= maxScriptSpawns) {
      handleScriptFailure("invalid-output", "脚本生成数量超过单轮上限");
      return;
    }
    if (pendingPlan !== null) return;
    const px = intent.x * canvas.w;
    const py = intent.y * canvas.h;
    if (spawner.placement.minDistancePx > 0) {
      const minSq = spawner.placement.minDistancePx * spawner.placement.minDistancePx;
      for (const view of alive) {
        const dx = view.x - px;
        const dy = view.y - py;
        if (dx * dx + dy * dy < minSq) {
          handleScriptFailure("invalid-output", "脚本生成位置违反最小间距");
          return;
        }
      }
    }
    scriptDirty = false;
    latePlanStreak = 0;
    pendingPlan = { atMs: intent.atMs, x: intent.x, y: intent.y, beatMs: requestBeatMs };
  }

  function requestScript(): void {
    if (!scriptMode || fallbackActive) return;
    const runner = activeScript;
    if (!runner || state !== "playing" || pendingPlan !== null || scriptInFlight) return;
    if (scriptTargetsAtCap()) {
      scriptDirty = false;
      return;
    }
    scriptDirty = false;
    scriptInFlight = true;
    const generation = scriptGeneration;
    if (beatSkipLeadMs !== null) {
      scriptBeats.skipBefore(elapsedMs + beatSkipLeadMs + POSITION_MIN_LEAD_MS);
    }
    const ctx = buildScriptContext();
    const requestBeatMs = scriptTracksBeats ? ctx.nextBeatMs : null;
    let pending: Promise<LuaNextResult>;
    try {
      pending = runner.next(ctx);
    } catch (error) {
      scriptInFlight = false;
      handleScriptFailure("worker-error", error instanceof Error ? error.message : String(error));
      return;
    }
    Promise.resolve(pending).then(
      (result) => {
        if (generation !== scriptGeneration || fallbackActive || activeScript !== runner) return;
        if (state !== "playing" && state !== "paused") return;
        scriptInFlight = false;
        handleScriptResult(runner, result, requestBeatMs);
      },
      (error) => {
        if (generation !== scriptGeneration || fallbackActive || activeScript !== runner) return;
        if (state !== "playing" && state !== "paused") return;
        scriptInFlight = false;
        handleScriptFailure("worker-error", error instanceof Error ? error.message : String(error));
      },
    );
  }

  /** 打开、计划消费、命中、到期、下一拍：只在无待执行计划时推进脚本。 */
  function scriptEvent(): void {
    if (!scriptMode || fallbackActive) return;
    if (state !== "playing" || pendingPlan !== null) return;
    if (scriptTargetsAtCap()) return;
    if (scriptInFlight) {
      scriptDirty = true;
      return;
    }
    requestScript();
  }

  function stepScript(expiredEvent: boolean): void {
    // 拍点先消费，保证同一步内过期/到点请求看到的 next_beat_ms 严格是未来未消费拍点。
    const beatAdvanced = scriptBeats.advance(elapsedMs);
    if (expiredEvent || beatAdvanced) scriptEvent();
    if (scriptDirty && pendingPlan === null && !scriptInFlight && state === "playing") {
      scriptDirty = false;
      requestScript();
    }
    if (pendingPlan === null || elapsedMs + TIME_EPS < pendingPlan.atMs) return;
    const plan = pendingPlan;
    pendingPlan = null;
    if (scriptTargetsAtCap()) return;
    if (elapsedMs - plan.atMs > SCRIPT_PLAN_LATE_MS) {
      // 主机卡顿拖过的计划不补发；消费掉并继续请求下一个意图。
      requestScript();
      return;
    }
    const spec = pickTargetSpec(spawner, rng);
    const radiusPx = currentRadiusPx(spec, 0);
    if (!Number.isFinite(radiusPx) || radiusPx <= 0) {
      handleScriptFailure("invalid-output", "目标半径无效");
      return;
    }
    // 音乐脚本沿用既有存活策略：count 才在数量满时替换最旧（endReason 3）；
    // sticky/time 不因新靶驱逐旧靶（time 由到期移除）。
    if (scriptLifetime) {
      if (scriptLifetime.mode === "count") {
        const limit = typeof scriptLifetime.limit === "number" && scriptLifetime.limit >= 1
          ? Math.min(64, Math.floor(scriptLifetime.limit))
          : maxAliveLimit;
        if (alive.length >= limit) evictOldest();
      }
    } else if (alive.length >= maxAliveLimit) {
      evictOldest();
    }
    spawnTargetAt(spec, { x: plan.x * canvas.w, y: plan.y * canvas.h }, plan.beatMs ?? undefined);
    lastScriptSpawnAtMs = elapsedMs;
    scriptSpawnCount++;
    requestScript();
  }

  /** 到期处理；返回是否有目标到期（脚本模式由调用方合并同一步事件后只唤醒一次）。 */
  function expireTargets(): boolean {
    let expired: Array<{ view: TargetView; expiryMs: number }> | null = null;
    for (const view of alive) {
      const expiryMs = naturalExpiryMs(view);
      if (expiryMs === null || elapsedMs + TIME_EPS < expiryMs) continue;
      if (expired === null) expired = [];
      expired.push({ view, expiryMs });
    }
    if (expired === null) return false;
    if (expired.length > 1) expired.sort((a, b) => a.expiryMs - b.expiryMs || targetIdOf(a.view) - targetIdOf(b.view));
    for (const { view, expiryMs } of expired) {
      const index = alive.indexOf(view);
      if (index >= 0) alive.splice(index, 1);
      // 到期漏球单独计数，进入准确率分母；targetsSeen 只表示生成数。
      if (expiryCountsAsMiss(view)) {
        misses++;
        recorder?.event({ tUs: toUs(expiryMs), type: "miss", targetId: targetIdOf(view) });
      }
      recorder?.endTarget(targetIdOf(view), expiryMs, 2);
      if (scriptMode) {
        if (fallbackActive) scheduleFallbackReload();
      } else if (timing.mode !== "music") {
        scheduleReload();
      }
    }
    return true;
  }

  function takeSample(): void {
    if (!recorder || logHz === 0 || state !== "playing") return;
    if (elapsedMs + TIME_EPS < nextSampleMs) return;
    const due = Math.floor((elapsedMs - nextSampleMs) / sampleIntervalMs + TIME_EPS) + 1;
    if (due > 1) recorder.dropSamples(due - 1);
    recorder.sample(
      elapsedMs,
      crosshair.x / canvas.w,
      crosshair.y / canvas.h,
      deps.flags?.() ?? 0,
    );
    nextSampleMs += due * sampleIntervalMs;
  }

  function accountDroppedUntil(finalMs: number): void {
    if (!recorder || logHz === 0) return;
    if (nextSampleMs >= finalMs - TIME_EPS) return;
    const missed = Math.floor((finalMs - TIME_EPS - nextSampleMs) / sampleIntervalMs) + 1;
    if (missed > 0) recorder.dropSamples(missed);
  }

  function finish(): void {
    const finalMs = elapsedMs;
    accountDroppedUntil(finalMs);
    // 最终时限：自然到期时间不晚于结束的靶算到期，其余才算截断；同时到期算到期。
    const expired: Array<{ view: TargetView; expiryMs: number }> = [];
    for (const view of alive) {
      const expiryMs = naturalExpiryMs(view);
      if (expiryMs !== null && expiryMs <= finalMs + TIME_EPS) expired.push({ view, expiryMs });
    }
    expired.sort((a, b) => a.expiryMs - b.expiryMs || targetIdOf(a.view) - targetIdOf(b.view));
    for (const { view, expiryMs } of expired) {
      const index = alive.indexOf(view);
      if (index >= 0) alive.splice(index, 1);
      if (expiryCountsAsMiss(view)) {
        misses++;
        recorder?.event({ tUs: toUs(expiryMs), type: "miss", targetId: targetIdOf(view) });
      }
      recorder?.endTarget(targetIdOf(view), expiryMs, 2);
    }
    for (const view of alive) {
      // 截断不是自然到期：只记移除原因，不计入到期漏球。
      recorder?.endTarget(targetIdOf(view), finalMs, 4);
    }
    alive = [];
    state = "result";
    result = {
      durationMs: finalMs,
      hits: hits.slice(),
      clicks,
      seed: config.seed,
      targetsSeen,
      misses,
      log: recorder
        ? recorder.finish({ durationMs: finalMs, inputHz: deps.inputHz?.() ?? 0 })
        : null,
    };
    scriptGeneration++;
    pendingPlan = null;
    scriptInFlight = false;
    scriptDirty = false;
    disposeActiveScript();
    loop.stop();
    if (endFired) return;
    endFired = true;
    for (const listener of [...endListeners]) listener(result);
  }

  function step(dtMs: number): void {
    if (state === "countdown") {
      countdownRemainingMs -= dtMs;
      if (countdownRemainingMs <= 0) {
        countdownRemainingMs = 0;
        state = "playing";
        elapsedMs = 0;
        firstSpawn();
      }
      return;
    }
    if (state !== "playing") return;

    elapsedMs += dtMs;
    if (elapsedMs >= durationMs) {
      elapsedMs = durationMs;
      finish();
      return;
    }
    const expired = expireTargets();
    if (scriptMode && !fallbackActive) stepScript(expired);
    else if (fallbackActive || timing.mode === "afterHit") flushReloads();
    else scheduledSpawn();
  }

  function beginCountdown(): void {
    resetRun();
    state = "countdown";
    stateBeforePause = "countdown";
    loop.setPaused(false);
    if (config.countdownMs <= 0) {
      state = "playing";
      firstSpawn();
    } else {
      countdownRemainingMs = config.countdownMs;
    }
    loop.start();
  }

  function hitTarget(): TargetView | null {
    for (let i = alive.length - 1; i >= 0; i--) {
      const view = alive[i];
      const spec = specById.get(view.specId);
      if (!spec) continue;
      const age = elapsedMs - view.bornAtMs;
      if (age < spec.armedMs) continue;
      const radius = currentRadiusPx(spec, age);
      const dx = crosshair.x - view.x;
      const dy = crosshair.y - view.y;
      if (dx * dx + dy * dy <= radius * radius) return view;
    }
    return null;
  }

  function start(): void {
    if (state !== "idle" || restartPending) return;
    beginCountdown();
  }

  function pause(): void {
    if (state !== "countdown" && state !== "playing") return;
    stateBeforePause = state;
    state = "paused";
    loop.setPaused(true);
    recorder?.event({ tUs: toUs(elapsedMs), type: "pause" });
  }

  function resume(): void {
    if (state !== "paused") return;
    state = stateBeforePause;
    loop.setPaused(false);
    recorder?.event({ tUs: toUs(elapsedMs), type: "resume" });
  }

  function formatRestartFailure(error: unknown): string {
    const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    return raw.trim() || "脚本重开失败，已退回内置均匀生成";
  }

  function recreatedRunnerError(outcome: unknown): string | null {
    if (typeof outcome !== "object" || outcome === null) return "重建器未返回结果";
    const record = outcome as { runner?: unknown; error?: unknown };
    if (typeof record.error === "string" && record.error.trim().length > 0) return record.error.trim();
    const runner = record.runner as LuaScriptRunner | undefined;
    if (!runner || typeof runner.next !== "function" || typeof runner.dispose !== "function") {
      return "重建器未返回可用运行器";
    }
    if (knownScriptId !== null && runner.scriptId !== knownScriptId) {
      return `重建后的 scriptId 不一致（${runner.scriptId}）`;
    }
    if (knownScriptHash !== null && runner.scriptHash !== knownScriptHash) {
      return "重建后的 scriptHash 不一致";
    }
    return null;
  }

  function acceptRecreatedScript(runner: LuaScriptRunner): void {
    activeScript = runner;
    knownScriptId = runner.scriptId;
    knownScriptHash = runner.scriptHash;
    scriptIdForLog = runner.scriptId;
    scriptHashForLog = runner.scriptHash;
    fallbackActive = false;
    scriptInitError = null;
    pendingRoundScriptError = null;
  }

  function recordRestartFailure(token: number, error: unknown): void {
    if (token !== restartToken || disposed) return;
    restartPending = false;
    disposeActiveScript();
    fallbackActive = true;
    scriptInitError = null;
    const message = formatRestartFailure(error);
    pendingRoundScriptError = { code: "init", message };
    notifyScriptError(message);
    if (disposed || token !== restartToken) return;
    beginCountdown();
  }

  function restart(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (!scriptMode) {
      restartPending = false;
      beginCountdown();
      return Promise.resolve();
    }
    const token = ++restartToken;
    restartPending = true;
    // 旧局的待执行计划、在途请求与显示状态立即作废；旧 Runner 不再使用，等待全新 Lua 状态。
    resetRoundState();
    pendingRoundScriptError = null;
    loop.stop();
    state = "idle";
    stateBeforePause = "countdown";
    disposeActiveScript();
    const recreate = deps.recreateScript;
    if (!recreate) {
      recordRestartFailure(token, scriptInitError ?? "脚本重开失败：未提供 recreateScript，无法重建脚本状态，已退回内置均匀生成");
      return Promise.resolve();
    }
    let recreated: Promise<{ runner?: LuaScriptRunner; error?: string }> | { runner?: LuaScriptRunner; error?: string };
    try {
      recreated = recreate();
    } catch (error) {
      recordRestartFailure(token, error);
      return Promise.resolve();
    }
    return Promise.resolve(recreated).then(
      (outcome) => {
        if (token !== restartToken || disposed) {
          disposeRunner(outcome?.runner);
          return;
        }
        const failure = recreatedRunnerError(outcome);
        if (failure !== null) {
          disposeRunner(outcome?.runner);
          recordRestartFailure(token, failure);
          return;
        }
        const runner = outcome?.runner as LuaScriptRunner;
        acceptRecreatedScript(runner);
        restartPending = false;
        beginCountdown();
      },
      (error) => {
        if (token !== restartToken || disposed) return;
        recordRestartFailure(token, error);
      },
    );
  }

  function dispose(): void {
    disposed = true;
    restartToken++;
    restartPending = false;
    scriptGeneration++;
    pendingPlan = null;
    scriptInFlight = false;
    scriptDirty = false;
    loop.stop();
    endListeners.clear();
    disposeActiveScript();
    state = "idle";
  }

  function moveBy(dx: number, dy: number): void {
    crosshair.x = Math.min(canvas.w, Math.max(0, crosshair.x + dx));
    crosshair.y = Math.min(canvas.h, Math.max(0, crosshair.y + dy));
  }

  function click(): boolean {
    if (state !== "playing") return false;
    clicks++;

    const view = hitTarget();
    const nx = crosshair.x / canvas.w;
    const ny = crosshair.y / canvas.h;
    recorder?.event({
      tUs: toUs(elapsedMs),
      type: "click",
      targetId: view ? targetIdOf(view) : null,
      hit: view ? 1 : 0,
      x: nx,
      y: ny,
    });
    if (!view) return false;
    const spec = specById.get(view.specId);
    if (!spec) return false;

    let hitAudio: LogMeta | undefined;
    try {
      hitAudio = deps.onHitAudio?.(hits.length);
    } catch {
      hitAudio = { audio: "silent", gain: 0, reason: "failed" };
    }

    const age = elapsedMs - view.bornAtMs;
    const reaction = validReactionMs(age);
    if (reaction !== null) {
      reactionSum += reaction;
      reactionCount++;
    }
    hits.push({
      ...(view.beatMs === undefined ? {} : { beatOffsetMs: Math.round(elapsedMs - view.beatMs) }),
      x: nx,
      y: ny,
      rt: Math.max(1, Math.round(age)),
      targetId: view.id,
      targetSpecId: view.specId,
      tMs: Math.round(elapsedMs),
    });
    lastHitSnapshot = { x: nx, y: ny, rtMs: Math.max(1, Math.round(age)) };
    const hitEvent: LogEventV2 = {
      tUs: toUs(elapsedMs),
      type: "hit",
      targetId: targetIdOf(view),
      x: nx,
      y: ny,
      rtUs: Math.max(0, Math.round(age * 1000)),
      ...(hitAudio ? { meta: hitAudio } : {}),
    };
    recorder?.event(hitEvent);
    view.hits++;
    if (view.hits >= spec.hitsRequired) {
      const index = alive.indexOf(view);
      if (index >= 0) alive.splice(index, 1);
      recorder?.endTarget(targetIdOf(view), elapsedMs, 1);
      if (scriptMode) {
        if (fallbackActive) scheduleFallbackReload();
      } else {
        scheduleReload();
      }
    }
    if (scriptMode && !fallbackActive) scriptEvent();
    return true;
  }

  function snapshot(): SessionSnapshot {
    return {
      state,
      elapsedMs,
      remainingMs: Math.max(0, durationMs - elapsedMs),
      frame: buildFrame(),
      result,
    };
  }

  function onEnd(fn: (r: SessionResult) => void): () => void {
    endListeners.add(fn);
    return () => {
      endListeners.delete(fn);
    };
  }

  if (scriptInitError !== null) notifyScriptError(scriptInitError);
  return { start, pause, resume, restart, dispose, moveBy, click, snapshot, onEnd };
}
