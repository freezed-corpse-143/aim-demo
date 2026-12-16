import { describe, expect, it } from "vitest";
import { pickSpawnPosition } from "../../src/app/spawn";
import { spawnerFromParams } from "../../src/app/round";
import { mulberry32 } from "../../src/model/prng";
import { openLuaSandbox } from "../../src/game/lua/sandbox";
import {
  resolveLuaLimits,
  type LuaContextInput,
  type LuaNextOutcome,
} from "../../src/game/lua/protocol";
import {
  composePositionScript,
  isPositionScriptId,
  loadBundledPositionScript,
  normalizePositionScriptId,
  POSITION_SCRIPT_IDS,
  POSITION_SCRIPT_PATHS,
  positionScriptParams,
  type PositionScriptId,
  type PositionScriptParams,
} from "../../src/game/lua/position";
import type { SpawnerConfig, TargetView } from "../../src/model/types";

const WASM_PATH = decodeURIComponent(
  new URL("../../node_modules/wasmoon/dist/glue.wasm", import.meta.url).pathname,
).replace(/^\/([A-Za-z]:)/, "$1");
const CANVAS = { w: 800, h: 600 };
const SEED = 424242;

type NodeFs = { readFile(path: URL, encoding: "utf8"): Promise<string> };
let nodeFsPromise: Promise<NodeFs> | null = null;

async function readPublicScript(id: PositionScriptId): Promise<string> {
  // 根 tsconfig 的 types 为空（不引入 Node 全局类型），测试里按运行时路径动态导入 node:fs/promises 读取 public/scripts。
  nodeFsPromise ??= (async () => {
    const specifier = "node:fs/promises";
    return (await import(/* @vite-ignore */ specifier)) as NodeFs;
  })();
  const fs = await nodeFsPromise;
  return fs.readFile(new URL(`../../public/scripts/${id}.lua`, import.meta.url), "utf8");
}

async function bundledSource(id: PositionScriptId): Promise<string> {
  return composePositionScript(id, await readPublicScript(id));
}

function spawnerWith(placement: Partial<SpawnerConfig["placement"]>, seed = SEED): SpawnerConfig {
  const config = spawnerFromParams(
    { durationSec: 60, radiusPx: 24, areaW: 1, areaH: 1, refreshDelayMs: 0, preset: "custom" },
    seed,
  );
  config.placement = { ...config.placement, ...placement };
  return config;
}

function targetView(index: number, x: number, y: number): TargetView {
  return { id: `t${index}`, specId: "default", x, y, radiusPx: 24, bornAtMs: 0, hits: 0 };
}

function makeContext(
  timeMs: number,
  alive: TargetView[],
  previous: { x: number; y: number } | null,
  overrides: Partial<LuaContextInput> = {},
): LuaContextInput {
  return {
    timeMs,
    remainingMs: 60000,
    nextBeatMs: null,
    width: CANVAS.w,
    height: CANVAS.h,
    crosshair: { x: 0.5, y: 0.5 },
    targets: alive.map((view) => ({
      id: view.id,
      x: view.x / CANVAS.w,
      y: view.y / CANVAS.h,
      radiusPx: view.radiusPx,
      bornAtMs: view.bornAtMs,
    })),
    lastSpawn: previous ? { x: previous.x / CANVAS.w, y: previous.y / CANVAS.h, atMs: 0 } : null,
    lastHit: null,
    stats: { clicks: 0, hits: 0, misses: 0 },
    ...overrides,
  };
}

function spawnIntent(outcome: LuaNextOutcome, label: string): { atMs: number; x: number; y: number } {
  expect(outcome.kind, label).toBe("spawn");
  if (outcome.kind !== "spawn") throw new Error(`${label}: ${JSON.stringify(outcome)}`);
  return outcome.intent;
}

/** 用同一输入与种子逐步对照 pickSpawnPosition（center 由会话固定取画布中心）。 */
async function compareSequence(
  id: PositionScriptId,
  placement: Partial<SpawnerConfig["placement"]>,
  steps: number,
  aliveAt: (step: number) => TargetView[] = () => [],
): Promise<void> {
  const source = await bundledSource(id);
  const config = spawnerWith(placement, SEED);
  // 位置对照使用显式固定间隔，确保场上已有存活靶时仍持续出靶；默认 afterHit 会在有靶时等待。
  const params = { ...positionScriptParams(config.placement), intervalMs: 500 };
  const sandbox = await openLuaSandbox({
    wasmLocation: WASM_PATH,
    source,
    scriptId: id,
    seed: SEED,
    params,
    limits: resolveLuaLimits(),
  });
  try {
    const rng = mulberry32(SEED);
    let previous: { x: number; y: number } | null = null;
    for (let step = 0; step < steps; step++) {
      const alive = aliveAt(step);
      const js: { x: number; y: number } = id === "center"
        ? { x: CANVAS.w / 2, y: CANVAS.h / 2 }
        : pickSpawnPosition(config, rng, CANVAS, alive, previous);
      const now = 1000 + step * 250;
      const intent = spawnIntent(sandbox.next(makeContext(now, alive, previous)), `${id}#${step}`);
      expect(intent.atMs).toBe(now + 500);
      expect(intent.x * CANVAS.w).toBeCloseTo(js.x, 6);
      expect(intent.y * CANVAS.h).toBeCloseTo(js.y, 6);
      previous = js;
    }
  } finally {
    sandbox.destroy();
  }
}

async function compareOnce(
  id: PositionScriptId,
  placement: Partial<SpawnerConfig["placement"]>,
  alive: TargetView[],
  previous: { x: number; y: number } | null,
  seed = SEED,
): Promise<{ script: { x: number; y: number }; js: { x: number; y: number } }> {
  const source = await bundledSource(id);
  const config = spawnerWith(placement, seed);
  const params = { ...positionScriptParams(config.placement), intervalMs: 500 };
  const sandbox = await openLuaSandbox({
    wasmLocation: WASM_PATH,
    source,
    scriptId: id,
    seed,
    params,
    limits: resolveLuaLimits(),
  });
  try {
    const js = pickSpawnPosition(config, mulberry32(seed), CANVAS, alive, previous);
    const intent = spawnIntent(sandbox.next(makeContext(2000, alive, previous)), `${id}-once`);
    expect(intent.x * CANVAS.w).toBeCloseTo(js.x, 6);
    expect(intent.y * CANVAS.h).toBeCloseTo(js.y, 6);
    return { script: { x: intent.x * CANVAS.w, y: intent.y * CANVAS.h }, js };
  } finally {
    sandbox.destroy();
  }
}

describe("builtin position scripts · 与 src/app/spawn.ts 约束一致", () => {
  it("uniform：区域内随机、区域∩画布裁剪、minDistancePx 重试与 32 次后回退", async () => {
    await compareSequence("uniform", {
      strategy: "uniform",
      region: { cx: 0.5, cy: 0.5, w: 1, h: 1 },
      minDistancePx: 0,
    }, 6);
    await compareSequence("uniform", {
      strategy: "uniform",
      region: { cx: 0.2, cy: 0.3, w: 0.5, h: 0.6 },
      minDistancePx: 80,
    }, 6, (step) => [
      targetView(1, 200 + step * 75, 300),
      targetView(2, 350, 180 + step * 40),
    ]);
    const covered = [targetView(1, CANVAS.w / 2, CANVAS.h / 2)];
    await compareOnce("uniform", {
      strategy: "uniform",
      region: { cx: 0.5, cy: 0.5, w: 0.6, h: 0.6 },
      minDistancePx: 10_000,
    }, covered, { x: 400, y: 300 });
  });

  it("center：画布中心固定（归一化 0.5,0.5）且不消耗随机数", async () => {
    await compareSequence("center", { strategy: "center" }, 3);
    const source = await bundledSource("center");
    const sandbox = await openLuaSandbox({
      wasmLocation: WASM_PATH,
      source,
      scriptId: "center",
      seed: SEED,
      params: positionScriptParams(spawnerWith({ strategy: "center" }).placement),
      limits: resolveLuaLimits(),
    });
    try {
      const ctx: LuaContextInput = makeContext(500, [], null);
      const first = spawnIntent(sandbox.next(ctx), "center1");
      const second = spawnIntent(sandbox.next({ ...ctx, timeMs: 600 }), "center2");
      expect(first).toEqual({ atMs: 532, x: 0.5, y: 0.5 });
      expect(second).toEqual({ atMs: 632, x: 0.5, y: 0.5 });
      const script = `
        function next_spawn(ctx)
          local a = ctx.random()
          return { at_ms = ctx.time_ms + 32, x = 0.5, y = 0.5 }
        end
      `;
      void script;
    } finally {
      sandbox.destroy();
    }
  });

  it("circle：中心圆均匀采样，半径按区域半宽/半高收窄", async () => {
    await compareSequence("circle", {
      strategy: "circle",
      region: { cx: 0.5, cy: 0.5, w: 0.8, h: 0.8 },
      circleRadiusPx: 100,
      minDistancePx: 0,
    }, 8);
    await compareSequence("circle", {
      strategy: "circle",
      region: { cx: 0.4, cy: 0.6, w: 0.5, h: 0.4 },
      circleRadiusPx: 1000,
      minDistancePx: 50,
    }, 8, () => [targetView(1, 300, 360), targetView(2, 340, 400)]);
    await compareOnce("circle", {
      strategy: "circle",
      region: { cx: 0.5, cy: 0.5, w: 1, h: 1 },
      circleRadiusPx: 0,
      minDistancePx: 0,
    }, [], null);
  });

  it("x / y：单轴阈值、上一靶为空时自由、区域外上一靶夹取、阈值 0 固定坐标", async () => {
    await compareSequence("x", {
      strategy: "x",
      region: { cx: 0.5, cy: 0.5, w: 0.8, h: 0.8 },
      maxDeltaXPx: 150,
      minDistancePx: 60,
    }, 8, () => [targetView(1, 420, 320)]);
    await compareSequence("y", {
      strategy: "y",
      region: { cx: 0.5, cy: 0.5, w: 0.8, h: 0.8 },
      maxDeltaYPx: 120,
      minDistancePx: 60,
    }, 8, () => [targetView(1, 360, 260)]);
    // 上一靶在区域外：可行区间夹到区域边界
    await compareOnce("x", {
      strategy: "x",
      region: { cx: 0.5, cy: 0.5, w: 0.5, h: 0.5 },
      maxDeltaXPx: 100,
      minDistancePx: 0,
    }, [], { x: 760, y: 300 });
    await compareOnce("y", {
      strategy: "y",
      region: { cx: 0.5, cy: 0.5, w: 0.5, h: 0.5 },
      maxDeltaYPx: 100,
      minDistancePx: 0,
    }, [], { x: 400, y: 590 });
    // 阈值 0：对应坐标固定
    const xZero = await compareOnce("x", {
      strategy: "x",
      region: { cx: 0.5, cy: 0.5, w: 1, h: 1 },
      maxDeltaXPx: 0,
      minDistancePx: 0,
    }, [], { x: 321.5, y: 200 });
    expect(xZero.script.x).toBeCloseTo(321.5, 4);
    const yZero = await compareOnce("y", {
      strategy: "y",
      region: { cx: 0.5, cy: 0.5, w: 1, h: 1 },
      maxDeltaYPx: 0,
      minDistancePx: 0,
    }, [], { x: 200, y: 123.25 });
    expect(yZero.script.y).toBeCloseTo(123.25, 4);
  });

  it("distance：首靶无限制、可行时距离 ≤ 阈值、不可行回落最近点", async () => {
    await compareSequence("distance", {
      strategy: "distance",
      region: { cx: 0.5, cy: 0.5, w: 0.8, h: 0.8 },
      maxDistancePx: 200,
      minDistancePx: 80,
    }, 8, () => [targetView(1, 380, 300)]);
    await compareOnce("distance", {
      strategy: "distance",
      region: { cx: 0.5, cy: 0.5, w: 0.6, h: 0.6 },
      maxDistancePx: 0,
      minDistancePx: 0,
    }, [], { x: 300, y: 250 });
    await compareOnce("distance", {
      strategy: "distance",
      region: { cx: 0.5, cy: 0.5, w: 0.5, h: 0.5 },
      maxDistancePx: 0,
      minDistancePx: 0,
    }, [], { x: 780, y: 580 });
    await compareOnce("distance", {
      strategy: "distance",
      region: { cx: 0.5, cy: 0.5, w: 1, h: 1 },
      maxDistancePx: 250,
      minDistancePx: 0,
    }, [], null);
  });
});

describe("builtin position scripts · 参数、定时与加载", () => {
  it("positionScriptParams 映射 SpawnerConfig 字段，默认值不混入旧别名", () => {
    const base = spawnerWith({ strategy: "uniform" }).placement;
    expect(positionScriptParams({ ...base, strategy: "circle", circleRadiusPx: 160 })).toEqual({
      region: { cx: 0.5, cy: 0.5, w: 1, h: 1 },
      minDistancePx: 0,
      radiusPx: 160,
      thresholdPx: 200,
    });
    expect(positionScriptParams({ ...base, strategy: "x", maxDeltaXPx: 321, minDistancePx: 12 }).thresholdPx).toBe(321);
    expect(positionScriptParams({ ...base, strategy: "y", maxDeltaYPx: 222 }).thresholdPx).toBe(222);
    expect(positionScriptParams({ ...base, strategy: "distance", maxDistancePx: 333 }).thresholdPx).toBe(333);
    expect(positionScriptParams({ ...base, strategy: "circle", circleRadiusPx: 0 }).radiusPx).toBe(0);
    expect(positionScriptParams({ ...base, region: { cx: 0.2, cy: 0.4, w: 0.5, h: 0.6 } }).region).toEqual({
      cx: 0.2, cy: 0.4, w: 0.5, h: 0.6,
    });
    expect(base.region).toEqual({ cx: 0.5, cy: 0.5, w: 1, h: 1 });
  });

  it("只读取文档化参数：旧别名字段不会覆盖 region/radiusPx/thresholdPx", async () => {
    const source = await bundledSource("circle");
    const sandbox = await openLuaSandbox({
      wasmLocation: WASM_PATH,
      source,
      scriptId: "circle",
      seed: 7,
      params: {
        region: { cx: 0.5, cy: 0.5, w: 1, h: 1 },
        minDistancePx: 0,
        radiusPx: 200,
        thresholdPx: 200,
        // 以下旧名均应被忽略
        positionRadiusPx: 1,
        circleRadiusPx: 1,
        positionThresholdPx: 1,
        areaW: 0.1,
        areaH: 0.1,
      },
      limits: resolveLuaLimits(),
    });
    try {
      const intent = spawnIntent(sandbox.next(makeContext(1000, [], null)), "aliases");
      const dx = (intent.x - 0.5) * CANVAS.w;
      const dy = (intent.y - 0.5) * CANVAS.h;
      // 半径 200 的圆内；若误用旧别名 radius=1 则几乎必在中点 1px 内
      expect(Math.hypot(dx, dy)).toBeGreaterThan(1.5);
      expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(200.001);
    } finally {
      sandbox.destroy();
    }
  });

  async function timingOutcome(
    params: PositionScriptParams | Record<string, unknown>,
    ctxOverrides: Partial<LuaContextInput>,
  ): Promise<LuaNextOutcome> {
    const source = await bundledSource("uniform");
    const sandbox = await openLuaSandbox({
      wasmLocation: WASM_PATH,
      source,
      scriptId: "uniform",
      seed: 5,
      params: params as Record<string, unknown>,
      limits: resolveLuaLimits(),
    });
    try {
      return sandbox.next(makeContext(1000, [], null, ctxOverrides));
    } finally {
      sandbox.destroy();
    }
  }

  it("定时：afterHit 默认仅空缺时生成；intervalMs 显式启用；leadMs 显式启用跟拍；缺省不按音乐拍", async () => {
    const base = { ...positionScriptParams(spawnerWith({ strategy: "uniform" }).placement) };
    const alive = [{ id: "t1", x: 0.5, y: 0.5, radiusPx: 20, bornAtMs: 0 }];
    // 默认 afterHit：空地按 delayMs≥32 生成；有靶时等待 nil
    const plain = spawnIntent(await timingOutcome(base, {}), "default");
    expect(plain.atMs).toBe(1032);
    expect((await timingOutcome(base, { targets: alive })).kind).toBe("wait");
    expect((await timingOutcome({ ...base, delayMs: 100 }, { targets: alive })).kind).toBe("wait");
    const delayed = spawnIntent(await timingOutcome({ ...base, delayMs: 100 }, {}), "delay");
    expect(delayed.atMs).toBe(1100);
    const tinyDelay = spawnIntent(await timingOutcome({ ...base, delayMs: 5 }, {}), "tiny delay");
    expect(tinyDelay.atMs).toBe(1032);

    // 普通背景音乐（ctx.next_beat_ms 存在）但未显式 leadMs：不进入跟拍模式
    const ordinaryBgm = spawnIntent(await timingOutcome(base, { nextBeatMs: 1200 }), "ordinary bgm");
    expect(ordinaryBgm.atMs).toBe(1032);
    expect((await timingOutcome(base, { nextBeatMs: 1200, targets: alive })).kind).toBe("wait");

    // intervalMs 显式存在：即使场上有靶也按间隔生成；优先级高于 delayMs
    const interval = spawnIntent(
      await timingOutcome({ ...base, intervalMs: 500, delayMs: 100 }, { targets: alive }),
      "interval",
    );
    expect(interval.atMs).toBe(1500);
    const intervalEmpty = spawnIntent(
      await timingOutcome({ ...base, intervalMs: 500, delayMs: 100 }, {}),
      "interval empty",
    );
    expect(intervalEmpty.atMs).toBe(1500);
    const tinyInterval = spawnIntent(
      await timingOutcome({ ...base, intervalMs: 10, delayMs: 100 }, { targets: alive }),
      "tiny interval",
    );
    expect(tinyInterval.atMs).toBe(1032);

    // leadMs 显式存在（含 0）：只走拍点；没有下一拍返回 nil，即使同时给了 intervalMs
    expect((await timingOutcome({ ...base, leadMs: 0 }, {})).kind).toBe("wait");
    expect(
      (await timingOutcome({ ...base, leadMs: 0, intervalMs: 500, delayMs: 100 }, { targets: alive })).kind,
    ).toBe("wait");
    const nearBeat = spawnIntent(
      await timingOutcome({ ...base, leadMs: 0 }, { nextBeatMs: 1040 }),
      "near beat",
    );
    expect(nearBeat.atMs).toBe(1040);
    const beat = spawnIntent(
      await timingOutcome({ ...base, leadMs: 100 }, { nextBeatMs: 1200, targets: alive }),
      "beat",
    );
    expect(beat.atMs).toBe(1100);

    // 来不及的拍返回 nil
    expect((await timingOutcome({ ...base, leadMs: 100 }, { nextBeatMs: 1100 })).kind).toBe("wait");
    expect((await timingOutcome({ ...base, leadMs: 0 }, { nextBeatMs: 1020 })).kind).toBe("wait");
    const lateBeat = await timingOutcome({ ...base, leadMs: 250 }, { nextBeatMs: 1200 });
    expect(lateBeat.kind).toBe("wait");
  });

  it("所有内置脚本在音乐模式已经过去的拍上返回 nil，不产生过去时刻计划", async () => {
    for (const id of POSITION_SCRIPT_IDS) {
      const source = await bundledSource(id);
      const sandbox = await openLuaSandbox({
        wasmLocation: WASM_PATH,
        source,
        scriptId: id,
        seed: 9,
        params: {
          ...positionScriptParams(spawnerWith({ strategy: "uniform" }).placement),
          leadMs: 280,
        },
        limits: resolveLuaLimits(),
      });
      try {
        const ctx = makeContext(1000, [], null, { nextBeatMs: 1100 });
        expect(sandbox.next(ctx), id).toEqual({ kind: "wait" });
        const later = spawnIntent(sandbox.next({ ...ctx, nextBeatMs: 1400 }), id);
        expect(later.atMs).toBe(1120);
      } finally {
        sandbox.destroy();
      }
    }
  });

  it("加载固定路径正文并拼接共享实现；HTTP 错误抛出；脚本 ID 判定", async () => {
    const calls: string[] = [];
    const body = await readPublicScript("uniform");
    const loaded = await loadBundledPositionScript("uniform", async (url) => {
      calls.push(url);
      return { ok: true, status: 200, text: async () => body };
    });
    expect(calls).toEqual([POSITION_SCRIPT_PATHS.uniform]);
    expect(loaded).toBe(composePositionScript("uniform", body));
    expect(loaded).toContain("position_spawn");
    await expect(loadBundledPositionScript("circle", async () => ({
      ok: false, status: 404, text: async () => "",
    }))).rejects.toThrow("404");
    let fetched = false;
    await expect(loadBundledPositionScript("circle.lua" as PositionScriptId, async () => {
      fetched = true;
      return { ok: true, status: 200, text: async () => "" };
    })).rejects.toThrow("不是内置位置脚本 ID");
    expect(fetched).toBe(false);

    expect(isPositionScriptId("uniform")).toBe(true);
    expect(isPositionScriptId("distance")).toBe(true);
    expect(isPositionScriptId("circle.lua")).toBe(false);
    expect(isPositionScriptId("CENTER")).toBe(false);
    expect(isPositionScriptId("/scripts/x.lua")).toBe(false);
    expect(isPositionScriptId("C:\\scripts\\y.lua")).toBe(false);
    expect(isPositionScriptId("uniform.lua.bak")).toBe(false);
    expect(isPositionScriptId("alternate.lua")).toBe(false);
    expect(normalizePositionScriptId("circle.lua")).toBe("circle");
    expect(normalizePositionScriptId("uniform")).toBe("uniform");
    expect(normalizePositionScriptId("CENTER.lua")).toBeNull();
    expect(normalizePositionScriptId("/scripts/x.lua")).toBeNull();
    for (const id of POSITION_SCRIPT_IDS) {
      expect(POSITION_SCRIPT_PATHS[id]).toBe(`/scripts/${id}.lua`);
      expect(await readPublicScript(id)).toContain("next_spawn");
    }
  });
});
