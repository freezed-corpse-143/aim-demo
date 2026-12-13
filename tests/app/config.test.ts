import { describe, expect, it, vi } from "vitest";
import { createConfigStore, type ConfigSnapshot, type ConfigSource } from "../../src/app/config";
import { defaultSettings, defaultTraining } from "../../src/store/migrations";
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
      settings: { ...defaultSettings(), audio: { masterVolume: 0.8, muted: true, hitMuted: false, musicMuted: false } },
    });
    const config = await createConfigStore(mem.src);

    await config.updateSettings({ audio: { masterVolume: 0.3, muted: true, hitMuted: false, musicMuted: false } });
    expect(config.snapshot().settings.audio).toEqual({ masterVolume: 0.3, muted: true, hitMuted: false, musicMuted: false });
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
