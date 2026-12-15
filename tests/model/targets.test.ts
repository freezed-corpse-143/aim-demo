import { describe, expect, it } from "vitest";
import { validateRound, validateSpawner, validateTargetSpec } from "../../src/model/validate";
import { defaultTarget, migrateRound, migrateTarget } from "../../src/store/migrations";
import type { SpawnerConfig, TargetSpec, ValidationIssue } from "../../src/model/types";

const paths = (issues: ValidationIssue[]): string[] => issues.map((i) => i.path);

const target = (over: Partial<TargetSpec> = {}): TargetSpec => ({ ...defaultTarget(), ...over });

const spawner = (over: Partial<SpawnerConfig> = {}): SpawnerConfig => ({
  schemaVersion: 1,
  id: "sp_default",
  name: "默认",
  timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
  lifetime: { ms: null, countsAsMiss: false },
  placement: {
    strategy: "uniform",
    region: { cx: 0.5, cy: 0.5, w: 0.6, h: 0.6 },
    minDistancePx: 120,
  },
  size: { radiusPx: 16 },
  targetPick: "weighted",
  targets: [defaultTarget()],
  seed: 1,
  ...over,
});

const rawRound = () => ({
  schemaVersion: 1,
  id: `${Date.parse("2026-12-11T20:31:00.000Z")}-1a2b`,
  mode: "balls",
  startedAt: "2026-12-11T20:31:00.000Z",
  durationMs: 60000,
  params: { durationSec: 60, radiusPx: 16, areaW: 0.6, areaH: 0.6, refreshDelayMs: 0, preset: "standard" },
  canvas: { w: 1440, h: 900, dpr: 1 },
  input: { sensitivity: 0.42, dpi: 800, yawPerCountDeg: 0.07 },
  calibration: null,
  seed: 1,
  crosshairId: "ch_standard_cyan",
  spawner: spawner(),
  hitSoundPackId: "hs_click",
  hitFxId: "fx_standard",
  logId: null,
  clicks: 0,
  hits: [],
});

describe("靶点属性校验", () => {
  it("默认靶点合法", () => {
    expect(validateTargetSpec(defaultTarget())).toEqual([]);
  });

  it("weight 必须大于 0", () => {
    expect(paths(validateTargetSpec(target({ weight: 0 })))).toContain("target.weight");
  });

  it("lifetimeMs 不能短于 armedMs", () => {
    const issues = validateTargetSpec(target({ armedMs: 500, lifetimeMs: 300 }));
    expect(issues.some((i) => i.message.includes("armedMs"))).toBe(true);
  });

  it("hitsRequired 至少为 1", () => {
    expect(paths(validateTargetSpec(target({ hitsRequired: 0 })))).toContain("target.hitsRequired");
  });

  it("半径越界被拒", () => {
    expect(paths(validateTargetSpec(target({ radiusPx: 1 })))).toContain("target.radiusPx");
    expect(paths(validateTargetSpec(target({ radiusPx: 2 })))).toEqual([]);
  });

  it("sizeCurve 的 toPx 必须为正", () => {
    const issues = validateTargetSpec(
      target({ sizeCurve: { fromPx: 16, toPx: 0, overMs: 500, easing: "linear" } }),
    );
    expect(paths(issues)).toContain("target.sizeCurve.toPx");
  });

  it("路径运动至少两个点", () => {
    const issues = validateTargetSpec(
      target({ motion: { kind: "path", points: [{ x: 0, y: 0 }], speedPxPerSec: 300, loop: true } }),
    );
    expect(paths(issues)).toContain("target.motion.points");
  });

  it("正弦周期必须为正", () => {
    const issues = validateTargetSpec(
      target({ motion: { kind: "sine", axis: "x", amplitudePx: 100, periodMs: 0 } }),
    );
    expect(paths(issues)).toContain("target.motion.periodMs");
  });

  it("空池被拒", () => {
    expect(paths(validateSpawner(spawner({ targets: [] })))).toContain("spawner.targets");
  });

  it("重复 id 被拒", () => {
    const issues = validateSpawner(spawner({ targets: [defaultTarget(), defaultTarget()] }));
    expect(paths(issues)).toContain("spawner.targets[1].id");
  });

  it("未知抽取规则被拒", () => {
    // 故意构造非法值，只为喂给校验器
    const bad = { ...spawner(), targetPick: "random" } as unknown as SpawnerConfig;
    expect(paths(validateSpawner(bad))).toContain("spawner.targetPick");
  });
});

describe("靶点迁移", () => {
  it("垃圾输入回落为静态默认靶点", () => {
    const t = migrateTarget({});
    expect(t.motion).toEqual({ kind: "static" });
    expect(t.hitsRequired).toBe(1);
    expect(t.lifetimeMs).toBeNull();
  });

  it("保留已有字段", () => {
    const t = migrateTarget({
      id: "t_fast",
      radiusPx: 10,
      weight: 3,
      motion: { kind: "linear", vxPxPerSec: 400, vyPxPerSec: 0, bounce: true },
    });
    expect(t.id).toBe("t_fast");
    expect(t.radiusPx).toBe(10);
    expect(t.motion).toEqual({ kind: "linear", vxPxPerSec: 400, vyPxPerSec: 0, bounce: true });
  });

  it("旧局缺少 targets 时补默认池", () => {
    const raw = rawRound();
    const legacy = { ...raw, spawner: { ...raw.spawner, targets: undefined } };
    const round = migrateRound(legacy);
    expect(round.spawner.targets).toHaveLength(1);
    expect(round.spawner.targets[0].id).toBe("t_standard");
  });

  it("validateRound 透传靶点问题", () => {
    const raw = rawRound();
    raw.spawner.targets[0].weight = 0;
    const round = migrateRound(raw);
    expect(paths(validateRound(round))).toContain("spawner.targets[0].weight");
  });
});
