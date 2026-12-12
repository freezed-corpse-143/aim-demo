import type {
  BehaviorStats,
  Clock,
  LogStore,
  RenderFrame,
  RenderHud,
  Renderer,
  Round,
  RoundParams,
  RoundStats,
  SessionConfig,
  SessionController,
  SessionResult,
  VNode,
} from "./model/types";
import { computeStats } from "./model/metrics";
import { computeBehavior } from "./model/behavior";
import { mulberry32 } from "./model/prng";
import { createLocalStore, STORAGE_KEYS } from "./store/local";
import { createLogStore, openDb } from "./store/idb";
import { defaultCrosshair } from "./store/migrations";
import { createConfigStore, CONFIG_FILE_NAME, type ConfigStore } from "./app/config";
import { buildRound, spawnerFromParams } from "./app/round";
import { encodeRoundLog } from "./app/log";
import { createSession } from "./app/session";
import { createCanvasRenderer } from "./render/canvas";
import { createPointerInput, type PointerInput } from "./game/input";
import { createAudioBus, type AudioBus } from "./audio/bus";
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
let logStore: LogStore | null = null;

const rafClock: Clock = {
  now: () => performance.now(),
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
};

let activeSession: SessionController | null = null;
let activeConfig: SessionConfig | null = null;
let activeInput: PointerInput | null = null;
let activeRenderer: Renderer | null = null;
let audio: AudioBus | null = null;
let lastFrame: RenderFrame | null = null;
let lastBehavior: BehaviorStats | null = null;
let lastPainted: RouteId | null = null;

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

function formatPct(value: number): string {
  const n = value * 100;
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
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

function hudNow(): RenderHud {
  const snapshot = activeSession?.snapshot();
  if (snapshot) return snapshot.frame.hud;
  const training = config.snapshot().training;
  return {
    state: "idle",
    remainingMs: training.durationSec * 1000,
    countdown: 3,
    hits: 0,
    clicks: 0,
    accuracy: 0,
  };
}

function view(route: RouteId): VNode {
  const { settings: s, training: t } = config.snapshot();
  const last = rounds[0] ?? null;
  const p = last?.params;
  const hud = hudNow();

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
        hits: hud.hits,
        clicks: hud.clicks,
        accuracy: hud.accuracy,
        timeLabel: formatClock(hud.remainingMs),
        countdown: hud.countdown,
      });

    case "paused":
      return pausedScreen({
        timeLabel: formatClock(hud.remainingMs),
        hits: hud.hits,
        clicks: hud.clicks,
      });

    case "result":
      return resultScreen({
        stats: last ? computeStats(last) : EMPTY_STATS,
        durationSec: p?.durationSec ?? t.durationSec,
        radiusPx: p?.radiusPx ?? t.radiusPx,
        presetLabel: PRESET_LABEL[p?.preset ?? t.preset] ?? "自定义",
        startedAtLabel: last ? formatWhen(last.startedAt) : "—",
        behavior: lastBehavior,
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
        earliestLabel:
          rounds.length > 0 ? formatWhen(rounds[rounds.length - 1]!.startedAt) : undefined,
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
        appVersion: "0.1.0",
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

function setHud(key: string, text: string): void {
  const el = root.querySelector<HTMLElement>(`[data-hud="${key}"]`);
  if (el && el.textContent !== text) el.textContent = text;
}

function updateHud(hud: RenderHud): void {
  setHud("hits", `命中 ${hud.hits}`);
  setHud("clicks", `点击 ${hud.clicks}`);
  setHud("timer", formatClock(hud.remainingMs));
  setHud("accuracy", `准确率 ${formatPct(hud.accuracy)}`);
  setHud("countdown", hud.countdown == null ? "" : String(hud.countdown));
}

function detachView(): void {
  activeInput?.dispose();
  activeInput = null;
  if (document.pointerLockElement) document.exitPointerLock();
  activeRenderer?.dispose();
  activeRenderer = null;
}

function attachView(canvas: HTMLCanvasElement): void {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(320, Math.round(rect.width) || 1440);
  const h = Math.max(240, Math.round(rect.height) || 900);
  activeRenderer = createCanvasRenderer(canvas, {
    crosshair: defaultCrosshair(),
    background: "#111111",
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  });
  activeRenderer.resize(w, h);
  activeInput = createPointerInput(canvas, {
    moveBy: (dx, dy) => activeSession?.moveBy(dx, dy),
    click: () => {
      if (activeSession?.click()) audio?.playHit();
    },
    pause: () => pauseFromLock(),
    lockFailed: () => {
      const note = root.querySelector<HTMLElement>(".playfield__foot .note");
      if (note) note.textContent = "指针锁定失败：点击画面重试";
    },
  });
  if (lastFrame) activeRenderer.render(lastFrame);
}

function pauseFromLock(): void {
  if (router.current() !== "playing") return;
  activeSession?.pause();
  router.navigate("paused");
}

function disposeSession(): void {
  detachView();
  activeSession?.dispose();
  activeSession = null;
  activeConfig = null;
  lastFrame = null;
}

async function finishRound(result: SessionResult): Promise<void> {
  const session = activeConfig;
  if (!session) return;
  const { settings } = config.snapshot();
  const canvas = {
    w: session.canvas.w,
    h: session.canvas.h,
    dpr: window.devicePixelRatio || 1,
  };
  const built = buildRound({ result, session, settings, canvas });
  lastBehavior = built.log ? computeBehavior(built.log) : null;
  let round = built.round;
  if (built.issues.length === 0) {
    if (logStore && built.log) {
      try {
        await logStore.put(round.id, encodeRoundLog(built.log));
        await logStore.prune(50);
        round = { ...round, logId: round.id };
      } catch {
        // 私隐模式/配额失败时不落日志，Round 仍可保存。
        round = { ...round, logId: null };
      }
    }
    await store.rounds.add(round);
  }
  rounds = await store.rounds.list();
  disposeSession();
  router.navigate("result");
}

function mountSession(): void {
  const canvas = root.querySelector<HTMLCanvasElement>("canvas.play-canvas");
  if (!canvas) return;

  if (activeSession) {
    if (activeSession.snapshot().state === "paused") activeSession.resume();
    attachView(canvas);
    return;
  }

  const { settings, training } = config.snapshot();
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
  const rect = canvas.getBoundingClientRect();
  lastBehavior = null;
  const sessionConfig: SessionConfig = {
    durationMs: training.durationSec * 1000,
    countdownMs: 3000,
    canvas: {
      w: Math.max(320, Math.round(rect.width) || 1440),
      h: Math.max(240, Math.round(rect.height) || 900),
    },
    params: training,
    spawner: spawnerFromParams(training, seed),
    seed,
    logSampleHz: settings.logSampleHz,
  };

  activeConfig = sessionConfig;
  activeSession = createSession(
    {
      clock: rafClock,
      rng: mulberry32(seed),
      onFrame: (frame) => {
        lastFrame = frame;
        activeRenderer?.render(frame);
        updateHud(frame.hud);
      },
      inputHz: () => activeInput?.peakHz() ?? 0,
      flags: () => (document.hasFocus() ? 0 : 2) | (activeInput?.pressed ? 4 : 0),
    },
    sessionConfig,
  );
  activeSession.onEnd((result) => {
    void finishRound(result);
  });
  attachView(canvas);
  activeSession.start();
}

function paint(route: RouteId): void {
  if (route === "playing" && lastPainted === "playing") return;
  lastPainted = route;
  detachView();
  document.body.dataset.route = route;
  root.replaceChildren(render(view(route)));
  if (route === "playing") mountSession();
  else if (route !== "paused") disposeSession();
}

function applyAction(action: string): void {
  switch (action) {
    case "start":
    case "restart":
    case "replay":
      disposeSession();
      router.navigate("playing");
      return;
    case "resume":
      router.navigate("playing");
      return;
    case "setup":
      router.navigate("setup");
      return;
    case "quit":
      disposeSession();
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

  try {
    const timeout = Promise.withResolvers<null>();
    setTimeout(() => timeout.resolve(null), 2000);
    const db = await Promise.race([openDb(), timeout.promise]);
    if (db) {
      logStore = createLogStore(db);
      void logStore.prune(50);
    }
  } catch {
    logStore = null;
  }

  audio = createAudioBus({
    getVolume: () => config.snapshot().settings.audio.masterVolume,
    isMuted: () => config.snapshot().settings.audio.muted,
    polyphony: 8,
    retriggerMs: 30,
  });
  // 首次用户手势解锁音频；之后重复调用是幂等的。
  root.addEventListener("pointerdown", () => {
    void audio?.unlock();
  });

  config.subscribe(() => paint(router.current()));
  router.subscribe(paint);

  root.addEventListener("click", (event) => {
    const el = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (el?.dataset.action) applyAction(el.dataset.action);
  });

  root.addEventListener("change", (event) => {
    const el = (event.target as HTMLElement | null)?.closest<HTMLInputElement>(
      "[data-setting],[data-training]",
    );
    if (el) applyControl(el);
  });

  let blurTimer: number | null = null;
  window.addEventListener("blur", () => {
    if (router.current() !== "playing") return;
    blurTimer = window.setTimeout(() => {
      blurTimer = null;
      if (router.current() !== "playing") return;
      activeSession?.pause();
      router.navigate("paused");
    }, 3000);
  });
  window.addEventListener("focus", () => {
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const current = router.current();
    if (current === "playing") {
      activeSession?.pause();
      router.navigate("paused");
    } else if (current === "paused") {
      router.navigate("playing");
    }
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
