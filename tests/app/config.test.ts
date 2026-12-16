import { describe, expect, it, vi } from "vitest";
import { createConfigStore, type ConfigSnapshot, type ConfigSource } from "../../src/app/config";
import { formatConfigV2, parseConfigText, toConfigV2, validateConfigV2 } from "../../src/app/config-v2";
import { defaultPreferences, defaultSettings, defaultTraining, migrateSettings } from "../../src/store/migrations";
import type { ConfigV2, RoundParams, Settings } from "../../src/model/types";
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
    await config.saveSection({ preferences: { ...prefs, targetColor: "#001122", background: "#112233" } }, { radiusPx: 32 });
    const draft = new SettingsDraft(3, config.snapshot());
    draft.reset();
    expect(config.snapshot().training.radiusPx).toBe(32);
    const patch = draft.changes(config.snapshot());
    expect(patch.settings.preferences?.background).toBe("#101929");
    mem.src.saveSettings = async () => { throw new Error("full"); };
    expect(await config.saveSection(patch.settings, patch.training)).toMatchObject([{ path: "$" }]);
    expect(mem.read().settings.preferences?.targetColor).toBe("#001122");
    expect(config.snapshot().training.radiusPx).toBe(32);
  });

  it("共享草稿只提交真正改过的字段，不覆盖另一标签页的无关修改", async () => {
    const mem = memorySource({
      settings: { ...defaultSettings(), audio: { masterVolume: 0.7, hitVolume: 0.4, muted: true, hitMuted: true, musicMuted: true } },
    });
    const config = await createConfigStore(mem.src);
    const current = config.snapshot();
    const crossTab = { ...current, settings: { ...current.settings, audio: { ...current.settings.audio, hitVolume: 0.9 } } };
    const music = new SettingsDraft(4, current);
    music.preferences.musicVolume = 0.25;
    expect(music.changes(crossTab).settings.preferences).toEqual({ musicVolume: 0.25 });
    expect(Object.keys(music.changes(crossTab).settings)).toEqual(["preferences"]);

    const audio = new SettingsDraft(6, current);
    audio.settings.audio.masterVolume = 0.2;
    expect(audio.changes(crossTab).settings.audio).toEqual({ masterVolume: 0.2 });
    audio.reset();
    expect(audio.settings.audio).toEqual({ ...defaultSettings().audio, hitVolume: 0.4, musicMuted: true });
  });

  it("基础与训练脚本共享同一草稿，重置分区不覆盖其他偏好", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const draft = new SettingsDraft(0, config.snapshot());
    draft.preferences.durationMode = "track";
    draft.preferences.rounds = 4;
    draft.preferences.musicRepeat = "list";
    draft.preferences.musicId = "library:" + "a".repeat(64);
    draft.preferences.spawnScript = "circle.lua";
    draft.preferences.spawnParams = { radiusPx: 90 };
    draft.training.radiusPx = 25;
    draft.settings.audio.hitVolume = 0.7;
    const patch = draft.changes(config.snapshot());
    expect(patch.settings.preferences).toMatchObject({
      durationMode: "track", rounds: 4, musicRepeat: "list",
      musicId: "library:" + "a".repeat(64), spawnScript: "circle.lua", spawnParams: { radiusPx: 90 },
    });
    expect(patch.settings.audio).toEqual({ hitVolume: 0.7 });
    expect(patch.training).toMatchObject({ radiusPx: 25, preset: "custom" });
    expect(await config.saveSection(patch.settings, patch.training)).toEqual([]);
    expect(mem.read().settings.preferences).toMatchObject({ durationMode: "track", rounds: 4, spawnScript: "circle.lua" });

    const script = new SettingsDraft(2, config.snapshot());
    script.preferences.spawnScript = null;
    script.preferences.spawnParams = {};
    expect(script.changes(config.snapshot()).settings.preferences).toEqual({ spawnScript: null, spawnParams: {} });
    script.reset();
    expect(script.preferences.spawnScript).toBeNull();
    expect(script.preferences.spawnParams).toEqual({});

    const data = new SettingsDraft(7, config.snapshot());
    data.reset();
    expect(data.preferences.saveHistory).toBe(true);
    expect(data.preferences.recordTraining).toBe(false);
    expect(data.preferences.durationMode).toBe("track");
    expect(data.changes(config.snapshot()).training).toEqual({});
  });

  it("选择预设保留预设名，手动改半径/区域才回落 custom", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const chosen = new SettingsDraft(0, config.snapshot());
    chosen.training.preset = "casual";
    chosen.training.radiusPx = 24;
    chosen.training.areaW = 0.4;
    chosen.training.areaH = 0.4;
    const chosenPatch = chosen.changes(config.snapshot());
    expect(chosenPatch.training?.preset).toBe("casual");
    expect(chosenPatch.training?.radiusPx).toBe(24);

    const manual = new SettingsDraft(0, config.snapshot());
    manual.training.radiusPx = 25;
    expect(manual.changes(config.snapshot()).training).toMatchObject({ radiusPx: 25, preset: "custom" });
  });

  it("数据分区负责 saveHistory 与 recordTraining，旧配置导入仍保持非法值拒绝", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const draft = new SettingsDraft(7, config.snapshot());
    draft.preferences.recordTraining = true;
    draft.preferences.saveHistory = false;
    const patch = draft.changes(config.snapshot());
    expect(patch.settings.preferences).toEqual({ recordTraining: true, saveHistory: false });
    expect(await config.saveSection(patch.settings, patch.training)).toEqual([]);
    expect(mem.read().settings.preferences).toMatchObject({ recordTraining: true, saveHistory: false });

    const old = { ...defaultPreferences() } as Record<string, unknown>;
    delete old.recordTraining;
    const fresh = memorySource();
    const other = await createConfigStore(fresh.src);
    const text = JSON.stringify({ settings: { ...defaultSettings(), preferences: old }, training: defaultTraining() });
    expect(await other.importJson(text)).toEqual([]);
    expect(other.snapshot().settings.preferences?.recordTraining).toBe(false);

    const bad = JSON.stringify({
      settings: { ...defaultSettings(), preferences: { ...defaultPreferences(), recordTraining: "yes" } },
      training: defaultTraining(),
    });
    expect((await other.importJson(bad)).some((issue) => issue.path === "recordTraining")).toBe(true);
  });

  it("训练配置时长仍限制 10–300 秒，不随回合快照放宽", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    for (const bad of [1, 4, 9, 301, 900, 12.5]) {
      const issues = await config.updateTraining({ durationSec: bad });
      expect(issues.map((item) => item.path)).toContain("training.durationSec");
    }
    expect(mem.saves).toEqual([]);
    expect(await config.updateTraining({ durationSec: 10 })).toEqual([]);
    expect(await config.updateTraining({ durationSec: 300 })).toEqual([]);
  });

  it("音乐模式缺少文件时不落库", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const result = await config.updateSettings({ preferences: { ...defaultSettings().preferences!, mode: "music" } });
    expect(result[0]?.path).toBe("musicId");
    expect(mem.saves).toEqual([]);
  });

  it("exposes persisted snapshot and merges nested audio", async () => {
    const mem = memorySource({ settings: { ...defaultSettings(), audio: { masterVolume: 0.8, hitVolume: 0.5, muted: true, hitMuted: false, musicMuted: false } } });
    const config = await createConfigStore(mem.src);
    await config.updateSettings({ audio: { masterVolume: 0.3, hitVolume: 0.5, muted: true, hitMuted: false, musicMuted: false } });
    expect(config.snapshot().settings.audio.masterVolume).toBe(0.3);
    expect(config.snapshot().training.durationSec).toBe(60);
    const seen = vi.fn();
    config.subscribe(seen);
    expect(await config.updateSettings({ sensitivity: 0.5 })).toEqual([]);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("旧配置缺命中音量时补默认，显式非法值仍被拒绝", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const audio = { ...defaultSettings().audio } as Record<string, unknown>;
    delete audio.hitVolume;
    expect(await config.importJson(JSON.stringify({ settings: { ...defaultSettings(), audio }, training: defaultTraining() }))).toEqual([]);
    expect(mem.read().settings.audio.hitVolume).toBe(0.5);
    const bad = JSON.stringify({
      settings: { ...defaultSettings(), audio: { ...defaultSettings().audio, hitVolume: 1.5 } },
      training: defaultTraining(),
    });
    expect((await config.importJson(bad)).some((issue) => issue.path === "audio.hitVolume")).toBe(true);
  });

  it("音效与基础反馈分区各自重置字段，旧 echoStrategy 导入被移除", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    await config.saveSection({ preferences: { ...config.snapshot().settings.preferences!, recordTraining: true } }, {});
    const basic = new SettingsDraft(0, config.snapshot());
    basic.preferences.echoBoostDb = 9;
    basic.preferences.echoBoostMs = 220;
    basic.settings.audio.hitVolume = 0.2;
    const patch = basic.changes(config.snapshot());
    expect(patch.settings.preferences).toEqual({ echoBoostDb: 9, echoBoostMs: 220 });
    expect(patch.settings.audio).toEqual({ hitVolume: 0.2 });
    expect(await config.saveSection(patch.settings, patch.training)).toEqual([]);
    expect(mem.read().settings.preferences).toMatchObject({ echoBoostDb: 9, echoBoostMs: 220, recordTraining: true });
    basic.reset();
    expect(basic.preferences.echoBoostDb).toBe(6);
    expect(basic.preferences.echoBoostMs).toBe(150);
    expect(basic.preferences.recordTraining).toBe(true);

    const fresh = memorySource();
    const other = await createConfigStore(fresh.src);
    const old = { ...defaultPreferences(), echoStrategy: "boost", echoBoostDb: 9, echoBoostMs: 220 } as unknown as Record<string, unknown>;
    expect(await other.importJson(JSON.stringify({ settings: { ...defaultSettings(), preferences: old }, training: defaultTraining() }))).toEqual([]);
    const imported = other.snapshot().settings.preferences!;
    expect("echoStrategy" in imported).toBe(false);
    expect(imported).toMatchObject({ echoBoostDb: 9, echoBoostMs: 220 });
    expect(other.exportJson()).not.toContain("echoStrategy");
    const localOld = migrateSettings({
      ...defaultSettings(),
      preferences: { ...defaultPreferences(), echoStrategy: "slice", echoBoostDb: 9, echoBoostMs: 220 },
    });
    expect("echoStrategy" in localOld.preferences!).toBe(false);
  });

  it("rejects invalid settings without writing or notifying", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const seen = vi.fn();
    config.subscribe(seen);
    const issues = await config.updateSettings({ dpi: 50 });
    expect(issues.length).toBeGreaterThan(0);
    expect(mem.saves).toEqual([]);
    expect(seen).not.toHaveBeenCalled();
  });

  it("updates training within range and resets defaults", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    expect(await config.updateTraining({ radiusPx: 24, preset: "casual" })).toEqual([]);
    expect((await config.updateTraining({ radiusPx: 1 })).length).toBeGreaterThan(0);
    expect((await config.updateTraining({ areaW: 1.5 })).length).toBeGreaterThan(0);
    await config.updateTraining({ durationSec: 120, radiusPx: 30 });
    await config.resetTraining();
    expect(config.snapshot().training).toEqual(defaultTraining());
    expect(mem.read().training).toEqual(defaultTraining());
  });

  it("v2 导出再导入保留实际训练行为、脚本参数和自定义区段", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    await config.updateSettings({
      sensitivity: 0.61,
      preferences: {
        ...config.snapshot().settings.preferences!,
        mode: "interval", intervalMs: 700, aliveMode: "count", aliveLimit: 4, aliveMs: 1500,
        durationMode: "fixed", rounds: null, musicRepeat: "single",
        spawnScript: "circle.lua", spawnParams: { radiusPx: 90, region: { w: 0.5 } },
      },
    });
    await config.updateTraining({ durationSec: 120, radiusPx: 24, areaW: 0.5, areaH: 0.4, refreshDelayMs: 150, preset: "custom" });
    const cfg = config.exportConfigV2();
    expect(cfg.version).toBe(2);
    expect(cfg.training).toMatchObject({ durationSec: 120, rounds: null, areaW: 0.5, areaH: 0.4, refreshDelayMs: 150, preset: "custom" });
    expect(cfg.spawn).toMatchObject({ script: "circle.lua", params: { radiusPx: 90, region: { w: 0.5 } }, mode: "interval", intervalMs: 700, aliveMode: "count" });
    const text = config.exportJson();
    expect(parseConfigText(text).ok).toBe(true);

    const fresh = memorySource();
    const other = await createConfigStore(fresh.src);
    expect(await other.importJson(text)).toEqual([]);
    expect(other.snapshot().settings.sensitivity).toBe(0.61);
    expect(other.snapshot().training).toMatchObject({ durationSec: 120, radiusPx: 24, areaW: 0.5, areaH: 0.4, refreshDelayMs: 150, preset: "custom" });
    expect(other.snapshot().settings.preferences).toMatchObject({
      mode: "interval", intervalMs: 700, aliveMode: "count", aliveLimit: 4, aliveMs: 1500,
      durationMode: "fixed", rounds: null, spawnScript: "circle.lua", spawnParams: { radiusPx: 90, region: { w: 0.5 } },
    });
    expect(toConfigV2(other.snapshot().settings, other.snapshot().training)).toEqual(cfg);
  });

  it("v2 严格校验未知键/类型/范围/跨字段并返回字段路径", () => {
    const base = toConfigV2(defaultSettings(), defaultTraining());
    expect(validateConfigV2(base)).toHaveProperty("config");
    const clone = () => structuredClone(base) as unknown as Record<string, any>;
    const badUnknown = clone(); badUnknown.extra = 1;
    expect(validateConfigV2(badUnknown)).toMatchObject({ issues: [expect.objectContaining({ path: "extra" })] });
    const badTraining = clone(); badTraining.training.foo = 1;
    expect(validateConfigV2(badTraining)).toMatchObject({ issues: [expect.objectContaining({ path: "training.foo" })] });
    const badRounds = clone(); badRounds.training.rounds = 0;
    expect(validateConfigV2(badRounds)).toMatchObject({ issues: [expect.objectContaining({ path: "training.rounds" })] });
    const badType = clone(); badType.input.raw = "yes";
    expect(validateConfigV2(badType)).toMatchObject({ issues: [expect.objectContaining({ path: "input.raw" })] });
    const badTrack = clone(); badTrack.training.durationSec = "track";
    expect(validateConfigV2(badTrack)).toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path: "music.trackId" })]) });
    const badMusicMode = clone(); badMusicMode.spawn.mode = "music";
    expect(validateConfigV2(badMusicMode)).toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path: "music.trackId" })]) });
    const badScript = clone(); badScript.spawn.script = "../evil.lua";
    expect(validateConfigV2(badScript)).toMatchObject({ issues: [expect.objectContaining({ path: "spawn.script" })] });
    const badParams = clone(); badParams.spawn.params = { big: "x".repeat(20000) };
    expect(validateConfigV2(badParams)).toMatchObject({ issues: [expect.objectContaining({ path: "spawn.params" })] });
    expect(formatConfigV2(base)).toContain('"version": 2');
  });

  it("导入旧 v0 四策略与位置迁移保留用户值，不覆盖新默认", async () => {
    const fresh = memorySource();
    const config = await createConfigStore(fresh.src);
    const legacyPrefs = {
      ...defaultPreferences(),
      playPolicy: "rounds", playRounds: 5, position: "circle", positionRadiusPx: 88,
      musicId: `library:${"a".repeat(64)}`,
    } as unknown as Record<string, unknown>;
    delete (legacyPrefs as Record<string, unknown>).durationMode;
    delete legacyPrefs.rounds;
    delete legacyPrefs.musicRepeat;
    delete legacyPrefs.spawnScript;
    delete legacyPrefs.spawnParams;
    const legacy = {
      settings: { ...defaultSettings(), preferences: legacyPrefs },
      training: { ...defaultTraining(), durationSec: 30, areaW: 0.5 },
    };
    const parsed = parseConfigText(JSON.stringify(legacy));
    expect(parsed.ok).toBe(true);
    expect(parsed.legacy).toBe(true);
    expect(parsed.config?.training).toMatchObject({ durationSec: "track", rounds: 5 });
    expect(parsed.config?.spawn).toMatchObject({ script: "circle.lua", params: { radiusPx: 88 } });
    expect(parsed.snapshot?.settings.preferences).toMatchObject({ durationMode: "track", rounds: 5, musicRepeat: "single", spawnScript: "circle.lua" });
    expect("playPolicy" in (parsed.snapshot?.settings.preferences ?? {})).toBe(false);
    expect("position" in (parsed.snapshot?.settings.preferences ?? {})).toBe(false);
    expect(parsed.snapshot?.training).toMatchObject({ durationSec: 30, areaW: 0.5 });
    expect(await config.importJson(JSON.stringify(legacy))).toEqual([]);
    expect(config.snapshot().training).toMatchObject({ durationSec: 30, areaW: 0.5 });
    expect(config.snapshot().settings.preferences).toMatchObject({ durationMode: "track", rounds: 5, spawnScript: "circle.lua" });
  });

  it("导入旧配置只补缺失轨迹字段，非法值仍被拒绝", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const preferences = { ...defaultPreferences() } as Record<string, unknown>;
    delete preferences.trailMode;
    delete preferences.trailLengthPx;
    delete preferences.trailLengthMs;
    expect(await config.importJson(JSON.stringify({ settings: { ...defaultSettings(), preferences }, training: defaultTraining() }))).toEqual([]);
    expect(mem.read().settings.preferences).toMatchObject({ trailMode: "hit", trailLengthPx: 300, trailLengthMs: 150 });
    const bad = { settings: { ...defaultSettings(), preferences: { ...defaultPreferences(), trailMode: "bogus" } }, training: defaultTraining() };
    expect((await config.importJson(JSON.stringify(bad))).some((issue) => issue.path === "trailMode")).toBe(true);
    const mixed = { settings: { ...defaultSettings(), preferences: { ...defaultPreferences(), trailLengthPx: null } }, training: defaultTraining() };
    expect((await config.importJson(JSON.stringify(mixed))).some((issue) => issue.path === "trailLengthPx")).toBe(true);
  });

  it("rejects malformed or incomplete config files and preserves last valid settings", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    expect((await config.importJson("{not json")).length).toBe(1);
    const missing = await config.importJson(JSON.stringify({ settings: defaultSettings() }));
    expect(missing.some((i) => i.path === "training")).toBe(true);
    const badV2 = { ...toConfigV2(defaultSettings(), defaultTraining()), version: 2, extra: true } as unknown as ConfigV2;
    const issues = await config.importJson(JSON.stringify(badV2));
    expect(issues.some((i) => i.path === "extra")).toBe(true);
    expect(mem.saves).toEqual([]);
    expect(config.snapshot().settings.sensitivity).toBe(0.42);
  });

  it("hot-reloads external changes and stops after dispose", async () => {
    const mem = memorySource();
    const config = await createConfigStore(mem.src);
    const seen = vi.fn();
    config.subscribe(seen);
    mem.external({ settings: { ...defaultSettings(), sensitivity: 0.9 } });
    await vi.waitFor(() => expect(config.snapshot().settings.sensitivity).toBe(0.9));
    expect(seen).toHaveBeenCalledTimes(1);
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
