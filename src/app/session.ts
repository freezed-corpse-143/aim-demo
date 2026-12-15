import { createLoop } from "../game/loop";
import { createSampler } from "../game/sampler";
import type {
  Hit,
  LogEvent,
  RenderFrame,
  SessionConfig,
  SessionController,
  SessionDeps,
  SessionResult,
  SessionSnapshot,
  SessionState,
  Impact,
  TargetSpec,
  TargetView,
} from "../model/types";
import {
  currentRadiusPx,
  pickSpawnPosition,
  pickTargetSpec,
  resetTargetCycle,
} from "./spawn";
import { createLogRecorder, type LogRecorder } from "./log";
import { autoLeadMs, validReactionMs } from "./lead";

const STEP_MS = 1000 / 120;
/** 出靶时刻已过去这么久说明被卡顿拖过，宁可跳过也不补靶。 */
const LATE_MS = 50;
const EXPIRE_AFTER_MS = 120;
const MAX_CATCH_UP_MS = 250;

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

  // 未实现的调度/运动模式必须立即失败，避免静默退化成别的行为。
  const timing = spawner.timing;
  if (timing.mode === "manual" || (timing.mode === "interval" && !(timing.intervalMs > 0))
      || (timing.mode === "music" && (!timing.beatsMs?.length || (timing.beatStep ?? 1) < 1))) {
    throw new Error(`无效的 timing.mode=${timing.mode}`);
  }
  if (!["uniform", "center", "circle", "x", "y", "distance"].includes(spawner.placement.strategy)) {
    throw new Error(`未实现 placement.strategy=${spawner.placement.strategy}`);
  }
  const moving = spawner.targets.find((spec) => spec.motion.kind !== "static");
  if (moving) {
    throw new Error(`未实现 target motion=${moving.motion.kind}（${moving.id}），当前仅支持 static`);
  }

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
  let sampleGate = createSampler(0);
  const logHz = config.logSampleHz ?? 0;

  const crosshair = { x: canvas.w / 2, y: canvas.h / 2 };
  const endListeners = new Set<(r: SessionResult) => void>();

  const loop = createLoop(clock, {
    stepMs: STEP_MS,
    maxCatchUpMs: MAX_CATCH_UP_MS,
    onStep: step,
    onRender: () => {
      deps.onFrame?.(buildFrame());
    },
  });

  function buildFrame(): RenderFrame {
  const impacts: Impact[] = hits
    .filter((hit) => hit.tMs !== undefined)
    .slice(-8)
    .map((hit) => ({
      x: hit.x * canvas.w,
      y: hit.y * canvas.h,
      tMs: hit.tMs as number,
      targetId: hit.targetId ?? null,
    }));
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

  /** 日志里的目标编号：0 保留给"无目标"。 */
  const numericTargetId = (view: TargetView): number => (Number(view.id.slice(1)) % 255) || 1;

  function resetRun(): void {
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
    crosshair.x = canvas.w / 2;
    crosshair.y = canvas.h / 2;
    resetTargetCycle(spawner);
    recorder = logHz === 0 ? null : createLogRecorder(logHz);
    sampleGate = createSampler(logHz);
  }

  function spawnOne(beatMs?: number): void {
    const spec = pickTargetSpec(spawner, rng);
    const position = spawner.placement.strategy === "center"
      ? { x: canvas.w / 2, y: canvas.h / 2 }
      : pickSpawnPosition(spawner, rng, canvas, alive, lastSpawnPosition);
    lastSpawnPosition = position;
    spawnSeq++;
    alive.push({
      id: `t${spawnSeq}`,
      specId: spec.id,
      x: position.x,
      y: position.y,
      radiusPx: currentRadiusPx(spec, 0),
      bornAtMs: elapsedMs,
      ...(beatMs === undefined ? {} : { beatMs }),
      hits: 0,
    });
    targetsSeen++;
    recorder?.event({
      t: elapsedMs,
      type: "spawn",
      targetId: `t${spawnSeq}`,
      x: position.x / canvas.w,
      y: position.y / canvas.h,
    });
  }

  function expireScheduled(): void {
    const previous = alive.pop();
    if (!previous) return;
    misses++;
    recorder?.event({ t: elapsedMs, type: "miss", targetId: previous.id });
  }

  /** count 策略：新靶挤掉最老的未命中靶。 */
  function evictOldest(): void {
    const oldest = alive.shift();
    if (!oldest) return;
    misses++;
    recorder?.event({ t: elapsedMs, type: "miss", targetId: oldest.id });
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
    expireScheduled();
    nextIndex += 1;
    spawnOne();
  }

  function firstSpawn(): void {
    if (timing.mode === "afterHit") spawnOne();
    else scheduledSpawn();
  }

  function scheduleReload(): void {
    const timing = spawner.timing;
    if (timing.mode !== "afterHit") return;
    const jitter = (rng() * 2 - 1) * timing.jitterMs;
    pendingReloads.push({ atMs: elapsedMs + Math.max(0, timing.delayMs + jitter) });
  }

  /** 到期的补位：maxAlive 满员时保留待办，等空位出现再补。 */
  function flushReloads(): void {
    const maxAlive = spawner.timing.maxAlive;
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

  function expireTargets(): void {
    for (let i = alive.length - 1; i >= 0; i--) {
      const view = alive[i];
      if (timing.mode === "music") {
        const policy = timing.lifetime;
        if (policy?.mode === "time") {
          if (elapsedMs < view.bornAtMs + (policy.ms ?? 1200)) continue;
        } else if (policy) {
          // count 只在出靶时 FIFO 淘汰；sticky 一直留到命中。
          continue;
        } else if (view.beatMs === undefined
          || elapsedMs < view.beatMs + (timing.expireAfterMs ?? EXPIRE_AFTER_MS)) {
          continue;
        }
        alive.splice(i, 1);
        misses++;
        recorder?.event({ t: elapsedMs, type: "miss", targetId: view.id });
        continue;
      }
      const spec = specById.get(view.specId);
      if (!spec || spec.lifetimeMs === null) continue;
      if (elapsedMs - view.bornAtMs < spec.lifetimeMs) continue;
      alive.splice(i, 1);
      // 到期漏球单独计数，进入准确率分母；targetsSeen 只表示生成数。
      if (spec.countsAsMiss) {
        misses++;
        recorder?.event({ t: elapsedMs, type: "miss", targetId: view.id });
      }
      scheduleReload();
    }
  }

  function finish(): void {
    if (timing.mode !== "afterHit") while (alive.length) expireScheduled();
    state = "result";
    result = {
      durationMs: elapsedMs,
      hits: hits.slice(),
      clicks,
      seed: config.seed,
      targetsSeen,
      misses,
      log: recorder
        ? recorder.finish({ durationMs: elapsedMs, inputHz: deps.inputHz?.() ?? 0 })
        : null,
    };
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
    expireTargets();
    if (timing.mode === "afterHit") flushReloads();
    else scheduledSpawn();

    if (recorder && sampleGate.due(elapsedMs)) {
      const view = alive[0] ?? null;
      recorder.sample(
        elapsedMs,
        crosshair.x,
        crosshair.y,
        view ? { id: numericTargetId(view), x: view.x, y: view.y } : null,
        deps.flags?.() ?? 0,
      );
    }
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
    if (state !== "idle") return;
    beginCountdown();
  }

  function pause(): void {
    if (state !== "countdown" && state !== "playing") return;
    stateBeforePause = state;
    state = "paused";
    loop.setPaused(true);
    recorder?.event({ t: elapsedMs, type: "pause" });
  }

  function resume(): void {
    if (state !== "paused") return;
    state = stateBeforePause;
    loop.setPaused(false);
    recorder?.event({ t: elapsedMs, type: "resume" });
  }

  function restart(): void {
    beginCountdown();
  }

  function dispose(): void {
    loop.stop();
    endListeners.clear();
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
    recorder?.event({
      t: elapsedMs,
      type: "click",
      x: crosshair.x / canvas.w,
      y: crosshair.y / canvas.h,
      meta: { hit: view ? 1 : 0 },
    });
    if (!view) return false;
    const spec = specById.get(view.specId);
    if (!spec) return false;

    let hitAudio: LogEvent["meta"];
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
      x: crosshair.x / canvas.w,
      y: crosshair.y / canvas.h,
      rt: Math.max(1, Math.round(age)),
      targetId: view.id,
      targetSpecId: view.specId,
      tMs: Math.round(elapsedMs),
    });
    recorder?.event({
      t: elapsedMs,
      type: "hit",
      targetId: view.id,
      x: crosshair.x / canvas.w,
      y: crosshair.y / canvas.h,
      rtMs: age,
      ...(hitAudio ? { meta: hitAudio } : {}),
    });
    view.hits++;
    if (view.hits >= spec.hitsRequired) {
      const index = alive.indexOf(view);
      if (index >= 0) alive.splice(index, 1);
      scheduleReload();
    }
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

  return { start, pause, resume, restart, dispose, moveBy, click, snapshot, onEnd };
}
