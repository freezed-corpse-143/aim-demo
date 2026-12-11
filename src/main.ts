import type { Round, RoundParams, RoundStats, VNode } from "./model/types";
import { computeStats } from "./model/metrics";
import { createLocalStore, STORAGE_KEYS } from "./store/local";
import { createConfigStore, CONFIG_FILE_NAME, type ConfigStore } from "./app/config";
import { render } from "./ui/dom";
import { createRouter, type RouteId } from "./ui/router";
import { homeScreen } from "./ui/screens/home";
import { setupScreen, type SetupPreset } from "./ui/screens/setup";
import { playingScreen } from "./ui/screens/playing";
import { pausedScreen } from "./ui/screens/paused";
import { resultScreen } from "./ui/screens/result";
import { statsScreen } from "./ui/screens/stats";
import { settingsScreen } from "./ui/screens/settings";

const app = document.getElementById("app");
if (!app) throw new Error("#app missing");
const root: HTMLElement = app;

const store = createLocalStore(window.localStorage);
let config: ConfigStore;
let rounds: Round[] = [];

/** 训练会话尚未接入生成器与命中判定，先保留最小状态给 HUD/暂停使用。 */
const session = { hits: 0, clicks: 0, totalMs: 60_000 };

const two = (n: number): string => String(n).padStart(2, "0");

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${two(Math.floor(total / 60))}:${two(total % 60)}`;
}

const PRESET_LABEL: Record<string, string> = {
  casual: "休闲难度",
  standard: "标准难度",
  competitive: "竞技难度",
  custom: "自定义",
};

const PRESET_VALUES: Record<string, Partial<RoundParams>> = {
  casual: { radiusPx: 24, areaW: 0.7, areaH: 0.7, refreshDelayMs: 150, preset: "casual" },
  standard: { radiusPx: 16, areaW: 0.6, areaH: 0.6, refreshDelayMs: 0, preset: "standard" },
  competitive: { radiusPx: 10, areaW: 0.5, areaH: 0.5, refreshDelayMs: 0, preset: "competitive" },
};

const EMPTY_STATS: RoundStats = {
  hits: 0,
  clicks: 0,
  empty: 0,
  accuracy: 0,
  rtAvg: null,
  rtMin: null,
  rtMax: null,
  rtP90: null,
};

function view(route: RouteId): VNode {
  const { settings: s, training: t } = config.snapshot();
  const last = rounds[0] ?? null;
  const p = last?.params;

  switch (route) {
    case "home":
      return homeScreen({
        last: p
          ? {
              durationSec: p.durationSec,
              radiusPx: p.radiusPx,
              areaWPct: Math.round(p.areaW * 100),
              areaHPct: Math.round(p.areaH * 100),
              refreshDelayMs: p.refreshDelayMs,
            }
          : null,
        recent: rounds.slice(0, 3).map((r) => {
          const stats = computeStats(r);
          return { startedAtLabel: formatWhen(r.startedAt), accuracy: stats.accuracy, rtAvg: stats.rtAvg };
        }),
        storedRounds: rounds.length,
      });

    case "setup":
      return setupScreen({
        durationSec: t.durationSec,
        radiusPx: t.radiusPx,
        areaWPct: Math.round(t.areaW * 100),
        areaHPct: Math.round(t.areaH * 100),
        refreshDelayMs: t.refreshDelayMs,
        preset: t.preset as SetupPreset,
      });

    case "playing":
      return playingScreen({
        hits: session.hits,
        clicks: session.clicks,
        accuracy: session.clicks === 0 ? 0 : session.hits / session.clicks,
        timeLabel: formatClock(session.totalMs),
        countdown: 3,
      });

    case "paused":
      return pausedScreen({
        timeLabel: formatClock(session.totalMs),
        hits: session.hits,
        clicks: session.clicks,
      });

    case "result":
      return resultScreen({
        stats: last ? computeStats(last) : EMPTY_STATS,
        durationSec: p?.durationSec ?? t.durationSec,
        radiusPx: p?.radiusPx ?? t.radiusPx,
        presetLabel: PRESET_LABEL[p?.preset ?? t.preset] ?? "自定义",
        startedAtLabel: last ? formatWhen(last.startedAt) : "—",
      });

    case "stats":
      return statsScreen({
        range: "all",
        rounds: rounds.map((r, i) => {
          const stats = computeStats(r);
          const prev = rounds[i + 1];
          const deltaPct = prev ? (stats.accuracy - computeStats(prev).accuracy) * 100 : null;
          return {
            startedAtLabel: formatWhen(r.startedAt),
            durationSec: r.params.durationSec,
            radiusPx: r.params.radiusPx,
            hits: stats.hits,
            clicks: stats.clicks,
            accuracy: stats.accuracy,
            rtAvg: stats.rtAvg,
            deltaPct,
          };
        }),
        totalRounds: rounds.length,
        earliestLabel: rounds.length > 0 ? formatWhen(rounds[rounds.length - 1]!.startedAt) : undefined,
      });

    case "settings":
      return settingsScreen({
        sensitivity: s.sensitivity,
        dpi: s.dpi,
        invertY: s.invertY,
        calibration: s.calibration
          ? {
              pxPer360: s.calibration.pxPer360,
              cmPer360: s.calibration.cmPer360Estimate,
              spreadPct: s.calibration.quality.spreadPct,
            }
          : null,
        crosshairName: s.crosshairId,
        hitSoundPackName: s.hitSoundPackId,
        voicePackName: s.voicePackId,
        volume: s.audio.masterVolume,
        muted: s.audio.muted,
        storedRounds: rounds.length,
        appVersion: "0.0.1",
      });
  }
}

const router = createRouter({
  read: () => window.location.hash,
  write: (hash, replace) => {
    if (replace) window.history.replaceState(null, "", hash);
    else window.location.hash = hash;
  },
  listen: (cb) => {
    window.addEventListener("hashchange", cb);
    return () => window.removeEventListener("hashchange", cb);
  },
});

function paint(route: RouteId): void {
  root.replaceChildren(render(view(route)));
}

function applyAction(action: string): void {
  switch (action) {
    case "start":
    case "resume":
    case "restart":
    case "replay":
      session.hits = 0;
      session.clicks = 0;
      router.navigate("playing");
      return;
    case "setup":
      router.navigate("setup");
      return;
    case "quit":
      router.navigate("home");
      return;
    case "reset":
      void config.resetTraining();
      return;
    default:
      break;
  }
  if (action.startsWith("duration-")) {
    const durationSec = Number(action.slice("duration-".length));
    if (Number.isInteger(durationSec)) void config.updateTraining({ durationSec, preset: "custom" });
    return;
  }
  if (action.startsWith("preset-")) {
    const preset = PRESET_VALUES[action.slice("preset-".length)];
    if (preset) void config.updateTraining(preset);
  }
}

function applyControl(el: HTMLInputElement): void {
  const setting = el.dataset.setting;
  const training = el.dataset.training;
  if (!setting && !training) return;

  const audio = config.snapshot().settings.audio;
  if (setting === "invertY") {
    void config.updateSettings({ invertY: el.checked });
  } else if (setting === "muted") {
    void config.updateSettings({ audio: { ...audio, muted: el.checked } });
  } else if (setting === "volume") {
    void config.updateSettings({ audio: { ...audio, masterVolume: Number(el.value) } });
  } else if (setting === "dpi") {
    void config.updateSettings({ dpi: Math.round(Number(el.value)) });
  } else if (setting === "sensitivity") {
    void config.updateSettings({ sensitivity: Number(el.value) });
  } else if (training === "radiusPx") {
    void config.updateTraining({ radiusPx: Math.round(Number(el.value)) });
  } else if (training === "refreshDelayMs") {
    void config.updateTraining({ refreshDelayMs: Math.round(Number(el.value)) });
  } else if (training === "areaW") {
    void config.updateTraining({ areaW: Number(el.value) / 100 });
  } else if (training === "areaH") {
    void config.updateTraining({ areaH: Number(el.value) / 100 });
  }
}

async function boot(): Promise<void> {
  config = await createConfigStore({
    load: async () => ({
      settings: await store.settings.load(),
      training: await store.training.load(),
    }),
    saveSettings: (s) => store.settings.save(s),
    saveTraining: (t) => store.training.save(t),
    watch: (onChange) => {
      const handler = (event: StorageEvent): void => {
        if (event.key === STORAGE_KEYS.settings || event.key === STORAGE_KEYS.training) onChange();
      };
      window.addEventListener("storage", handler);
      return () => window.removeEventListener("storage", handler);
    },
  });

  rounds = await store.rounds.list();

  config.subscribe(() => paint(router.current()));
  router.subscribe(paint);

  root.addEventListener("click", (event) => {
    const el = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (el?.dataset.action) applyAction(el.dataset.action);
  });

  root.addEventListener("change", (event) => {
    const el = (event.target as HTMLElement | null)?.closest<HTMLInputElement>("[data-setting],[data-training]");
    if (el) applyControl(el);
  });

  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const current = router.current();
    if (current === "playing") router.navigate("paused");
    else if (current === "paused") router.navigate("playing");
  });

  const fileInput = document.getElementById("config-file") as HTMLInputElement | null;
  document.getElementById("config-export")?.addEventListener("click", () => {
    const blob = new Blob([config.exportJson()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = CONFIG_FILE_NAME;
    link.click();
    URL.revokeObjectURL(url);
  });
  document.getElementById("config-import")?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const issues = await config.importJson(await file.text());
    if (issues.length > 0) window.alert(issues.map((i) => `${i.path}: ${i.message}`).join("\n"));
    fileInput.value = "";
  });

  router.start();
}

void boot();
