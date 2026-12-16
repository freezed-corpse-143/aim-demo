import { describe, expect, it } from "vitest";
import {
  PlayController,
  recreateScriptForRound,
  type DisposePlayInput,
  type LaunchRoundInput,
  type PlaySnapshot,
  type PrepareRoundInput,
  type RoundPrepare,
} from "../../src/app/play-controller";
import { RoundResultManager } from "../../src/app/round-results";
import { createLogger, memorySink } from "../../src/app/logger";
import { spawnerFromParams } from "../../src/app/round";
import type {
  LuaScriptRunner,
  MusicTrack,
  Preferences,
  Round,
  RoundStore,
  SessionConfig,
  SessionResult,
} from "../../src/model/types";
import { defaultPreferences, defaultSettings, defaultTraining } from "../../src/store/migrations";

const track = (id: string, name: string): MusicTrack => ({
  id,
  displayName: name,
  format: "wav",
  sizeBytes: 1000,
  durationMs: 2000,
  importedAt: "2026-12-16T00:00:00.000Z",
});

function session(runId: string, scriptId?: string): SessionConfig {
  const training = defaultTraining();
  const settings = defaultSettings();
  return {
    durationMs: 1000,
    runId,
    settings,
    countdownMs: 3000,
    canvas: { w: 800, h: 600 },
    params: training,
    spawner: spawnerFromParams(training, 1),
    seed: 1,
    ...(scriptId ? { scriptId } : {}),
  };
}

function fakeRunner(scriptId = "center", hash = "a".repeat(64)): LuaScriptRunner & { disposedCount: number } {
  const runner = {
    runId: "script-run",
    scriptId,
    scriptHash: hash,
    next: async () => ({ kind: "wait" as const, runId: "script-run", seq: 1 }),
    dispose: () => { runner.disposedCount += 1; },
    disposedCount: 0,
  };
  return runner;
}

function makeResult(over: Partial<SessionResult> = {}): SessionResult {
  return {
    durationMs: 10_000,
    hits: [],
    clicks: 0,
    seed: 1,
    targetsSeen: 0,
    misses: 0,
    log: null,
    ...over,
  };
}

function hit(rt: number) {
  return { x: 0.5, y: 0.5, rt, targetId: "t1", targetSpecId: "t_standard", tMs: 100 };
}

function memoryRounds(): RoundStore & { added: Round[] } {
  const added: Round[] = [];
  return {
    added,
    list: async () => [...added],
    add: async (round) => { added.unshift(round); },
    clear: async () => { added.length = 0; },
  };
}

async function settle(condition: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (condition()) return;
    await Promise.resolve();
  }
  if (!condition()) throw new Error(`timed out waiting for ${label}`);
}

async function drainMicrotasks(count = 12): Promise<void> {
  for (let i = 0; i < count; i++) await Promise.resolve();
}

function setup(over: {
  prefs?: Partial<Preferences>;
  tracks?: MusicTrack[];
  listTracks?: () => Promise<MusicTrack[]>;
  loadTrack?: (track: MusicTrack) => Promise<boolean>;
  prepare?: (input: PrepareRoundInput) => RoundPrepare;
  launch?: (input: LaunchRoundInput) => Promise<boolean>;
  stopRecording?: () => Promise<unknown>;
  waitForRestore?: () => Promise<void> | null;
  restorePreferences?: () => Preferences;
  restartActiveSession?: () => Promise<void>;
} = {}) {
  const prefs = { ...defaultPreferences(), ...(over.prefs ?? {}) };
  const settings = { ...defaultSettings(), preferences: prefs };
  const training = defaultTraining();
  const snapshot: PlaySnapshot = { settings, training, preferences: prefs };
  const store = memoryRounds();
  const results = new RoundResultManager({
    rounds: store,
    logs: () => null,
    log: createLogger(memorySink()),
  });
  const canvas = { isConnected: true, getBoundingClientRect: () => ({ width: 800, height: 600 }) } as unknown as HTMLCanvasElement;
  const prepares: PrepareRoundInput[] = [];
  const launches: Array<{ input: LaunchRoundInput; isCurrent: () => boolean }> = [];
  const cleanups: DisposePlayInput[] = [];
  const startErrors: Array<{ kind: "list-empty" | "prepare"; message: string }> = [];
  let finishCount = 0;
  let logExportClears = 0;
  let presentRestartCount = 0;
  let playing = true;
  let runSeq = 0;
  const controller = new PlayController({
    results,
    log: createLogger(memorySink()),
    readSnapshot: () => snapshot,
    restorePreferences: over.restorePreferences ?? (() => prefs),
    getCanvas: () => canvas,
    isPlayingRoute: () => playing,
    prepareRound: (input) => {
      prepares.push(input);
      if (over.prepare) return over.prepare(input);
      return {
        ok: true,
        value: { session: session(input.runId), musicGain: 0.5, musicMuted: false },
      };
    },
    launchRound: async (input) => {
      launches.push({ input, isCurrent: input.isCurrent });
      if (over.launch) return await over.launch(input);
      return true;
    },
    listTracks: over.listTracks ?? (async () => over.tracks ?? []),
    loadTrack: over.loadTrack ?? (async () => true),
    waitForRestore: over.waitForRestore ?? (() => null),
    stopRecording: over.stopRecording ?? (async () => null),
    cleanup: (input) => { cleanups.push(input); },
    requiresMusic: () => false,
    clearLogExportInfo: () => { logExportClears += 1; },
    onStartError: (input) => { startErrors.push(input); },
    onFinish: () => { finishCount += 1; },
    restartActiveSession: over.restartActiveSession ?? (async () => {}),
    presentRestart: () => {
      presentRestartCount += 1;
      playing = true;
    },
    newRunId: () => `run-${++runSeq}`,
  });
  return {
    controller,
    results,
    store,
    canvas,
    prefs,
    prepares,
    launches,
    cleanups,
    startErrors,
    snapshot,
    setPlaying(value: boolean) { playing = value; },
    get finishCount() { return finishCount; },
    get logExportClears() { return logExportClears; },
    get presentRestartCount() { return presentRestartCount; },
  };
}

describe("PlayController", () => {
  it("单轮 mount 使用首个 3000ms 倒计时，结束后提交、刷新、清理并产出最终结果", async () => {
    const h = setup({ prefs: { rounds: 1 } });
    await h.controller.mount(h.canvas);
    expect(h.prepares).toHaveLength(1);
    expect(h.prepares[0]).toMatchObject({ baseMs: 0, countdownMs: 3000, runId: "run-1" });
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0]!.isCurrent()).toBe(true);
    h.launches[0]!.input.onEnd(makeResult({ clicks: 2 }), session("run-1"), "2026-12-16T00:00:00.000Z");
    await settle(() => h.finishCount === 1, "finish");
    expect(h.results.rounds).toHaveLength(1);
    expect(h.results.lastResult?.latest?.round.clicks).toBe(2);
    expect(h.results.lastRunSummary).toBeNull();
    expect(h.cleanups).toHaveLength(1);
    expect(h.cleanups[0]).toMatchObject({ needsRestore: false });
    expect(h.logExportClears).toBe(1);
    expect(h.controller.currentRun()).toBeNull();
    expect(h.launches[0]!.isCurrent()).toBe(false);
    expect(h.startErrors).toEqual([]);
  });

  it("同曲多局逐轮推进 baseMs/0 倒计时，并按总计数生成连续汇总", async () => {
    const h = setup({ prefs: { rounds: 2 } });
    await h.controller.mount(h.canvas);
    h.launches[0]!.input.onEnd(
      makeResult({ durationMs: 10_000, clicks: 3, hits: [hit(100)], misses: 0 }),
      session("run-1"),
      "2026-12-16T00:00:00.000Z",
    );
    await settle(() => h.launches.length === 2, "second launch");
    expect(h.prepares[1]).toMatchObject({ baseMs: 10_000, countdownMs: 0, runId: "run-1" });
    expect(h.launches[1]!.input.baseMs).toBe(10_000);
    expect(h.controller.currentRun()).toMatchObject({ completedRounds: 1, baseMs: 10_000 });
    h.launches[1]!.input.onEnd(
      makeResult({ durationMs: 10_000, clicks: 1, hits: [hit(300)], misses: 1 }),
      session("run-1"),
      "2026-12-16T00:00:10.000Z",
    );
    await settle(() => h.finishCount === 1, "finish");
    expect(h.results.rounds).toHaveLength(2);
    expect(h.results.lastRunSummary).toEqual({
      rounds: 2,
      hits: 2,
      clicks: 4,
      misses: 1,
      accuracy: 2 / 5,
      rtAvg: 200,
    });
    expect(h.cleanups).toHaveLength(1);
    expect(h.cleanups[0]!.needsRestore).toBe(false);
  });

  it("列表模式从已保存曲目开始逐轮切换，失败曲目跳过；全部失败结束并提示", async () => {
    const a = track("a".repeat(64), "A.wav");
    const b = track("b".repeat(64), "B.wav");
    const loaded: string[] = [];
    const h = setup({
      prefs: { musicRepeat: "list", musicId: `library:${b.id}`, musicName: b.displayName, rounds: 2 },
      tracks: [a, b],
      loadTrack: async (item) => { loaded.push(item.id); return item.id !== a.id; },
    });
    await h.controller.mount(h.canvas);
    expect(h.prepares[0]!.track).toEqual({ musicId: `library:${b.id}`, musicName: "B.wav" });
    expect(h.prepares[0]!.countdownMs).toBe(3000);
    expect(h.controller.currentRun()).toMatchObject({ trackIndex: 1, musicId: `library:${b.id}`, baseMs: 0 });
    h.launches[0]!.input.onEnd(makeResult(), session("run-1"), "2026-12-16T00:00:00.000Z");
    // 下一轮按 A→B 轮换；A 加载失败被跳过，回到 B。
    await settle(() => h.launches.length === 2, "second list launch");
    expect(h.prepares[1]).toMatchObject({
      track: { musicId: `library:${b.id}`, musicName: "B.wav" },
      baseMs: 0,
      countdownMs: 0,
    });
    expect(loaded).toEqual([b.id, a.id, b.id]);
    h.launches[1]!.input.onEnd(makeResult(), session("run-1"), "2026-12-16T00:00:10.000Z");
    await settle(() => h.finishCount === 1, "finish");
    expect(h.results.lastRunSummary ? h.results.lastRunSummary.rounds : 0).toBe(2);
    expect(h.results.rounds).toHaveLength(2);
  });

  it("列表起始无可用曲目时清理并返回列表空错误", async () => {
    const a = track("a".repeat(64), "A.wav");
    const h = setup({
      prefs: { musicRepeat: "list", musicId: `library:${a.id}`, musicName: a.displayName },
      tracks: [a],
      loadTrack: async () => false,
    });
    await h.controller.mount(h.canvas);
    expect(h.launches).toHaveLength(0);
    expect(h.startErrors).toEqual([{ kind: "list-empty", message: "本机音乐库为空或没有可用曲目，无法开始列表循环。" }]);
    expect(h.cleanups).toHaveLength(1);
    expect(h.cleanups[0]!.needsRestore).toBe(true);
    expect(h.controller.currentRun()).toBeNull();
  });

  it("准备失败走 prepare 错误回调并清理，不创建 launch", async () => {
    const h = setup({
      prepare: () => ({ ok: false, message: "当前背景音乐尚未加载完成，无法按曲目完整时长开始本局。" }),
    });
    await h.controller.mount(h.canvas);
    expect(h.launches).toHaveLength(0);
    expect(h.startErrors).toEqual([{ kind: "prepare", message: "当前背景音乐尚未加载完成，无法按曲目完整时长开始本局。" }]);
    expect(h.cleanups).toHaveLength(1);
    expect(h.controller.currentRun()).toBeNull();
  });

  it("异步启动挂起期间 dispose 后不启动/不通告完成；进行中状态正确", async () => {
    const gate = Promise.withResolvers<boolean>();
    const h = setup({
      prepare: (input) => ({
        ok: true,
        value: { session: session(input.runId, "center.lua"), musicGain: 0.5, musicMuted: false },
      }),
      launch: () => gate.promise,
    });
    const mounting = h.controller.mount(h.canvas);
    await settle(() => h.launches.length === 1, "pending launch");
    expect(h.controller.isTransitioning()).toBe(true);
    const captured = h.launches[0]!;
    expect(captured.isCurrent()).toBe(true);
    h.controller.dispose();
    expect(captured.isCurrent()).toBe(false);
    expect(h.controller.currentRun()).toBeNull();
    gate.resolve(true);
    await mounting;
    expect(h.finishCount).toBe(0);
    expect(h.cleanups).toHaveLength(1);
    expect(h.launches).toHaveLength(1);
  });

  it("列表读取挂起期间取消后不再准备或启动", async () => {
    const gate = Promise.withResolvers<MusicTrack[]>();
    const a = track("a".repeat(64), "A.wav");
    const h = setup({
      prefs: { musicRepeat: "list", musicId: `library:${a.id}`, musicName: a.displayName },
      listTracks: () => gate.promise,
    });
    const mounting = h.controller.mount(h.canvas);
    await Promise.resolve();
    h.controller.dispose();
    gate.resolve([a]);
    await mounting;
    expect(h.prepares).toHaveLength(0);
    expect(h.launches).toHaveLength(0);
    expect(h.cleanups).toHaveLength(1);
  });

  it("暂停重开调用异步 restart、去重重叠调用并保留同一 run；过期后不残留过渡态", async () => {
    const gate = Promise.withResolvers<void>();
    const h = setup({ prefs: { rounds: 2 }, restartActiveSession: () => gate.promise });
    await h.controller.mount(h.canvas);
    expect(h.controller.currentRun()?.runId).toBe("run-1");
    h.setPlaying(false);
    const first = h.controller.restartPaused();
    expect(h.presentRestartCount).toBe(1);
    expect(h.controller.isTransitioning()).toBe(true);
    expect(await h.controller.restartPaused()).toBe(false);
    gate.resolve();
    expect(await first).toBe(true);
    expect(h.controller.isTransitioning()).toBe(false);
    expect(h.controller.currentRun()?.runId).toBe("run-1");
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0]!.isCurrent()).toBe(true);
  });

  it("restartActiveSession 拒绝时清理过渡态并报告失败，不把异常留给调用方", async () => {
    const h = setup({
      prefs: { rounds: 2 },
      restartActiveSession: async () => { throw new Error("worker crash"); },
    });
    await h.controller.mount(h.canvas);
    h.setPlaying(false);
    expect(await h.controller.restartPaused()).toBe(false);
    expect(h.controller.isTransitioning()).toBe(false);
    expect(h.controller.currentRun()?.runId).toBe("run-1");
  });

  it("异步重开期间取消后不恢复过渡态，旧承诺完成也不影响新状态", async () => {
    const gate = Promise.withResolvers<void>();
    const h = setup({ prefs: { rounds: 2 }, restartActiveSession: () => gate.promise });
    await h.controller.mount(h.canvas);
    h.setPlaying(false);
    const restart = h.controller.restartPaused();
    expect(h.controller.isTransitioning()).toBe(true);
    h.controller.dispose();
    expect(h.controller.isTransitioning()).toBe(false);
    gate.resolve();
    expect(await restart).toBe(false);
    expect(h.controller.currentRun()).toBeNull();
    expect(h.controller.isTransitioning()).toBe(false);
  });

  it("recreateScript 用初始脚本名、同参数和种子重建；失败返回错误，过期释放迟到运行器", async () => {
    const initial = session("run-1", "center");
    initial.scriptParams = { leadMs: 120 };
    initial.seed = 7;
    let seen: SessionConfig | null = null;
    const fresh = fakeRunner();
    const outcome = await recreateScriptForRound({
      requestedScript: "center.lua",
      session: initial,
      startScript: async (config) => {
        seen = config;
        return { ok: true, runner: fresh };
      },
      isCurrent: () => true,
    });
    expect(seen).toMatchObject({ scriptId: "center.lua", seed: 7, scriptParams: { leadMs: 120 } });
    expect(outcome).toEqual({ runner: fresh });

    const failed = await recreateScriptForRound({
      requestedScript: "center.lua",
      session: initial,
      startScript: async () => ({ ok: false, message: "syntax error" }),
      isCurrent: () => true,
    });
    expect(failed).toEqual({ error: "syntax error" });

    const stale = fakeRunner();
    const expired = await recreateScriptForRound({
      requestedScript: "center.lua",
      session: initial,
      startScript: async () => ({ ok: true, runner: stale }),
      isCurrent: () => false,
    });
    expect(expired).toEqual({ error: "训练已取消，已忽略脚本重建" });
    expect(stale.disposedCount).toBe(1);
  });

  it("取消后迟到轮次保存由守卫拦下，不写入当前历史缓存", async () => {
    const gate = Promise.withResolvers<void>();
    const h = setup({ prefs: { rounds: 2 } });
    const add = h.store.add;
    h.store.add = async (round) => {
      await gate.promise;
      await add(round);
    };
    await h.controller.mount(h.canvas);
    h.launches[0]!.input.onEnd(makeResult({ clicks: 4 }), session("run-1"), "2026-12-16T00:00:00.000Z");
    await settle(() => h.launches.length === 2, "second launch");
    const lateRun = h.launches[1]!.input;
    h.controller.dispose();
    expect(lateRun.isCurrent()).toBe(false);
    gate.resolve();
    await settle(() => h.store.added.length === 1, "saved round");
    await drainMicrotasks();
    expect(h.results.rounds).toHaveLength(0);
    expect(h.store.added[0]!.clicks).toBe(4);
  });
});
