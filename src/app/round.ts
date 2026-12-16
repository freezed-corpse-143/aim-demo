import type {
  Round,
  RoundLogV2,
  RoundParams,
  SessionConfig,
  SessionResult,
  Settings,
  SpawnerConfig,
  TargetSpec,
  ValidationIssue,
} from "../model/types";
import { validateRound } from "../model/validate";
import { ON_BEAT_MS } from "../model/rhythm";
import { defaultTarget } from "../store/migrations";

const SPAWNER_ID = "sp_from_params";

/** 把 UI 的训练参数翻译成一份单靶点生成器快照。 */
export function spawnerFromParams(params: RoundParams, seed: number): SpawnerConfig {
  const target: TargetSpec = { ...defaultTarget(), radiusPx: params.radiusPx };
  return {
    schemaVersion: 1,
    id: SPAWNER_ID,
    name: "由训练参数生成",
    timing: {
      mode: "afterHit",
      delayMs: params.refreshDelayMs,
      jitterMs: 0,
      intervalMs: 0,
      maxAlive: 1,
    },
    lifetime: { ms: null, countsAsMiss: false },
    placement: {
      strategy: "uniform",
      region: { cx: 0.5, cy: 0.5, w: params.areaW, h: params.areaH },
      minDistancePx: 0,
    },
    size: { radiusPx: params.radiusPx },
    targetPick: "weighted",
    targets: [target],
    seed,
  };
}

export interface RoundBuildInput {
  result: SessionResult;
  /** 开局时冻结的会话配置（含 spawner 快照与 seed）。 */
  session: SessionConfig;
  settings: Settings;
  canvas: { w: number; h: number; dpr: number };
  /** 便于测试固定时间；默认当前时间。 */
  startedAt?: string;
  /** id 后缀，4 位 base36；默认取 seed。 */
  suffix?: string;
}

export interface RoundBuild {
  round: Round;
  issues: ValidationIssue[];
  /** 会话日志的 roundId/runId 已对齐到 round；未采样时为 null。 */
  log: RoundLogV2 | null;
}

/**
 * 把一局结果组装成持久化记录并校验。
 * 校验失败不抛错：调用方决定是否落库（当前实现拒绝写入并保留问题）。
 */
export function buildRound(input: RoundBuildInput): RoundBuild {
  const startedAt = input.startedAt ?? new Date().toISOString();
  const startedMs = Date.parse(startedAt);
  const suffix =
    input.suffix ??
    (input.result.seed >>> 0).toString(36).padStart(4, "0").slice(-4);
  // 开局冻结的设置快照优先，避免局内/跨标签设置变化污染本局。
  const effective = input.session.settings ?? input.settings;

  const round: Round = {
    id: `${startedMs}-${suffix}`,
    schemaVersion: 1,
    runId: input.session.runId,
    mode: "balls",
    startedAt,
    durationMs: input.result.durationMs,
    params: input.session.params,
    canvas: input.canvas,
    input: {
      sensitivity: effective.sensitivity,
      dpi: effective.dpi,
      yawPerCountDeg: effective.yawPerCountDeg,
    },
    calibration: effective.calibration,
    seed: input.session.seed,
    crosshairId: effective.crosshairId,
    spawner: input.session.spawner,
    hitSoundPackId: effective.hitSoundPackId,
    hitFxId: effective.hitFxId,
    logId: null,
    clicks: input.result.clicks,
    misses: input.result.misses,
    hits: input.result.hits,
    ...(input.session.rhythm
      ? { rhythm: { ...input.session.rhythm, targetsShown: input.result.targetsSeen, windowMs: ON_BEAT_MS } }
      : {}),
  };

  const log = input.result.log
    ? { ...input.result.log, roundId: round.id, runId: input.session.runId }
    : null;
  return { round, issues: validateRound(round), log };
}
