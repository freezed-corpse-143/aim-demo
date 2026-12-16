import type {
  Calibration,
  CrosshairPreset,
  Round,
  Settings,
  SpawnerConfig,
  TargetSpec,
  ValidationIssue,
} from "./types";

/* ------------------------------------------------------------------ 小工具 */

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function checkNumber(
  issues: ValidationIssue[],
  path: string,
  v: unknown,
  lo: number,
  hi: number,
  what: string,
): void {
  if (!isFiniteNumber(v)) {
    issues.push({ path, message: `${what}必须是有限数字` });
  } else if (v < lo || v > hi) {
    issues.push({ path, message: `${what}必须在 ${lo}–${hi} 之间` });
  }
}

function checkInt(
  issues: ValidationIssue[],
  path: string,
  v: unknown,
  lo: number,
  hi: number,
  what: string,
): void {
  if (!isFiniteNumber(v) || !Number.isInteger(v)) {
    issues.push({ path, message: `${what}必须是整数` });
  } else if (v < lo || v > hi) {
    issues.push({ path, message: `${what}必须在 ${lo}–${hi} 之间` });
  }
}

function checkPositive(issues: ValidationIssue[], path: string, v: unknown, what: string): void {
  if (!isFiniteNumber(v) || v <= 0) {
    issues.push({ path, message: `${what}必须大于 0` });
  }
}

function checkBoolean(issues: ValidationIssue[], path: string, v: unknown, what: string): void {
  if (typeof v !== "boolean") issues.push({ path, message: `${what}必须是布尔值` });
}

function checkNonEmptyString(issues: ValidationIssue[], path: string, v: unknown, what: string): void {
  if (typeof v !== "string" || v.length === 0) {
    issues.push({ path, message: `${what}必须是非空字符串` });
  }
}

/* ------------------------------------------------------------------ 校准 */

function calibrationIssues(c: Calibration, base: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path: `${base}.${path}`, message });

  if (c?.schemaVersion !== 1) add("schemaVersion", "schemaVersion 必须为 1");
  if (c?.method !== "swipe360" && c?.method !== "manual") add("method", "未知校准方式");
  checkPositive(issues, `${base}.pxPer360`, c?.pxPer360, "pxPer360");
  if (c?.dpiDeclared !== null) {
    checkInt(issues, `${base}.dpiDeclared`, c?.dpiDeclared, 100, 32000, "dpiDeclared");
  }
  if (c?.pxPerCountEstimate !== null) {
    checkPositive(issues, `${base}.pxPerCountEstimate`, c?.pxPerCountEstimate, "pxPerCountEstimate");
  }
  if (c?.cmPer360Estimate !== null) {
    checkPositive(issues, `${base}.cmPer360Estimate`, c?.cmPer360Estimate, "cmPer360Estimate");
  }
  if (typeof c?.measuredAt !== "string" || !Number.isFinite(Date.parse(c.measuredAt))) {
    add("measuredAt", "measuredAt 无法解析");
  }
  checkInt(issues, `${base}.quality.samples`, c?.quality?.samples, 0, 100000, "samples");
  checkNumber(issues, `${base}.quality.spreadPct`, c?.quality?.spreadPct, 0, 100000, "spreadPct");

  return issues;
}

/* ------------------------------------------------------------------ 靶点 */

export function validateTargetSpec(spec: TargetSpec, base = "target"): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string): void => {
    issues.push({ path: `${base}.${path}`, message });
  };

  checkNonEmptyString(issues, `${base}.id`, spec?.id, "id");
  checkNonEmptyString(issues, `${base}.name`, spec?.name, "name");
  checkNumber(issues, `${base}.weight`, spec?.weight, 0.01, 1000, "weight");
  checkNumber(issues, `${base}.radiusPx`, spec?.radiusPx, 2, 200, "radiusPx");
  checkInt(issues, `${base}.armedMs`, spec?.armedMs, 0, 10_000, "armedMs");
  checkInt(issues, `${base}.hitsRequired`, spec?.hitsRequired, 1, 10, "hitsRequired");
  checkNumber(issues, `${base}.scoreWeight`, spec?.scoreWeight, 0.1, 10, "scoreWeight");

  if (spec?.lifetimeMs !== null && spec?.lifetimeMs !== undefined) {
    checkInt(issues, `${base}.lifetimeMs`, spec.lifetimeMs, 50, 600_000, "lifetimeMs");
    if (isFiniteNumber(spec.lifetimeMs) && isFiniteNumber(spec.armedMs) && spec.lifetimeMs < spec.armedMs) {
      add("lifetimeMs", "lifetimeMs 不能短于 armedMs");
    }
  }

  const curve = spec?.sizeCurve;
  if (curve) {
    checkNumber(issues, `${base}.sizeCurve.fromPx`, curve.fromPx, 2, 400, "fromPx");
    checkNumber(issues, `${base}.sizeCurve.toPx`, curve.toPx, 1, 400, "toPx");
    checkInt(issues, `${base}.sizeCurve.overMs`, curve.overMs, 50, 600_000, "overMs");
    if (curve.easing !== "linear" && curve.easing !== "easeOut") {
      add("sizeCurve.easing", "未知缓动");
    }
  }

  const motion = spec?.motion;
  if (!motion || typeof motion !== "object") {
    add("motion", "缺少 motion");
  } else if (motion.kind === "linear") {
    checkNumber(issues, `${base}.motion.vxPxPerSec`, motion.vxPxPerSec, -5000, 5000, "vxPxPerSec");
    checkNumber(issues, `${base}.motion.vyPxPerSec`, motion.vyPxPerSec, -5000, 5000, "vyPxPerSec");
    checkBoolean(issues, `${base}.motion.bounce`, motion.bounce, "bounce");
  } else if (motion.kind === "sine") {
    if (motion.axis !== "x" && motion.axis !== "y") add("motion.axis", "未知轴");
    checkNumber(issues, `${base}.motion.amplitudePx`, motion.amplitudePx, 4, 2000, "amplitudePx");
    checkInt(issues, `${base}.motion.periodMs`, motion.periodMs, 100, 60_000, "periodMs");
  } else if (motion.kind === "path") {
    if (!Array.isArray(motion.points) || motion.points.length < 2) {
      add("motion.points", "路径至少需要 2 个点");
    }
    checkNumber(issues, `${base}.motion.speedPxPerSec`, motion.speedPxPerSec, 1, 5000, "speedPxPerSec");
    checkBoolean(issues, `${base}.motion.loop`, motion.loop, "loop");
  } else if (motion.kind !== "static") {
    add("motion.kind", "未知运动类型");
  }

  return issues;
}

export function validateSpawner(spawner: SpawnerConfig): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!Array.isArray(spawner?.targets) || spawner.targets.length === 0) {
    issues.push({ path: "spawner.targets", message: "靶点池不能为空" });
    return issues;
  }

  const seen = new Set<string>();
  spawner.targets.forEach((target, index) => {
    issues.push(...validateTargetSpec(target, `spawner.targets[${index}]`));
    if (seen.has(target.id)) {
      issues.push({ path: `spawner.targets[${index}].id`, message: `重复的靶点 id ${target.id}` });
    }
    seen.add(target.id);
  });

  if (spawner.targetPick !== "weighted" && spawner.targetPick !== "cycle") {
    issues.push({ path: "spawner.targetPick", message: "未知抽取规则" });
  }

  const placement = spawner.placement;
  if (placement) {
    const strategies = ["uniform", "sequence", "script", "center", "circle", "x", "y", "distance"];
    if (!strategies.includes(placement.strategy)) {
      issues.push({ path: "spawner.placement.strategy", message: "未知生成位置策略" });
    }
    const checkOptional = (key: "circleRadiusPx" | "maxDeltaXPx" | "maxDeltaYPx" | "maxDistancePx", what: string) => {
      if (placement[key] !== undefined) {
        checkNumber(issues, `spawner.placement.${key}`, placement[key], 0, 10_000, what);
      }
    };
    checkOptional("circleRadiusPx", "中心圆半径");
    checkOptional("maxDeltaXPx", "X 坐标变化阈值");
    checkOptional("maxDeltaYPx", "Y 坐标变化阈值");
    checkOptional("maxDistancePx", "相邻靶距离阈值");
    const required: Record<string, "circleRadiusPx" | "maxDeltaXPx" | "maxDeltaYPx" | "maxDistancePx"> = {
      circle: "circleRadiusPx",
      x: "maxDeltaXPx",
      y: "maxDeltaYPx",
      distance: "maxDistancePx",
    };
    const field = required[placement.strategy];
    if (field && placement[field] === undefined) {
      issues.push({ path: `spawner.placement.${field}`, message: "缺少该位置策略的参数" });
    }
  }

  return issues;
}

/* ------------------------------------------------------------------ 对局 */

export function validateRound(round: Round): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });

  if (round?.schemaVersion !== 1) add("schemaVersion", "schemaVersion 必须为 1");
  if (round?.runId !== undefined && (typeof round.runId !== "string" || round.runId.length === 0)) {
    add("runId", "runId 必须为非空字符串或不设");
  }
  if (round?.mode !== "balls") add("mode", "未知训练模式");
  if (round?.spawner) issues.push(...validateSpawner(round.spawner));

  /* 不变量 9：节奏快照可选，出现时必须自洽；缺失表示普通局或旧局。 */
  const rhythm = round?.rhythm;
  if (rhythm != null) {
    checkNonEmptyString(issues, "rhythm.trackId", rhythm.trackId, "trackId");
    if (typeof rhythm.displayName !== "string" || !rhythm.displayName.trim()) {
      add("rhythm.displayName", "displayName 必须是非空字符串");
    }
    checkNonEmptyString(issues, "rhythm.analyzerVersion", rhythm.analyzerVersion, "analyzerVersion");
    checkInt(issues, "rhythm.targetsShown", rhythm.targetsShown, 0, 100000, "targetsShown");
    checkInt(issues, "rhythm.windowMs", rhythm.windowMs, 1, 1000, "windowMs");
  }
  for (const [i, hit] of (round?.hits ?? []).entries()) {
    if (hit?.beatOffsetMs !== undefined
      && (!isFiniteNumber(hit.beatOffsetMs) || Math.abs(hit.beatOffsetMs) > 60000)) {
      add(`hits[${i}].beatOffsetMs`, "beatOffsetMs 必须是 ±60 秒内的有限数值");
    }
  }

  /* 不变量 5：startedAt 可解析，id 以 epoch ms 开头 */
  const id = round?.id;
  const startedAt = round?.startedAt;
  checkNonEmptyString(issues, "id", id, "id");
  const startedAtMs = typeof startedAt === "string" ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(startedAtMs)) {
    add("startedAt", "startedAt 必须是可解析的 ISO 8601 时间");
  } else if (typeof id === "string" && !id.startsWith(String(startedAtMs))) {
    add("id", `id 必须以 startedAt 的毫秒数 ${startedAtMs} 开头`);
  }

  /* 不变量 6：params 区间 */
  const params = round?.params;
  let maxDurationMs: number | null = null;
  if (params) {
    checkInt(issues, "params.durationSec", params.durationSec, 1, 900, "durationSec");
    const durationSecValid =
      isFiniteNumber(params.durationSec) &&
      Number.isInteger(params.durationSec) &&
      params.durationSec >= 1 &&
      params.durationSec <= 900;
    if (durationSecValid) maxDurationMs = (params.durationSec + 5) * 1000;
    checkInt(issues, "params.radiusPx", params.radiusPx, 2, 40, "radiusPx");
    checkNumber(issues, "params.areaW", params.areaW, 0.2, 1.0, "areaW");
    checkNumber(issues, "params.areaH", params.areaH, 0.2, 1.0, "areaH");
    checkInt(issues, "params.refreshDelayMs", params.refreshDelayMs, 0, 300, "refreshDelayMs");
    if (!["custom", "casual", "standard", "competitive"].includes(params.preset)) {
      add("params.preset", "未知预设");
    }
  } else {
    add("params", "params 缺失");
  }

  /* 不变量 4：durationMs > 0 且 ≤ (durationSec + 5) * 1000 */
  const durationMs = round?.durationMs;
  if (!isFiniteNumber(durationMs) || durationMs <= 0) {
    add("durationMs", "durationMs 必须大于 0");
  } else if (maxDurationMs !== null && durationMs > maxDurationMs) {
    add("durationMs", `durationMs 不能超过 (durationSec + 5) * 1000 = ${maxDurationMs}`);
  }

  /* canvas / input 快照 */
  checkPositive(issues, "canvas.w", round?.canvas?.w, "画布宽度");
  checkPositive(issues, "canvas.h", round?.canvas?.h, "画布高度");
  checkPositive(issues, "canvas.dpr", round?.canvas?.dpr, "devicePixelRatio");
  checkNumber(issues, "input.sensitivity", round?.input?.sensitivity, 0.05, 5.0, "sensitivity");
  checkInt(issues, "input.dpi", round?.input?.dpi, 100, 32000, "dpi");
  checkPositive(issues, "input.yawPerCountDeg", round?.input?.yawPerCountDeg, "yawPerCountDeg");

  /* 不变量 3：0 ≤ hits.length ≤ clicks */
  const clicks = round?.clicks;
  if (!isFiniteNumber(clicks) || !Number.isInteger(clicks) || clicks < 0) {
    add("clicks", "clicks 必须是非负整数");
  }
  if (round?.misses !== undefined && round.misses !== null) {
    checkInt(issues, "misses", round.misses, 0, Number.MAX_SAFE_INTEGER, "到期漏球数");
  }
  const hits = round?.hits;
  if (!Array.isArray(hits)) {
    add("hits", "hits 必须是数组");
  } else {
    /* 不变量 1、2 */
    hits.forEach((h, i) => {
      checkNumber(issues, `hits[${i}].x`, h?.x, 0, 1, "命中 x 坐标");
      checkNumber(issues, `hits[${i}].y`, h?.y, 0, 1, "命中 y 坐标");
      checkInt(issues, `hits[${i}].rt`, h?.rt, 1, 60000, "反应时间 rt");
    });
    if (isFiniteNumber(clicks) && hits.length > clicks) {
      add("hits", `命中数 ${hits.length} 不能超过点击数 ${clicks}`);
    }
  }

  const calibration = round?.calibration;
  if (calibration) issues.push(...calibrationIssues(calibration, "calibration"));

  return issues;
}

/* ------------------------------------------------------------------ 设置 */

export const BUNDLED_SPAWN_SCRIPTS = [
  "uniform.lua", "center.lua", "circle.lua", "x.lua", "y.lua", "distance.lua",
] as const;

export function isBundledSpawnScript(name: string): boolean {
  return (BUNDLED_SPAWN_SCRIPTS as readonly string[]).includes(name);
}

/** 脚本引用校验：null 为内置默认；内置精确小写文件名；本地文件必须为不冲突的安全 basename。 */
export function spawnScriptIssue(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length === 0 || value.length > 128) return "脚本名必须是空值或 1–128 字符字符串";
  if (value !== value.trim() || /[\\/\0]/.test(value) || value === "." || value === "..") return "脚本名必须是单个文件名";
  if (!value.toLowerCase().endsWith(".lua")) return "脚本文件名必须以 .lua 结尾";
  if (isBundledSpawnScript(value)) return null;
  if (BUNDLED_SPAWN_SCRIPTS.some((name) => name.toLowerCase() === value.toLowerCase())) {
    return "本地脚本不能与内置脚本同名";
  }
  return null;
}

function utf8Size(text: string): number {
  let size = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    size += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return size;
}

/** spawn.params 只接受有大小、深度、节点上限的纯 JSON 对象。 */
export function spawnParamsIssue(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "脚本参数必须是 JSON 对象";
  let bytes = 0;
  let nodes = 0;
  let failure: string | null = null;
  const visit = (item: unknown, depth: number): void => {
    if (failure) return;
    if (depth > 8) { failure = "脚本参数嵌套过深（最多 8 层）"; return; }
    nodes++;
    if (nodes > 4096) { failure = "脚本参数项数过多（最多 4096）"; return; }
    bytes += 2;
    if (bytes > 16 * 1024) { failure = "脚本参数超过 16 KiB 上限"; return; }
    if (item === null || typeof item === "boolean") return;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) failure = "脚本参数不能包含非有限数值";
      return;
    }
    if (typeof item === "string") {
      bytes += utf8Size(item);
      if (bytes > 16 * 1024) failure = "脚本参数超过 16 KiB 上限";
      return;
    }
    if (Array.isArray(item)) {
      if (item.length > 4096) { failure = "脚本参数数组过长"; return; }
      for (const entry of item) visit(entry, depth + 1);
      return;
    }
    if (typeof item === "object") {
      for (const [key, entry] of Object.entries(item as Record<string, unknown>)) {
        if (key.length > 256) { failure = "脚本参数键过长"; return; }
        bytes += utf8Size(key) + 3;
        if (bytes > 16 * 1024) { failure = "脚本参数超过 16 KiB 上限"; return; }
        visit(entry, depth + 1);
        if (failure) return;
      }
      return;
    }
    failure = "脚本参数只能包含 JSON 数据";
  };
  try {
    visit(value, 0);
  } catch {
    return "脚本参数不能包含循环引用或不可序列化值";
  }
  return failure;
}

export function validateSettings(s: Settings): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (s?.schemaVersion !== 1) issues.push({ path: "schemaVersion", message: "schemaVersion 必须为 1" });
  checkNumber(issues, "sensitivity", s?.sensitivity, 0.05, 5.0, "sensitivity");
  checkInt(issues, "dpi", s?.dpi, 100, 32000, "dpi");
  checkPositive(issues, "yawPerCountDeg", s?.yawPerCountDeg, "yawPerCountDeg");
  checkBoolean(issues, "invertY", s?.invertY, "invertY");
  checkNonEmptyString(issues, "crosshairId", s?.crosshairId, "crosshairId");
  if (s?.crosshairScale !== undefined) checkNumber(issues, "crosshairScale", s.crosshairScale, 0.25, 4, "准星大小");
  const p = s?.preferences;
  if (p !== undefined) {
    if (!p || typeof p !== "object") return [...issues, { path: "preferences", message: "设置格式错误" }];
    for (const key of ["rawInput", "hollow", "marker", "trail", "saveHistory", "recordTraining"] as const)
      checkBoolean(issues, key, p[key], key);
    for (const key of ["background", "targetColor"] as const)
      if (typeof p[key] !== "string" || !/^#[0-9a-f]{6}$/i.test(p[key])) issues.push({ path: key, message: "颜色格式错误" });
    for (const key of ["musicId", "imageId", "musicName"] as const)
      if (typeof p[key] !== "string" || p[key].length > 512) issues.push({ path: key, message: "素材信息错误" });
    if (!["afterHit", "interval", "music"].includes(p.mode))
      issues.push({ path: "mode", message: "生成策略无效" });
    checkNumber(issues, "brightness", p.brightness, 0, 1, "亮度");
    checkNumber(issues, "musicVolume", p.musicVolume, 0, 1, "音乐音量");
    checkInt(issues, "intervalMs", p.intervalMs, 100, 10000, "生成间隔");
    checkInt(issues, "beatStep", p.beatStep, 1, 8, "鼓点间隔");
    checkInt(issues, "leadMs", p.leadMs, 0, 2000, "出靶提前量");
    /* 短时增强增益/时长始终校验，导入或手改的非法值不能留在配置里。 */
    checkInt(issues, "echoBoostDb", p.echoBoostDb, 0, 12, "短时增强增益");
    checkInt(issues, "echoBoostMs", p.echoBoostMs, 50, 400, "短时增强时长");
    if (!["hit", "length", "time"].includes(p.trailMode))
      issues.push({ path: "trailMode", message: "轨迹存活策略无效" });
    /* 两项始终校验：导入或手改的非法值不能借未启用的模式留在配置里。 */
    checkInt(issues, "trailLengthPx", p.trailLengthPx, 1, 10000, "轨迹路径长度");
    checkInt(issues, "trailLengthMs", p.trailLengthMs, 50, 5000, "轨迹存活时长");
    if (!["sticky", "time", "count"].includes(p.aliveMode))
      issues.push({ path: "aliveMode", message: "靶点存活策略无效" });
    checkInt(issues, "aliveMs", p.aliveMs, 200, 10000, "靶点存活时长");
    checkInt(issues, "aliveLimit", p.aliveLimit, 1, 20, "同屏靶点数");
    if (p.durationMode !== "fixed" && p.durationMode !== "track") {
      issues.push({ path: "durationMode", message: "轮长来源无效" });
    }
    if (p.rounds !== null && (!Number.isInteger(p.rounds) || p.rounds < 1 || p.rounds > 999)) {
      issues.push({ path: "rounds", message: "轮数必须是 1–999 整数或 null（手动退出）" });
    }
    if (p.musicRepeat !== "single" && p.musicRepeat !== "list") {
      issues.push({ path: "musicRepeat", message: "音乐循环只能是 single 或 list" });
    }
    const scriptIssue = spawnScriptIssue(p.spawnScript);
    if (scriptIssue) issues.push({ path: "spawnScript", message: scriptIssue });
    const paramsIssue = spawnParamsIssue(p.spawnParams);
    if (paramsIssue) issues.push({ path: "spawnParams", message: paramsIssue });
    if ((p.mode === "music" || p.durationMode === "track" || p.musicRepeat === "list") && !p.musicId) {
      issues.push({ path: "musicId", message: "请先在背景中选择并保存音乐" });
    }
  }
  checkNonEmptyString(issues, "hitSoundPackId", s?.hitSoundPackId, "hitSoundPackId");
  checkNonEmptyString(issues, "hitFxId", s?.hitFxId, "hitFxId");
  if (s?.voicePackId !== null) {
    checkNonEmptyString(issues, "voicePackId", s?.voicePackId, "voicePackId");
  }
  checkNumber(issues, "audio.masterVolume", s?.audio?.masterVolume, 0, 1, "主音量");
  checkNumber(issues, "audio.hitVolume", s?.audio?.hitVolume, 0, 1, "命中音量");
  checkBoolean(issues, "audio.muted", s?.audio?.muted, "muted");
  checkBoolean(issues, "audio.hitMuted", s?.audio?.hitMuted, "hitMuted");
  checkBoolean(issues, "audio.musicMuted", s?.audio?.musicMuted, "musicMuted");
  if (s?.logSampleHz !== 0 && s?.logSampleHz !== 60 && s?.logSampleHz !== 120) {
    issues.push({ path: "logSampleHz", message: "logSampleHz 只能是 0 / 60 / 120" });
  }
  const calibration = s?.calibration;
  if (calibration) issues.push(...calibrationIssues(calibration, "calibration"));

  return issues;
}

/* ------------------------------------------------------------------ 准星 */

function lineGroupIssues(
  issues: ValidationIssue[],
  base: string,
  g: CrosshairPreset["inner"],
): void {
  checkBoolean(issues, `${base}.visible`, g?.visible, "visible");
  if (g?.segments !== 1 && g?.segments !== 2 && g?.segments !== 4) {
    issues.push({ path: `${base}.segments`, message: "segments 只能是 1 / 2 / 4" });
  }
  checkNumber(issues, `${base}.lengthPx`, g?.lengthPx, 1, 40, "lengthPx");
  checkNumber(issues, `${base}.thicknessPx`, g?.thicknessPx, 1, 10, "thicknessPx");
  checkNumber(issues, `${base}.offsetPx`, g?.offsetPx, 0, 40, "offsetPx");
  checkNumber(issues, `${base}.opacity`, g?.opacity, 0, 1, "opacity");
  if (g?.rotationDeg !== 0 && g?.rotationDeg !== 45) {
    issues.push({ path: `${base}.rotationDeg`, message: "rotationDeg 只能是 0 / 45" });
  }
}

export function validateCrosshair(c: CrosshairPreset): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (c?.schemaVersion !== 1) issues.push({ path: "schemaVersion", message: "schemaVersion 必须为 1" });
  checkNonEmptyString(issues, "id", c?.id, "id");
  checkNonEmptyString(issues, "name", c?.name, "name");
  if (typeof c?.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(c.color)) {
    issues.push({ path: "color", message: "color 必须是 #RRGGBB" });
  }
  checkBoolean(issues, "scaleWithResolution", c?.scaleWithResolution, "scaleWithResolution");

  checkNumber(issues, "outline.thicknessPx", c?.outline?.thicknessPx, 0, 10, "描边粗细");
  checkNumber(issues, "outline.opacity", c?.outline?.opacity, 0, 1, "描边不透明度");
  checkBoolean(issues, "outline.enabled", c?.outline?.enabled, "描边开关");

  checkBoolean(issues, "dot.visible", c?.dot?.visible, "中心点开关");
  checkNumber(issues, "dot.thicknessPx", c?.dot?.thicknessPx, 1, 10, "中心点粗细");
  checkNumber(issues, "dot.opacity", c?.dot?.opacity, 0, 1, "中心点不透明度");

  lineGroupIssues(issues, "inner", c?.inner);
  lineGroupIssues(issues, "outer", c?.outer);

  checkNumber(issues, "error.movement.multiplierPxPerPx", c?.error?.movement?.multiplierPxPerPx, 0, 10, "移动误差倍率");
  checkNumber(issues, "error.firing.multiplierPxPerPx", c?.error?.firing?.multiplierPxPerPx, 0, 10, "开火误差倍率");
  checkBoolean(issues, "error.movement.enabled", c?.error?.movement?.enabled, "移动误差开关");
  checkBoolean(issues, "error.firing.enabled", c?.error?.firing?.enabled, "开火误差开关");

  const sprite = c?.sprite;
  if (sprite) {
    checkNonEmptyString(issues, "sprite.assetId", sprite.assetId, "sprite.assetId");
    checkPositive(issues, "sprite.sizePx", sprite.sizePx, "sprite.sizePx");
    if (sprite.anchor !== "center") {
      issues.push({ path: "sprite.anchor", message: 'sprite.anchor 只能是 "center"' });
    }
    checkNumber(issues, "sprite.opacity", sprite.opacity, 0, 1, "sprite.opacity");
  }

  return issues;
}
