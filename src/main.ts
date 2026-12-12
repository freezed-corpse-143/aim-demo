import type {
  AssetStore,
  BehaviorStats,
  Clock,
  HitSoundPack,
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
import { createAssetStore, createLogStore, openDb } from "./store/idb";
import { defaultCrosshair } from "./store/migrations";
import { createConfigStore, CONFIG_FILE_NAME, type ConfigStore } from "./app/config";
import { buildRound, spawnerFromParams } from "./app/round";
import { encodeRoundLog } from "./app/log";
import { createSession } from "./app/session";
import {
  CALIBRATION_SAMPLES,
  createCalibrationRun,
  type CalibrationRun,
} from "./app/calibration";
import { createCanvasRenderer } from "./render/canvas";
import { createPointerInput, type PointerInput } from "./game/input";
import { createAudioBus, type AudioBus } from "./audio/bus";
import { importHitSound, sha256Hex, SoundImportError } from "./audio/import";
import { render } from "./ui/dom";
import { createRouter, type RouteId } from "./ui/router";
import { homeScreen } from "./ui/screens/home";
import { setupScreen, type SetupPreset } from "./ui/screens/setup";
import { playingScreen } from "./ui/screens/playing";
import { pausedScreen } from "./ui/screens/paused";
import { resultScreen } from "./ui/screens/result";
import { statsScreen } from "./ui/screens/stats";
import { settingsScreen } from "./ui/screens/settings";
import { calibrationScreen } from "./ui/screens/calibration";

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
let calibrationInput: PointerInput | null = null;
let calibrationRun: CalibrationRun | null = null;
let calibrationMessage: string | null = null;
let assetStore: AssetStore | null = null;
let hitPacks: HitSoundPack[] = [];
let hitSoundMessage: string | null = null;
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
        hitSoundPackName:
          s.hitSoundPackId === "hs_click"
            ? "内置 · 合成 click"
            : (hitPacks.find((pack) => pack.id === s.hitSoundPackId)?.name ?? s.hitSoundPackId),
        hitSoundOptions: [
          { id: "hs_click", name: "内置 · 合成 click" },
          ...hitPacks.map((pack) => ({ id: pack.id, name: pack.name })),
        ],
        hitSoundId: s.hitSoundPackId,
        hitSoundMessage,
        voicePackName: s.voicePackId,
        volume: s.audio.masterVolume,
        muted: s.audio.muted,
        storedRounds: rounds.length,
        appVersion: "0.1.0",
      });

    case "calibration": {
      const run = calibrationRun;
      const result = run?.complete() ?? null;
      return calibrationScreen({
        capturing: run?.isCapturing() ?? false,
        samples: run?.samples().length ?? 0,
        target: CALIBRATION_SAMPLES,
        currentPx: run?.currentPx() ?? 0,
        result: result
          ? {
              pxPer360: result.pxPer360,
              cmPer360: result.cmPer360Estimate,
              spreadPct: result.quality.spreadPct,
            }
          : null,
        needsRetry: run?.needsRetry() ?? false,
        message: calibrationMessage,
        dpi: s.dpi,
      });
    }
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

function detachCalibration(): void {
  calibrationInput?.dispose();
  calibrationInput = null;
  if (document.pointerLockElement) document.exitPointerLock();
}

function updateCalibrationHud(): void {
  const run = calibrationRun;
  if (!run) return;
  setHud("cal-current", `本次位移 ${Math.round(run.currentPx())} px`);
  setHud("cal-samples", `已完成 ${run.samples().length} / ${CALIBRATION_SAMPLES}`);
  if (run.isCapturing()) setHud("cal-state", "捕捉中：水平划动约 360° 后按空格结束");
}

function mountCalibration(): void {
  const pad = root.querySelector<HTMLElement>("[data-hook='cal-pad']");
  if (!pad) return;
  if (!calibrationRun) {
    calibrationRun = createCalibrationRun({ dpiDeclared: config.snapshot().settings.dpi });
  }
  calibrationInput = createPointerInput(pad, {
    moveBy: () => {},
    rawMove: (dx) => {
      if (!calibrationRun?.isCapturing()) return;
      calibrationRun.addDelta(dx);
      updateCalibrationHud();
    },
    click: () => {},
    pause: () => {
      if (!calibrationRun?.isCapturing()) return;
      calibrationRun.endSwipe();
      calibrationMessage = "本次取消：指针锁定中断，请重试";
      paint("calibration");
    },
    lockFailed: () => {
      calibrationMessage = "指针锁定失败，请再次点击「开始本次」";
      updateCalibrationHud();
    },
  });
}

function startCalibrationSwipe(): void {
  const run = calibrationRun;
  if (!run || run.isCapturing() || run.samples().length >= CALIBRATION_SAMPLES) return;
  calibrationMessage = null;
  run.begin();
  updateCalibrationHud();
  calibrationInput?.lock();
}

function finishCalibrationSwipe(): void {
  const run = calibrationRun;
  if (!run?.isCapturing()) return;
  const px = run.endSwipe();
  calibrationMessage = px === null ? "本次位移太小，请重新划动约 360°" : null;
  paint("calibration");
}

function resetCalibration(): void {
  calibrationRun = createCalibrationRun({ dpiDeclared: config.snapshot().settings.dpi });
  calibrationMessage = null;
  paint("calibration");
}

async function saveCalibration(): Promise<void> {
  const result = calibrationRun?.complete() ?? null;
  if (!result) return;
  const issues = await config.updateSettings({ calibration: result });
  if (issues.length > 0) {
    calibrationMessage = `保存失败：${issues[0]!.path} ${issues[0]!.message}`;
    paint("calibration");
    return;
  }
  calibrationRun = null;
  calibrationMessage = null;
  router.navigate("settings");
}

async function loadHitSoundSample(packId: string): Promise<void> {
  const bus = audio;
  if (!bus) return;
  if (packId === "hs_click") {
    bus.setSample(null);
    return;
  }
  const pack = hitPacks.find((item) => item.id === packId);
  if (!pack || !assetStore) {
    bus.setSample(null);
    return;
  }
  try {
    const blob = await assetStore.get(pack.hit.assetId);
    if (!blob) {
      bus.setSample(null);
      return;
    }
    const buffer = await bus.decodeAudioData(await blob.arrayBuffer());
    bus.setSample(buffer, pack.hit.gainDb);
  } catch {
    // 解码失败时退回内置 click，不阻塞训练。
    bus.setSample(null);
  }
}

async function importHitSoundFile(file: File): Promise<void> {
  hitSoundMessage = null;
  const bus = audio;
  if (!bus || !assetStore) {
    hitSoundMessage = "音频或存储不可用，无法导入";
    paint(router.current());
    return;
  }
  try {
    const imported = await importHitSound(
      { name: file.name, size: file.size, arrayBuffer: () => file.arrayBuffer() },
      { digest: sha256Hex, decode: (bytes) => bus.decodeAudioData(bytes) },
    );
    if ((await assetStore.get(imported.asset.id)) === null) {
      await assetStore.put(
        imported.asset.id,
        new Blob([imported.bytes], { type: imported.asset.mime }),
      );
    }
    await store.hitSounds.put(imported.pack);
    hitPacks = await store.hitSounds.list();
    // decodeAudioData 返回 AudioBuffer；导入模块只依赖其结构子集。
    const sample = imported.decoded as unknown as AudioBuffer;
    bus.setSample(sample, imported.pack.hit.gainDb);
    hitSoundMessage = `已导入 ${file.name}（${imported.asset.durationMs} ms）`;
    await config.updateSettings({ hitSoundPackId: imported.pack.id });
    paint(router.current());
  } catch (error) {
    hitSoundMessage =
      error instanceof SoundImportError ? error.message : "导入失败：无法读取该文件";
    paint(router.current());
  }
}

function paint(route: RouteId): void {
  if (route === "playing" && lastPainted === "playing") return;
  lastPainted = route;
  detachView();
  detachCalibration();
  document.body.dataset.route = route;
  root.replaceChildren(render(view(route)));
  if (route === "playing") {
    mountSession();
  } else {
    if (route === "calibration") mountCalibration();
    if (route !== "paused") disposeSession();
  }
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
    case "calibrate":
      calibrationRun = null;
      calibrationMessage = null;
      router.navigate("calibration");
      return;
    case "cal-swipe":
      startCalibrationSwipe();
      return;
    case "cal-reset":
      resetCalibration();
      return;
    case "cal-save":
      void saveCalibration();
      return;
    case "cal-cancel":
      calibrationRun = null;
      calibrationMessage = null;
      router.navigate("settings");
      return;
    case "import-hit-sound":
      root.querySelector<HTMLInputElement>("[data-hook='hit-sound-file']")?.click();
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
  } else if (setting === "hitSoundPackId") {
    const packId = el.value;
    void config.updateSettings({ hitSoundPackId: packId });
    void loadHitSoundSample(packId);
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
  hitPacks = await store.hitSounds.list();

  try {
    const timeout = Promise.withResolvers<null>();
    setTimeout(() => timeout.resolve(null), 2000);
    const db = await Promise.race([openDb(), timeout.promise]);
    if (db) {
      logStore = createLogStore(db);
      assetStore = createAssetStore(db);
      void logStore.prune(50);
    }
  } catch {
    logStore = null;
    assetStore = null;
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
  void loadHitSoundSample(config.snapshot().settings.hitSoundPackId);

  config.subscribe(() => paint(router.current()));
  router.subscribe(paint);

  root.addEventListener("click", (event) => {
    const el = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
    if (el?.dataset.action) applyAction(el.dataset.action);
  });

  root.addEventListener("change", (event) => {
    const fileInputEl = (event.target as HTMLElement | null)?.closest<HTMLInputElement>(
      "[data-hook='hit-sound-file']",
    );
    if (fileInputEl?.files?.[0]) {
      const file = fileInputEl.files[0];
      fileInputEl.value = "";
      void importHitSoundFile(file);
      return;
    }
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
    if (event.key === " " && router.current() === "calibration" && calibrationRun?.isCapturing()) {
      event.preventDefault();
      finishCalibrationSwipe();
      return;
    }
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
