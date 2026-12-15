import { describe, expect, it, vi } from "vitest";
import { createConfigStore, type ConfigSnapshot, type ConfigSource } from "../../src/app/config";
import { defaultPreferences, defaultSettings, defaultTraining } from "../../src/store/migrations";
import type { RoundParams, Settings } from "../../src/model/types";
import { SettingsDraft } from "../../src/app/settings-draft";

function memorySource(initial?: Partial<ConfigSnapshot>) {
  let settings: Settings = structuredClone(initial?.settings ?? defaultSettings());
  let training: RoundParams = structuredClone(initial?.training ?? defaultTraining());
  let watcher: (() => void) | null = null;
  const saves: string[] = [];

  const src: ConfigSource = {
    load: async () => ({
      settings: structuredClone(settings),
      training: structuredClone(training),
    }),
    saveSettings: async (next) => {
      settings = structuredClone(next);
      saves.push("settings");
    },
    saveTraining: async (next) => {
      training = structuredClone(next);
      saves.push("training");
    },
    watch: (onChange) => {
      watcher = onChange;
      return () => {
        watcher = null;
      };
    },
  };

  return {
    src,
    saves,
    read: () => ({ settings, training }),
    external(next: Partial<ConfigSnapshot>) {
      if (next.settings) settings = structuredClone(next.settings);
      if (next.training) training = structuredClone(next.training);
      watcher?.();
    },
    get hasWatcher() {
      return watcher !== null;
    },
  };
}

describe("config store", () => {
  it("分区重置不影响原配置或其他分区，写入失败时保留上次配置", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const prefs = config.snapshot().settings.preferences!;
    await config.saveSection({ preferences: {...prefs, targetColor:"#001122", background:"#112233"} }, {radiusPx:32});
    const draft = new SettingsDraft(3, config.snapshot());
    draft.reset();
    expect(config.snapshot().training.radiusPx).toBe(32);
    const patch = draft.changes(config.snapshot());
    expect(patch.settings.preferences?.background).toBe("#112233");
    mem.src.saveTraining = async () => { throw new Error("full"); };
    expect(await config.saveSection(patch.settings, patch.training)).toMatchObject([{path:"$"}]);
    expect(mem.read().settings.preferences?.targetColor).toBe("#001122");
    expect(config.snapshot().training.radiusPx).toBe(32);
  });

  it("背景与音效分区只重置和保存各自负责的音频字段", async () => {
    const mem = memorySource({
      settings: { ...defaultSettings(), audio: { masterVolume: 0.7, hitVolume: 0.4, muted: true, hitMuted: true, musicMuted: true } },
    });
    const config = await createConfigStore(mem.src);
    const current = config.snapshot();
    const crossTab = { ...current, settings: { ...current.settings, audio: { ...current.settings.audio, hitVolume: 0.9 } } };

    const background = new SettingsDraft(2, current);
    background.reset();
    expect(background.settings.audio).toEqual({ masterVolume: 0.7, hitVolume: 0.4, muted: true, hitMuted: true, musicMuted: false });
    /* 保存背景只覆盖 musicMuted；另一标签页已改的命中音量不能被草稿旧值盖掉。 */
    expect(background.changes(crossTab).settings.audio).toEqual({ masterVolume: 0.7, hitVolume: 0.9, muted: true, hitMuted: true, musicMuted: false });

    const sfx = new SettingsDraft(5, current);
    sfx.reset();
    sfx.settings.audio.hitVolume = 0.1;
    expect(sfx.changes(crossTab).settings.audio).toEqual({ masterVolume: 0.8, hitVolume: 0.1, muted: false, hitMuted: false, musicMuted: true });
    sfx.reset();
    expect(sfx.settings.audio).toEqual({ ...defaultSettings().audio, musicMuted: true });
  });

  it("进行分区负责 playPolicy/playRounds/durationSec，数据分区保持第 7 区", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const draft = new SettingsDraft(6, config.snapshot());
    draft.preferences.playPolicy = "rounds";
    draft.preferences.playRounds = 5;
    draft.training.durationSec = 45;
    const patch = draft.changes(config.snapshot());
    expect(patch.settings.preferences).toMatchObject({ playPolicy: "rounds", playRounds: 5 });
    expect(patch.training).toMatchObject({ durationSec: 45, preset: "custom" });
    expect(patch.settings).not.toHaveProperty("logSampleHz");
    draft.reset();
    expect(draft.preferences.playPolicy).toBe("fixed");
    expect(draft.preferences.playRounds).toBe(3);
    expect(draft.training.durationSec).toBe(60);

    const snapshot = config.snapshot();
    const data = new SettingsDraft(7, {
      ...snapshot,
      settings: {
        ...snapshot.settings,
        preferences: { ...snapshot.settings.preferences!, playPolicy: "rounds", playRounds: 5, saveHistory: false },
      },
    });
    data.reset();
    expect(data.preferences.saveHistory).toBe(true);
    expect(data.preferences.playPolicy).toBe("rounds");
    expect(data.preferences.playRounds).toBe(5);
    expect(data.changes(snapshot).training).toEqual({});
  });

  it("数据分区负责 saveHistory 与 recordTraining，保存/重置不覆盖其他偏好", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    expect(config.snapshot().settings.preferences?.recordTraining).toBe(false);
    const draft = new SettingsDraft(7, config.snapshot());
    draft.preferences.recordTraining = true;
    draft.preferences.saveHistory = false;
    const patch = draft.changes(config.snapshot());
    expect(patch.settings.preferences).toMatchObject({ recordTraining: true, saveHistory: false });
    expect(await config.saveSection(patch.settings, patch.training)).toEqual([]);
    expect(mem.read().settings.preferences).toMatchObject({ recordTraining: true, saveHistory: false });

    const other = new SettingsDraft(6, config.snapshot());
    other.reset();
    expect(other.preferences.recordTraining).toBe(true);
    expect(other.changes(config.snapshot()).settings.preferences?.recordTraining).toBe(true);

    const reset = new SettingsDraft(7, config.snapshot());
    reset.reset();
    expect(reset.preferences.recordTraining).toBe(false);
    expect(reset.preferences.saveHistory).toBe(true);
    expect(reset.preferences.playPolicy).toBe("fixed");

    const old = { ...defaultPreferences() } as Record<string, unknown>;
    delete old.recordTraining;
    const fresh = memorySource();
    const otherConfig = await createConfigStore(fresh.src);
    const text = JSON.stringify({
      settings: { ...defaultSettings(), preferences: old },
      training: defaultTraining(),
    });
    expect(await otherConfig.importJson(text)).toEqual([]);
    expect(otherConfig.snapshot().settings.preferences?.recordTraining).toBe(false);

    const bad = JSON.stringify({
      settings: { ...defaultSettings(), preferences: { ...defaultPreferences(), recordTraining: "yes" } },
      training: defaultTraining(),
    });
    expect((await otherConfig.importJson(bad)).some((issue) => issue.path === "recordTraining")).toBe(true);
  });

  it("训练配置时长仍限制 10–300 秒，不随回合快照放宽", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    for (const bad of [1, 4, 9, 301, 900, 12.5]) {
      const issues = await config.updateTraining({ durationSec: bad });
      expect(issues.map((item) => item.path)).toContain("training.durationSec");
    }
    expect(mem.saves).toEqual([]);
    expect(config.snapshot().training.durationSec).toBe(60);
    expect(await config.updateTraining({ durationSec: 10 })).toEqual([]);
    expect(config.snapshot().training.durationSec).toBe(10);
    expect(await config.updateTraining({ durationSec: 300 })).toEqual([]);
    expect(config.snapshot().training.durationSec).toBe(300);
  });

  it("音乐模式缺少文件时不落库", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const result = await config.updateSettings({preferences:{...defaultSettings().preferences!,mode:"music"}});
    expect(result[0]?.path).toBe("musicId");
    expect(mem.saves).toEqual([]);
  });

  it("exposes the persisted snapshot as source of truth", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    expect(config.snapshot().settings.sensitivity).toBe(0.42);
    expect(config.snapshot().training.durationSec).toBe(60);
  });

  it("persists a settings patch and notifies subscribers", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const seen = vi.fn();
    config.subscribe(seen);

    const issues = await config.updateSettings({ sensitivity: 0.5 });

    expect(issues).toEqual([]);
    expect(config.snapshot().settings.sensitivity).toBe(0.5);
    expect(mem.read().settings.sensitivity).toBe(0.5);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("merges nested audio instead of replacing it", async () => {
    const mem = memorySource({
      settings: { ...defaultSettings(), audio: { masterVolume: 0.8, hitVolume: 0.5, muted: true, hitMuted: false, musicMuted: false } },
    });
    const config = await createConfigStore(mem.src);

    await config.updateSettings({ audio: { masterVolume: 0.3, hitVolume: 0.5, muted: true, hitMuted: false, musicMuted: false } });
    expect(config.snapshot().settings.audio).toEqual({ masterVolume: 0.3, hitVolume: 0.5, muted: true, hitMuted: false, musicMuted: false });
  });

  it("旧配置缺命中音量时补默认，显式非法值仍被拒绝", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const audio = { ...defaultSettings().audio } as Record<string, unknown>;
    delete audio.hitVolume;
    const old = JSON.stringify({ settings: { ...defaultSettings(), audio }, training: defaultTraining() });
    expect(await config.importJson(old)).toEqual([]);
    expect(mem.read().settings.audio.hitVolume).toBe(0.5);

    const bad = JSON.stringify({
      settings: { ...defaultSettings(), audio: { ...defaultSettings().audio, hitVolume: 1.5 } },
      training: defaultTraining(),
    });
    const issues = await config.importJson(bad);
    expect(issues.some((issue) => issue.path === "audio.hitVolume")).toBe(true);
  });

  it("生成策略分区保存/重置位置策略与参数，并校验旧配置补齐默认值", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const draft = new SettingsDraft(4, config.snapshot());
    expect(draft.preferences).toMatchObject({
      position: "uniform", positionRadiusPx: 120, positionThresholdPx: 200,
    });
    draft.preferences.position = "circle";
    draft.preferences.positionRadiusPx = 80;
    draft.preferences.positionThresholdPx = 45;
    const patch = draft.changes(config.snapshot());
    expect(patch.settings.preferences).toMatchObject({
      position: "circle", positionRadiusPx: 80, positionThresholdPx: 45,
    });
    expect(await config.saveSection(patch.settings, patch.training)).toEqual([]);
    expect(mem.read().settings.preferences).toMatchObject({
      position: "circle", positionRadiusPx: 80, positionThresholdPx: 45,
    });
    const reset = new SettingsDraft(4, config.snapshot());
    reset.reset();
    expect(reset.preferences).toMatchObject({
      position: "uniform", positionRadiusPx: 120, positionThresholdPx: 200,
    });
    expect(reset.changes(config.snapshot()).settings.preferences).toMatchObject({
      position: "uniform", positionRadiusPx: 120, positionThresholdPx: 200,
    });

    const old = { ...defaultPreferences() } as Record<string, unknown>;
    delete old.positionRadiusPx;
    delete old.positionThresholdPx;
    const fresh = memorySource();
    const other = await createConfigStore(fresh.src);
    const text = JSON.stringify({
      settings: { ...defaultSettings(), preferences: old },
      training: defaultTraining(),
    });
    expect(await other.importJson(text)).toEqual([]);
    expect(other.snapshot().settings.preferences).toMatchObject({
      position: "uniform", positionRadiusPx: 120, positionThresholdPx: 200,
    });
    const bad = JSON.stringify({
      settings: { ...defaultSettings(), preferences: { ...defaultPreferences(), positionThresholdPx: -1 } },
      training: defaultTraining(),
    });
    expect((await other.importJson(bad)).some((issue) => issue.path === "positionThresholdPx")).toBe(true);
  });

  it("生成位置参数区间/枚举校验，非法值不落库", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const base = config.snapshot().settings.preferences!;
    expect(await config.updateSettings({ preferences: {
      ...base, position: "circle", positionRadiusPx: 0, positionThresholdPx: 10000,
    } })).toEqual([]);
    expect(config.snapshot().settings.preferences).toMatchObject({
      position: "circle", positionRadiusPx: 0, positionThresholdPx: 10000,
    });
    for (const [over, path] of [
      [{ position: "bogus" }, "mode"],
      [{ positionRadiusPx: -1 }, "positionRadiusPx"],
      [{ positionRadiusPx: 10001 }, "positionRadiusPx"],
      [{ positionThresholdPx: 1.5 }, "positionThresholdPx"],
    ] as const) {
      const issues = await config.updateSettings({ preferences: { ...base, ...over } as typeof base });
      expect(issues.map((issue) => issue.path)).toContain(path);
    }
  });

  it("音效分区负责回声策略与短时增强参数，保存/重置不覆盖其他偏好", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const draft = new SettingsDraft(5, config.snapshot());
    expect(draft.preferences).toMatchObject({ echoStrategy: "slice", echoBoostDb: 6, echoBoostMs: 150 });
    draft.preferences.echoStrategy = "boost";
    draft.preferences.echoBoostDb = 9;
    draft.preferences.echoBoostMs = 220;
    const patch = draft.changes(config.snapshot());
    expect(patch.settings.preferences).toMatchObject({
      echoStrategy: "boost", echoBoostDb: 9, echoBoostMs: 220,
    });
    expect(await config.saveSection(patch.settings, patch.training)).toEqual([]);
    expect(mem.read().settings.preferences).toMatchObject({
      echoStrategy: "boost", echoBoostDb: 9, echoBoostMs: 220,
    });
    const reset = new SettingsDraft(5, config.snapshot());
    reset.reset();
    expect(reset.preferences).toMatchObject({ echoStrategy: "slice", echoBoostDb: 6, echoBoostMs: 150 });
    expect(reset.changes(config.snapshot()).settings.preferences).toMatchObject({
      echoStrategy: "slice", echoBoostDb: 6, echoBoostMs: 150,
    });

    const old = { ...defaultPreferences() } as Record<string, unknown>;
    delete old.echoStrategy;
    delete old.echoBoostDb;
    delete old.echoBoostMs;
    const fresh = memorySource();
    const other = await createConfigStore(fresh.src);
    const text = JSON.stringify({
      settings: { ...defaultSettings(), preferences: old },
      training: defaultTraining(),
    });
    expect(await other.importJson(text)).toEqual([]);
    expect(other.snapshot().settings.preferences).toMatchObject({
      echoStrategy: "slice", echoBoostDb: 6, echoBoostMs: 150,
    });
    for (const [over, path] of [
      [{ echoStrategy: "bogus" }, "echoStrategy"],
      [{ echoBoostDb: 13 }, "echoBoostDb"],
      [{ echoBoostMs: 49 }, "echoBoostMs"],
    ] as const) {
      const issues = await other.updateSettings({
        preferences: { ...other.snapshot().settings.preferences!, ...over } as typeof draft.preferences,
      });
      expect(issues.map((issue) => issue.path)).toContain(path);
    }
  });

  it("rejects invalid settings without writing or notifying", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const seen = vi.fn();
    config.subscribe(seen);

    const issues = await config.updateSettings({ dpi: 50 });

    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]?.path).toContain("dpi");
    expect(mem.saves).toEqual([]);
    expect(config.snapshot().settings.dpi).toBe(800);
    expect(seen).not.toHaveBeenCalled();
  });

  it("updates training within range and rejects out-of-range values", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);

    expect(await config.updateTraining({ radiusPx: 24, preset: "casual" })).toEqual([]);
    expect(config.snapshot().training.radiusPx).toBe(24);
    expect(await config.updateTraining({ radiusPx: 2 })).toEqual([]);
    expect(config.snapshot().training.radiusPx).toBe(2);
    expect((await config.updateTraining({ radiusPx: 1 })).length).toBeGreaterThan(0);
    expect(config.snapshot().training.radiusPx).toBe(2);

    const issues = await config.updateTraining({ areaW: 1.5 });
    expect(issues.length).toBeGreaterThan(0);
    expect(config.snapshot().training.areaW).toBe(0.6);
  });

  it("resets training to the documented defaults", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    await config.updateTraining({ durationSec: 120, radiusPx: 30 });

    await config.resetTraining();

    expect(config.snapshot().training).toEqual(defaultTraining());
    expect(mem.read().training).toEqual(defaultTraining());
  });

  it("exports and re-imports a full config file", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    await config.updateSettings({ sensitivity: 0.61 });
    await config.updateTraining({ durationSec: 120 });
    const text = config.exportJson();

    const fresh = memorySource();
    const other = await createConfigStore(fresh.src);
    const issues = await other.importJson(text);

    expect(issues).toEqual([]);
    expect(other.snapshot().settings.sensitivity).toBe(0.61);
    expect(other.snapshot().training.durationSec).toBe(120);
    expect(fresh.read().settings.sensitivity).toBe(0.61);
    expect(fresh.read().training.durationSec).toBe(120);
  });

  it("导入旧配置只补缺失的轨迹字段，非法值仍被拒绝", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const preferences = { ...defaultPreferences() } as Record<string, unknown>;
    delete preferences.trailMode;
    delete preferences.trailLengthPx;
    delete preferences.trailLengthMs;
    const text = JSON.stringify({
      settings: { ...defaultSettings(), preferences },
      training: defaultTraining(),
    });
    expect(await config.importJson(text)).toEqual([]);
    const saved = mem.read().settings.preferences!;
    expect(saved.trailMode).toBe("hit");
    expect(saved.trailLengthPx).toBe(300);
    expect(saved.trailLengthMs).toBe(150);

    const bad = {
      settings: { ...defaultSettings(), preferences: { ...defaultPreferences(), trailMode: "bogus" as never } },
      training: defaultTraining(),
    };
    const badIssues = await config.importJson(JSON.stringify(bad));
    expect(badIssues.some((issue) => issue.path === "trailMode")).toBe(true);

    /* 缺失项补默认，显式 null 必须拒绝；JSON 会丢掉 undefined 键。 */
    const mixed = {
      settings: {
        ...defaultSettings(),
        preferences: {
          ...defaultPreferences(),
          trailMode: undefined,
          trailLengthPx: null as unknown as number,
        },
      },
      training: defaultTraining(),
    };
    const mixedIssues = await config.importJson(JSON.stringify(mixed));
    expect(mixedIssues.some((issue) => issue.path === "trailLengthPx")).toBe(true);
    expect(mixedIssues.some((issue) => issue.path === "trailMode")).toBe(false);
  });

  it("rejects non-numeric areaW/areaH instead of persisting a string", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    for (const bad of [{ areaW: "0.5" }, { areaH: true }]) {
      const text = JSON.stringify({ settings: defaultSettings(), training: { ...defaultTraining(), ...bad } });
      const issues = await config.importJson(text);
      expect(issues.some((i) => i.path === "training.areaW" || i.path === "training.areaH")).toBe(true);
    }
    expect(mem.saves).toEqual([]);
    expect(config.snapshot().training).toEqual(defaultTraining());
  });

  it("rejects malformed or incomplete config files", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);

    expect((await config.importJson("{not json")).length).toBe(1);
    const missing = await config.importJson(JSON.stringify({ settings: defaultSettings() }));
    expect(missing.some((i) => i.path === "training")).toBe(true);
    expect(mem.saves).toEqual([]);
  });

  it("hot-reloads when the source reports an external change", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const seen = vi.fn();
    config.subscribe(seen);

    mem.external({ settings: { ...defaultSettings(), sensitivity: 0.9 } });
    await vi.waitFor(() => {
      expect(config.snapshot().settings.sensitivity).toBe(0.9);
    });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("stops listening after dispose", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    expect(mem.hasWatcher).toBe(true);
    config.dispose();
    expect(mem.hasWatcher).toBe(false);
  });
});

describe("resetTraining failure", () => {
  it("写盘失败时返回页面问题并保留内存快照", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    await config.updateTraining({ durationSec: 120 });
    mem.src.saveTraining = async () => { throw new Error("denied"); };
    const issues = await config.resetTraining();
    expect(issues[0]?.message).toContain("恢复默认参数失败");
    expect(config.snapshot().training.durationSec).toBe(120);
    expect(mem.read().training.durationSec).toBe(120);
  });
});
