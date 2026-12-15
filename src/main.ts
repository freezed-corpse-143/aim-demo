import type {
  AssetStore,
  BehaviorStats,
  Clock,
  CrosshairPreset,
  HitSoundPack,
  LogEvent,
  LogStore,
  MusicLibrary,
  MusicTrack,
  PlayPolicy,
  Preferences,
  RenderFrame,
  Settings,
  StatsRange,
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
import { computeStats, summarize } from "./model/metrics";
import { validateCrosshair } from "./model/validate";
import { parseValorantPrimary } from "./model/valorant-code";
import { mulberry32 } from "./model/prng";
import { clearLocalData, createLocalStore, STORAGE_KEYS, type LocalStore } from "./store/local";
import { clearBinaryData, createAssetStore, createLogStore, openDb } from "./store/idb";
import { defaultCrosshair, defaultPreferences } from "./store/migrations";
import { SettingsDraft } from "./app/settings-draft";
import { autoLeadMs, averageReactionMs } from "./app/lead";
import { cacheableTrackId, canWriteBeatmap } from "./app/music-state";
import { TrainingMedia } from "./app/training-media";
import { MusicSelection } from "./app/music-selection";
import { TrainingMusic } from "./audio/music";
import { createMusicStore } from "./store/music-library";
import { parseMusicRef, toBeatMap } from "./model/music-library";
import { beatStats } from "./model/rhythm";
import { createConfigStore, CONFIG_FILE_NAME, type ConfigStore } from "./app/config";
import { importConfigFile } from "./app/config-file";
import { createLogger, errorText } from "./app/logger";
import { filterRounds } from "./app/history";
import { createSession } from "./app/session";
import { confirmQuit, createFlow, type FlowEvent, type ScreenPhase } from "./app/flow";
import { buildSessionSetup } from "./app/session-setup";
import { persistRound } from "./app/round-persist";
import {
  playlistRotation,
  playlistStartOrder,
  roundDurationMs,
  roundDurationSec,
  shouldContinue,
  startListIndex,
  totalRounds as playTotalRounds,
} from "./app/play-policy";
import {
  CALIBRATION_SAMPLES,
  createCalibrationRun,
  type CalibrationRun,
} from "./app/calibration";
import { createCanvasRenderer } from "./render/canvas";
import { crosshairPreviewStyle } from "./render/crosshair";
import { createPointerInput, type PointerInput } from "./game/input";
import { createAudioBus, type AudioBus } from "./audio/bus";
import {
  createRecordingController,
  formatRecordingDuration,
  formatRecordingSize,
} from "./audio/recording";
import { attachHitDiagnostics, echoHitGain, hitBoostFactor, hitVolumeGain } from "./audio/hit-gain";
import { importHitSound, importKillSequence, sha256Hex, SoundImportError } from "./audio/import";
import { h, render } from "./ui/dom";
import { createRouter, type RouteId } from "./ui/router";
import { homeScreen } from "./ui/screens/home";
import { setupScreen, type SetupPreset } from "./ui/screens/setup";
import { playingScreen } from "./ui/screens/playing";
import { pausedScreen } from "./ui/screens/paused";
import { resultScreen, type ResultRecording } from "./ui/screens/result";
import { statsScreen } from "./ui/screens/stats";
import { settingsScreen } from "./ui/screens/settings";
import { calibrationScreen } from "./ui/screens/calibration";

const app = document.getElementById("app");
if (!app) throw new Error("#app missing");
const root: HTMLElement = app;

let store: LocalStore;
let config: ConfigStore;
const log = createLogger();
let rounds: Round[] = [];
let logStore: LogStore | null = null;
let binaryDb: IDBDatabase | null = null;

const rafClock: Clock = {
  now: () => performance.now(),
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
};

interface PlayRun {
  policy: PlayPolicy;
  playRounds: number;
  totalRounds: number | null;
  completedRounds: number;
  baseMs: number;
  musicId: string;
  musicName: string;
  tracks: MusicTrack[];
  trackIndex: number;
  savedPrefs: Preferences;
  epoch: number;
  pendingPersists: Promise<void>[];
  listPrepared: boolean;
}
interface PreparedRound {
  session: SessionConfig;
  settings: Settings;
  prefs: Preferences;
  musicGain: number;
  musicMuted: boolean;
}
type RoundPrepare = { ok: true; value: PreparedRound } | { ok: false; message: string };

let playRun: PlayRun | null = null;
let playEpoch = 0;
let roundTransitioning = false;
let persistSequence = 0;
let activeSession: SessionController | null = null;
let activeConfig: SessionConfig | null = null;
let activeRoundStartedAt: string | null = null;
let roundPreparedAt = "";
let activeInput: PointerInput | null = null;
let activeRenderer: Renderer | null = null;
let audio: AudioBus | null = null;
let roundMusicVolume = 0;
let calibrationInput: PointerInput | null = null;
let calibrationRun: CalibrationRun | null = null;
let calibrationMessage: string | null = null;
let assetStore: AssetStore | null = null;
const builtinSounds = [
  { id: "hs_gaia", name: "内置 · 盖亚的复仇（1–5）" },
  { id: "hs_click", name: "内置 · 合成 click" },
];
let hitPacks: HitSoundPack[] = [];
let hitSoundMessage: string | null = null;
let crosshairPresets: CrosshairPreset[] = [];
let crosshairCode = "";
let crosshairPreview: CrosshairPreset | null = null;
let section = 0;
let draft: SettingsDraft;
let media = new TrainingMedia();
let pendingMedia = new TrainingMedia();
const music = new TrainingMusic();
const recording = createRecordingController();
const libraryStore = createMusicStore(window.fetch.bind(window));
const selection = new MusicSelection(libraryStore, async id => await assetStore?.get(id) ?? null,
  (file, signal, options) => music.load(file, signal, options));
selection.onProgress = fraction => {
  if (!musicLoading) return;
  settingsMessage = `正在分析音乐 ${Math.round(fraction * 100)}%…`;
  updateMusicView();
};
let library: MusicLibrary | undefined;
let libraryRequest: AbortController | undefined;
let libraryError = "";
let musicError = "";
let musicLoading = false;
let selectionLoadId = 0;
let confirmDelete = false;
let conflict = false;
let strategyDraft: SettingsDraft | undefined;
let beforeMusic: { musicId: string; musicName: string; dirty: boolean } | undefined;
let deferRestore = false;
let restoring: Promise<void> | null = null;
let busy = false;
let settingsMessage = "";
let setupMessage: string | null = null;
let lastResult: Round | null = null;
let previewBus: AudioBus | null = null;
let soundSamples: readonly { buffer: AudioBuffer; gainDb: number }[] = [];
let previewSamples: readonly { buffer: AudioBuffer; gainDb: number }[] = [];
let previewId = "";
let audioPackId = "hs_click";

/** 训练用本局音乐通道的实际增益做基准，跨标签改音乐也保持开局口径。 */
function trainingHitGain(): number {
  return hitVolumeGain(config.snapshot().settings.audio, music.channelGain);
}

/** 试听随草稿；仅当选曲实际就绪时用草稿音乐增益作基准，无歌仍可独立试听。 */
function previewHitGain(): number {
  const audio = draft.settings.audio;
  const p = draft.preferences;
  const ready = selection.id === p.musicId && music.durationMs > 0;
  const musicGain = ready && !audio.musicMuted ? audio.masterVolume * p.musicVolume : 0;
  return hitVolumeGain(audio, musicGain);
}

function personalLead(): number {
  function* reactionTimes(): Generator<number> {
    for (const round of rounds) {
      for (const hit of round.hits) yield hit.rt;
    }
  }
  // 自动值只取有效反应时间；长存活靶等异常样本剔除后钳制到可用区间。
  return autoLeadMs(averageReactionMs(reactionTimes()));
}

function beginSection(index: number) {
  if (beforeMusic || (section === 2 && draft?.dirty)) {
    closeLibrary();
    restoreSelection();
  }
  conflict = false;
  strategyDraft = undefined;
  section = index;
  draft = new SettingsDraft(section, config.snapshot());
  settingsMessage = "";
  crosshairCode = "";
  crosshairPreview = null;
  crosshairMessage = hitSoundMessage = settingsClearMessage = null;
  pendingMedia.dispose();
  pendingMedia = new TrainingMedia();
  previewBus?.dispose();
  previewBus = null;
  previewSamples = [];
  previewId = "";
}

function draftCrosshair() {
  return crosshairPreview ?? (draft.settings.crosshairId === defaultCrosshair().id ? defaultCrosshair() :
    crosshairPresets.find(p => p.id === draft.settings.crosshairId) ?? defaultCrosshair());
}
let crosshairMessage: string | null = null;
let lastFrame: RenderFrame | null = null;
let lastBehavior: BehaviorStats | null = null;
let lastHistoryNotice: string | null = null;
let lastPainted: RouteId | null = null;
let statsRange: StatsRange = "all";
let statsMessage: string | null = null;
let settingsClearMessage: string | null = null;
let rawInputDenied = false;
let pauseNotice: string | null = null;

function selectedCrosshair(): CrosshairPreset {
  return crosshairPresets.find(
    (preset) => preset.id === config.snapshot().settings.crosshairId && validateCrosshair(preset).length === 0,
  ) ?? defaultCrosshair();
}

function paintCrosshairPreview(): void {
  const canvas = root.querySelector<HTMLCanvasElement>("[data-hook='crosshair-preview'], [data-hook='training-preview']");
  if (!canvas) return;
  const p = draft.preferences;
  const preset = draftCrosshair();
  const scale = draft.settings.crosshairScale ?? 1;
  const style = crosshairPreviewStyle(preset);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const zoom = section === 1 ? Math.min(12, style.zoom * w / 200 / Math.max(1, scale)) : 1;
  if (!w || !h) return;
  const radiusPx = draft.training.radiusPx;
  setHud("diameter", `直径 ${radiusPx*2} px，圆内均可命中。`);
  setHud("crosshair-scale", `预览 ${Number(zoom.toFixed(2))}× · 训练尺寸 ${scale}×`);
  const renderer = createCanvasRenderer(canvas, {
    crosshair: { ...preset, scaleWithResolution: false },
    background: section === 1 ? style.background : p.background,
    previewZoom: zoom * scale,
    contrast: section === 2,
    image: section !== 1 && p.imageId ? pendingMedia.image ?? media.image : undefined,
    brightness: section === 1 ? undefined : p.brightness,
    targetColor: p.targetColor, hollow: p.hollow,
  });
  renderer.resize(w, h);
  renderer.render({
    canvas: { w, h }, crosshair: { x: section === 3 ? -500 : w/2, y: h/2 },
    targets: section === 1 ? [] : [{ id:"preview", specId:"preview", x:w*(section === 2 ? 0.73 : 0.5), y:h/2, radiusPx, bornAtMs:0, hits:0 }],
    impacts: [], nowMs: 0, hud: hudNow(),
  });
  renderer.dispose();
}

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

function audioNotice(): string {
  /* 设置页提示跟随草稿（未保存也能看到静音反馈），训练与其它页面读已保存设置。 */
  const settings = router.current() === "settings" ? draft.settings.audio : config.snapshot().settings.audio;
  if (settings.muted || settings.masterVolume === 0) return "音频已静音";
  if (settings.hitMuted || settings.hitVolume === 0) return "命中音已静音";
  if (audio?.state() === "unsupported") return "此浏览器不支持音频";
  return audio?.state() === "running" ? "" : "音频未解锁：点击页面启用声音";
}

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

function resultRecording(): ResultRecording | undefined {
  const current = recording.current();
  if (!current) return undefined;
  if (current.status === "ready") {
    return {
      status: "ready",
      fileName: current.fileName,
      sizeLabel: formatRecordingSize(current.size),
      durationLabel: formatRecordingDuration(current.durationMs),
      ...(current.notice ? { notice: current.notice } : {}),
    };
  }
  return { status: "unavailable", notice: current.notice };
}

function view(route: RouteId): VNode {
  const { settings: s, training: t } = config.snapshot();
  const last = route === "result" && lastResult ? lastResult : rounds[0] ?? null;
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
        message: setupMessage ?? undefined,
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
        audioNotice: audioNotice(),
      });

    case "paused":
      return pausedScreen({
        timeLabel: formatClock(hud.remainingMs),
        hits: hud.hits,
        clicks: hud.clicks,
        notice: pauseNotice,
      });

    case "result": {
      const offsets = last?.hits.flatMap(hit => hit.beatOffsetMs ?? []) ?? [];
      const beats = last ? beatStats(last) : null;
      return resultScreen({
        beatOffsetMs: offsets.length ? Math.round(offsets.reduce((a,b) => a + b, 0) / offsets.length) : undefined,
        beat: beats ?? undefined,
        stats: last ? computeStats(last) : EMPTY_STATS,
        durationSec: p?.durationSec ?? t.durationSec,
        radiusPx: p?.radiusPx ?? t.radiusPx,
        presetLabel: PRESET_LABEL[p?.preset ?? t.preset] ?? "自定义",
        startedAtLabel: last ? formatWhen(last.startedAt) : "—",
        behavior: lastBehavior,
        historyNotice: lastHistoryNotice ?? undefined,
        recording: resultRecording(),
        ...(last ? { hits: last.hits.map(hit => ({ x: hit.x, y: hit.y })), area: last.canvas } : {}),
      });
    }

    case "stats": {
      const visible = filterRounds(rounds, statsRange);
      return statsScreen({
        range: statsRange,
        summary: summarize(visible),
        clearMessage: statsMessage,
        rounds: visible.map((r, i) => {
          const stats = computeStats(r);
          const beat = beatStats(r);
          const prev = visible[i + 1];
          const previousAccuracy = prev ? computeStats(prev).accuracy : null;
          const deltaPct = stats.accuracy !== null && previousAccuracy !== null
            ? (stats.accuracy - previousAccuracy) * 100 : null;
          return {
            startedAtLabel: formatWhen(r.startedAt),
            durationSec: r.params.durationSec,
            radiusPx: r.params.radiusPx,
            hits: stats.hits,
            clicks: stats.clicks,
            accuracy: stats.accuracy,
            rtAvg: stats.rtAvg,
            beatRatio: beat?.ratio ?? null,
            beatTrack: r.rhythm?.displayName ?? null,
            deltaPct,
          };
        }),
        totalRounds: rounds.length,
        earliestLabel:
          visible.length > 0 ? formatWhen(visible[visible.length - 1]!.startedAt) : undefined,
      });
    }

    case "settings":
      return settingsScreen({
        section, settings: draft.settings, training: draft.training, preferences: draft.preferences,
        crosshair: draftCrosshair(), crosshairCode,
        crosshairOptions: [defaultCrosshair(), ...crosshairPresets.filter(p => validateCrosshair(p).length === 0)],
        hitSoundOptions: [...builtinSounds, ...hitPacks],
        audioNotice: audioNotice(), storedRounds: rounds.length, leadMs: personalLead(),
        historyKb: section === 7 ? Math.ceil(new Blob([JSON.stringify(rounds)]).size / 1024) : 0,
        beats: music.beatsMs, busy, conflict,
        music: beforeMusic ? {
          library, currentId: config.snapshot().settings.preferences?.musicId ?? "",
          currentName: config.snapshot().settings.preferences?.musicName ?? "",
          loading: musicLoading, error: libraryError || musicError,
          playing: music.listening, durationMs: music.durationMs, waveform: music.waveform,
          migrating: parseMusicRef(draft.preferences.musicId)?.source === "indexeddb",
          confirming: confirmDelete, ready: selection.id === draft.preferences.musicId && music.durationMs > 0,
          bpm: music.analysis.bpm, cached: music.cachedBeatmap,
        } : undefined,
        peaks: section === 4 ? music.preview(draft.preferences.leadMs || personalLead(), draft.preferences.beatStep) : [],
        message: settingsClearMessage || settingsMessage || hitSoundMessage || crosshairMessage ||
          ((section === 2 || section === 4) && musicError) || "",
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
  const settings = config.snapshot().settings;
  const pref = settings.preferences ?? defaultPreferences();
  const crosshair = structuredClone(selectedCrosshair());
  if (crosshair.id === "ch_standard_cyan") {
    crosshair.error.movement = { enabled: true, multiplierPxPerPx: 0.008 };
    crosshair.error.firing = { enabled: true, multiplierPxPerPx: 1 };
  }
  activeRenderer = createCanvasRenderer(canvas, {
    crosshair,
    background: pref.background, image: media.image, brightness: pref.brightness,
    targetColor: pref.targetColor, hollow: pref.hollow, marker: pref.marker,
    previewZoom: settings.crosshairScale ?? 1, contrast: true,
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    motionFx: {
      schemaVersion: 1,
      id: "motion_default",
      trail: {
        enabled: pref.trail, mode: pref.trailMode, lengthPx: pref.trailLengthPx,
        lengthMs: pref.trailLengthMs, widthFromPx: 2, widthToPx: 0.5,
        opacityFrom: 0.5, opacityTo: 0, blend: "normal", spline: "linear",
      },
      lag: { enabled: false, follow: 1 },
      kick: { enabled: false, pxPerHit: 0, decayMs: 0, axis: "up" },
    },
  });
  activeRenderer.resize(w, h);
  activeInput = createPointerInput(canvas, {
    moveBy: (dx, dy) => {
      const gain = settings.sensitivity / 0.42;
      activeSession?.moveBy(dx * gain, dy * gain * (settings.invertY ? -1 : 1));
    },
    preferRaw: pref.rawInput && !rawInputDenied && settings.calibration?.method !== "manual",
    click: () => {
      activeSession?.click();
    },
    pause: () => pauseSession(),
    lockFailed: () => {
      const note = root.querySelector<HTMLElement>(".playfield__foot .note");
      if (note) note.textContent = "指针锁定失败：点击画面重试";
      // 训练中双失败直接进入暂停；pauseSession 幂等，重复回调不会叠加文案。
      if (flow.phase() === "training") {
        pauseNotice = "指针锁定失败：点击继续后点击画面重试";
        pauseSession();
      }
    },
    lockOk: () => {
      const note = root.querySelector<HTMLElement>(".playfield__foot .note");
      if (note?.textContent === "指针锁定失败：点击画面重试") note.textContent = "";
    },
    rawUnavailable: () => {
      if (router.current() !== "playing") return;
      rawInputDenied = true;
      calibrationRun = null;
      calibrationMessage = "原始指针输入不可用：普通锁定成功，请重新校准后开始训练";
      router.navigate("calibration");
    },
  });
  if (lastFrame) activeRenderer.render(lastFrame);
}

const flow = createFlow();

/** 阶段是唯一事实；地址栏只是它的输出。 */
const SCREEN_OF: Record<ScreenPhase, RouteId> = {
  idle: "home",
  training: "playing",
  paused: "paused",
  result: "result",
};

const PHASE_OF: Partial<Record<RouteId, ScreenPhase>> = {
  home: "idle",
  playing: "training",
  paused: "paused",
  result: "result",
};

/** 推进阶段并跟随地址栏；被拒绝说明调用点错了，记账而不是静默吞掉。 */
function step(event: FlowEvent): void {
  if (!flow.send(event)) {
    log.warn("flow.event_rejected", { event, phase: flow.phase() });
    return;
  }
  router.navigate(SCREEN_OF[flow.phase()]);
}

function pauseSession(): void {
  if (roundTransitioning) return;
  if (!flow.send("pause")) return;
  activeSession?.pause();
  recording.pause();
  router.navigate(SCREEN_OF[flow.phase()]);
}

function resumeSession(): void {
  if (roundTransitioning) return;
  if (!flow.send("resume")) return;
  pauseNotice = null;
  recording.resume();
  router.navigate(SCREEN_OF[flow.phase()]);
}

function savedPreferences(): Preferences {
  return config.snapshot().settings.preferences ?? defaultPreferences();
}

function createPlayRun(): PlayRun {
  const prefs = savedPreferences();
  const policy = prefs.playPolicy ?? "fixed";
  const playRounds = prefs.playRounds ?? 3;
  return {
    policy,
    playRounds,
    totalRounds: playTotalRounds(policy, playRounds),
    completedRounds: 0,
    baseMs: 0,
    musicId: prefs.musicId,
    musicName: prefs.musicName,
    tracks: [],
    trackIndex: -1,
    savedPrefs: { ...prefs },
    epoch: playEpoch,
    pendingPersists: [],
    listPrepared: false,
  };
}

function prepareRound(
  canvas: HTMLCanvasElement,
  track: { musicId: string; musicName: string },
  policy: PlayPolicy,
  baseMs: number,
  countdownMs: number,
): RoundPrepare {
  const { settings, training } = config.snapshot();
  const prefs = settings.preferences ?? defaultPreferences();
  const loaded = selection.id === track.musicId && music.durationMs > 0;
  let durationMs: number;
  let roundTraining: RoundParams;
  if (policy === "fixed") {
    durationMs = training.durationSec * 1000;
    roundTraining = training;
  } else {
    if (!loaded) {
      return { ok: false, message: "当前背景音乐尚未加载完成，无法按曲目完整时长开始本局。" };
    }
    durationMs = roundDurationMs(policy, training.durationSec * 1000, music.durationMs);
    if (!(durationMs > 0)) {
      return { ok: false, message: "当前背景音乐没有有效时长，无法按曲目完整时长开始本局。" };
    }
    roundTraining = { ...training, durationSec: roundDurationSec(durationMs) };
  }
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
  const rect = canvas.getBoundingClientRect();
  const beats = prefs.mode === "music" && loaded
    ? music.timelineWindow(baseMs, durationMs)
    : [];
  const setup = buildSessionSetup({
    training: roundTraining,
    preferences: prefs,
    seed,
    canvas: {
      w: Math.max(320, Math.round(rect.width) || 1440),
      h: Math.max(240, Math.round(rect.height) || 900),
    },
    logSampleHz: settings.logSampleHz,
    beats,
    personalLeadMs: personalLead(),
    countdownMs,
    musicId: track.musicId,
    musicName: track.musicName,
    durationMs: policy === "fixed" ? undefined : durationMs,
  });
  if (!setup.ok) return setup;
  return {
    ok: true,
    value: {
      session: setup.config,
      settings,
      prefs,
      musicGain: prefs.musicVolume * settings.audio.masterVolume,
      musicMuted: settings.audio.muted || settings.audio.musicMuted,
    },
  };
}

function launchRound(
  canvas: HTMLCanvasElement,
  prepared: PreparedRound,
  run: PlayRun,
  baseMs: number,
  reuseView: boolean,
): void {
  const previous = activeSession;
  activeSession = null;
  previous?.dispose();
  roundMusicVolume = prepared.musicGain;
  music.setVolume(prepared.musicMuted ? 0 : roundMusicVolume);
  activeConfig = prepared.session;
  activeRoundStartedAt = null;
  roundPreparedAt = new Date().toISOString();
  let ended = false;
  const session = createSession(
    {
      clock: rafClock,
      rng: mulberry32(prepared.session.seed),
      onHitAudio: (index) => {
        const channelGain = music.channelGain;
        const { settings: current } = config.snapshot();
        const prefs = current.preferences ?? defaultPreferences();
        let meta: NonNullable<LogEvent["meta"]>;
        if (channelGain > 0) {
          if (prefs.echoStrategy === "boost") {
            const boostFactor = hitBoostFactor(current.audio, prefs.echoBoostDb);
            meta = boostFactor > 1
              ? music.playHitBoost({ boostDb: prefs.echoBoostDb, boostFactor, durationMs: prefs.echoBoostMs })
              : { audio: "silent", gain: 0, reason: "gain" };
          } else {
            meta = music.playHitEcho(echoHitGain(current.audio, channelGain));
          }
        } else {
          const played = audio?.playHit(index);
          if (!played) {
            meta = { audio: "silent", gain: 0, reason: "unavailable" };
          } else {
            if (played.audio === "pack") played.packId = audioPackId;
            meta = played;
          }
        }
        return attachHitDiagnostics(meta, current.audio, prefs.musicVolume, channelGain, music.contextDiagnostics);
      },
      onFrame: (frame) => {
        if (ended) return;
        const firstPlayingFrame = frame.hud.state === "playing" && activeRoundStartedAt === null;
        if (firstPlayingFrame) {
          activeRoundStartedAt = new Date().toISOString();
        }
        lastFrame = frame;
        music.sync(baseMs + frame.nowMs, frame.hud.state === "playing");
        if (firstPlayingFrame && run.savedPrefs.recordTraining) {
          recording.start({
            enabled: true,
            canvas,
            audio: music.channelGain > 0 ? music : audio,
          });
        }
        activeRenderer?.render(frame);
        updateHud(frame.hud);
      },
      inputHz: () => activeInput?.peakHz() ?? 0,
      flags: () => (document.hasFocus() ? 0 : 2) | (activeInput?.pressed ? 4 : 0),
    },
    prepared.session,
  );
  activeSession = session;
  session.onEnd((result) => {
    if (ended) return;
    ended = true;
    const startedAt = activeRoundStartedAt ?? roundPreparedAt;
    void handleRoundEnd(result, prepared.session, run, baseMs, startedAt);
  });
  if (!reuseView || !activeInput || !activeRenderer) attachView(canvas);
  session.start();
}

function persistCompletedRound(
  result: SessionResult,
  session: SessionConfig,
  startedAt: string,
): Promise<void> {
  const { settings } = config.snapshot();
  const seq = ++persistSequence;
  return (async () => {
    let persisted;
    try {
      persisted = await persistRound({
        result,
        session,
        settings,
        canvas: {
          w: session.canvas.w,
          h: session.canvas.h,
          dpr: window.devicePixelRatio || 1,
        },
        startedAt,
        logs: logStore,
        rounds: store.rounds,
        log,
      });
    } catch (error) {
      log.error("round.persist_failed", { error: errorText(error) });
      if (seq >= persistSequence) {
        lastHistoryNotice = "本局成绩未能写入历史：本地存储不可用，请检查存储空间与权限。";
      }
      return;
    }
    try {
      rounds = await store.rounds.list();
    } catch (error) {
      log.warn("round.refresh_failed", { error: errorText(error) });
    }
    if (seq >= persistSequence) {
      lastBehavior = persisted.behavior;
      lastResult = persisted.round;
      lastHistoryNotice = persisted.outcome === "write-failed"
        ? "本局成绩未能写入历史：本地存储不可用，请检查存储空间与权限。"
        : null;
    }
  })();
}

function disposeSession(): void {
  const run = playRun;
  const restorePrefs = config.snapshot().settings.preferences ?? run?.savedPrefs ?? defaultPreferences();
  const needsRestore = run?.policy === "endless-list" || deferRestore;
  music.sync(0, false);
  audio?.stop();
  detachView();
  activeSession?.dispose();
  activeSession = null;
  activeConfig = null;
  roundMusicVolume = 0;
  lastFrame = null;
  pauseNotice = null;
  activeRoundStartedAt = null;
  roundTransitioning = false;
  recording.discardActive();
  playEpoch++;
  playRun = null;
  deferRestore = false;
  if (needsRestore) restoreSelection(restorePrefs);
}

async function finalizePlayRun(run: PlayRun, notice?: string): Promise<void> {
  if (playRun !== run || run.epoch !== playEpoch) return;
  roundTransitioning = true;
  await Promise.all(run.pendingPersists.map(task => task.catch(() => {})));
  if (playRun !== run || run.epoch !== playEpoch) return;
  await recording.stop();
  if (playRun !== run || run.epoch !== playEpoch) return;
  if (notice !== undefined) lastHistoryNotice = notice;
  const needsAwaitRestore = run.policy === "endless-list" || deferRestore;
  disposeSession();
  roundTransitioning = true;
  const epochAfterDispose = playEpoch;
  if (needsAwaitRestore) await restoring?.catch(() => {});
  if (playEpoch !== epochAfterDispose) return;
  if (!flow.send("finish")) flow.sync("result");
  router.navigate(SCREEN_OF[flow.phase()]);
}

async function ensureTrackLoaded(track: MusicTrack): Promise<boolean> {
  const ref = `library:${track.id}`;
  if (selection.id === ref && music.durationMs > 0) return true;
  try {
    await selection.choose(track);
    return selection.id === ref && music.durationMs > 0;
  } catch (error) {
    log.warn("play.track_load_failed", { trackId: track.id, error: errorText(error) });
    return false;
  }
}

async function prepareInitialListRun(
  run: PlayRun,
  canvas: HTMLCanvasElement,
): Promise<"ok" | "failed" | "stale"> {
  let tracks: MusicTrack[];
  try {
    const result = await libraryStore.list(new AbortController().signal);
    tracks = result.tracks;
  } catch (error) {
    log.warn("play.library_list_failed", { error: errorText(error) });
    return playRun === run && run.epoch === playEpoch ? "failed" : "stale";
  }
  if (playRun !== run || run.epoch !== playEpoch) return "stale";
  if (!tracks.length) return "failed";
  run.tracks = tracks;
  run.listPrepared = true;
  const startIndex = startListIndex(tracks, run.musicId);
  for (const idx of playlistStartOrder(startIndex, tracks.length)) {
    if (playRun !== run || run.epoch !== playEpoch) return "stale";
    const track = tracks[idx]!;
    if (!(await ensureTrackLoaded(track))) continue;
    if (playRun !== run || run.epoch !== playEpoch) return "stale";
    const prepared = prepareRound(canvas, { musicId: `library:${track.id}`, musicName: track.displayName }, run.policy, 0, 3000);
    if (!prepared.ok) {
      log.warn("play.list_track_unusable", { trackId: track.id, message: prepared.message });
      continue;
    }
    run.trackIndex = idx;
    run.musicId = `library:${track.id}`;
    run.musicName = track.displayName;
    run.baseMs = 0;
    launchRound(canvas, prepared.value, run, 0, false);
    return "ok";
  }
  return "failed";
}

async function prepareListRotation(
  run: PlayRun,
  canvas: HTMLCanvasElement,
): Promise<{ prepared: PreparedRound } | null> {
  if (!run.tracks.length) return null;
  for (const idx of playlistRotation(run.trackIndex, run.tracks.length)) {
    if (playRun !== run || run.epoch !== playEpoch) return null;
    const track = run.tracks[idx]!;
    if (!(await ensureTrackLoaded(track))) continue;
    if (playRun !== run || run.epoch !== playEpoch) return null;
    const prepared = prepareRound(canvas, { musicId: `library:${track.id}`, musicName: track.displayName }, run.policy, 0, 0);
    if (!prepared.ok) {
      log.warn("play.list_track_unusable", { trackId: track.id, message: prepared.message });
      continue;
    }
    run.trackIndex = idx;
    run.musicId = `library:${track.id}`;
    run.musicName = track.displayName;
    run.baseMs = 0;
    return { prepared: prepared.value };
  }
  return null;
}

async function handleRoundEnd(
  result: SessionResult,
  sessionConfig: SessionConfig,
  run: PlayRun,
  baseMs: number,
  startedAt: string,
): Promise<void> {
  if (playRun !== run || run.epoch !== playEpoch) return;
  roundTransitioning = true;
  const completed = run.completedRounds + 1;
  run.completedRounds = completed;
  const save = persistCompletedRound(result, sessionConfig, startedAt);
  run.pendingPersists.push(save);
  void save.catch(error => log.warn("round.persist_unhandled", { error: errorText(error) }));
  if (!shouldContinue(run.policy, completed, run.playRounds)) {
    await finalizePlayRun(run);
    return;
  }
  const canvas = root.querySelector<HTMLCanvasElement>("canvas.play-canvas");
  if (!canvas) {
    await finalizePlayRun(run, "训练画布不可用，连续训练已结束。");
    return;
  }
  if (run.policy === "endless-list") {
    const next = await prepareListRotation(run, canvas);
    if (playRun !== run || run.epoch !== playEpoch) return;
    if (!next) {
      await finalizePlayRun(run, "本机曲库中没有可用的下一首曲目，连续训练已结束。");
      return;
    }
    launchRound(canvas, next.prepared, run, 0, true);
    roundTransitioning = false;
    return;
  }
  const nextBaseMs = baseMs + result.durationMs;
  const prepared = prepareRound(
    canvas,
    { musicId: run.musicId, musicName: run.musicName },
    run.policy,
    nextBaseMs,
    0,
  );
  if (!prepared.ok) {
    await finalizePlayRun(run, prepared.message);
    return;
  }
  run.baseMs = nextBaseMs;
  launchRound(canvas, prepared.value, run, nextBaseMs, true);
  roundTransitioning = false;
}

async function mountSession(): Promise<void> {
  const canvas = root.querySelector<HTMLCanvasElement>("canvas.play-canvas");
  if (!canvas) return;

  if (activeSession) {
    if (activeSession.snapshot().state === "paused") {
      activeSession.resume();
      recording.resume();
    }
    attachView(canvas);
    return;
  }

  if (!playRun) {
    playRun = createPlayRun();
    lastBehavior = null;
    lastHistoryNotice = null;
  }
  const run = playRun;
  const pendingRestore = restoring;
  if (pendingRestore) {
    const epochAtWait = playEpoch;
    await pendingRestore.catch(() => {});
    if (playRun !== run || run.epoch !== playEpoch || playEpoch !== epochAtWait
        || router.current() !== "playing" || !canvas.isConnected) return;
  }
  const countdownMs = run.completedRounds === 0 ? 3000 : 0;

  if (run.policy === "endless-list" && !run.listPrepared) {
    roundTransitioning = true;
    const result = await prepareInitialListRun(run, canvas);
    if (result === "ok") {
      roundTransitioning = false;
      return;
    }
    if (result === "stale") {
      roundTransitioning = false;
      return;
    }
    if (result === "failed") {
      if (playRun !== run) return;
      disposeSession();
      router.navigate("settings");
      beginSection(6);
      settingsMessage = "本机音乐库为空或没有可用曲目，无法开始无尽曲目列表。";
      paint("settings");
    }
    return;
  }

  const prepared = prepareRound(
    canvas,
    { musicId: run.musicId, musicName: run.musicName },
    run.policy,
    run.baseMs,
    countdownMs,
  );
  if (!prepared.ok) {
    if (playRun === run) {
      playRun = null;
      playEpoch++;
    }
    router.navigate("settings");
    beginSection(2);
    settingsMessage = prepared.message;
    paint("settings");
    return;
  }
  launchRound(canvas, prepared.value, run, run.baseMs, false);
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
  const calibration = rawInputDenied ? { ...result, method: "manual" as const } : result;
  const issues = await config.updateSettings({ calibration });
  if (issues.length > 0) {
    log.warn("calibration.save_failed", { issues: issues.map((issue) => issue.path) });
    calibrationMessage = `保存失败：${issues[0]!.path} ${issues[0]!.message}`;
    paint("calibration");
    return;
  }
  calibrationRun = null;
  calibrationMessage = null;
  router.navigate("settings");
}

function drawSample(index = 0) {
  const canvas = root.querySelector<HTMLCanvasElement>("[data-hook=sample-wave]");
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const samples = draft.settings.hitSoundPackId === previewId ? previewSamples :
    draft.settings.hitSoundPackId === config.snapshot().settings.hitSoundPackId ? soundSamples : [];
  const sample = samples.length ? samples[index % samples.length] : undefined;
  // 色值/字体都由 canvas 的 CSS 决定；每次绘制只读一次，不进循环、不写主题色常量。
  const style = getComputedStyle(canvas);
  const accent = style.getPropertyValue("--mint").trim();
  const dim = style.getPropertyValue("--pref-wave-dim").trim();
  canvas.width = 600;
  canvas.height = 120;
  if (!sample) {
    ctx.fillStyle = style.color;
    ctx.font = `${style.fontSize} ${style.fontFamily}`;
    ctx.textAlign = "center";
    ctx.fillText("点击下方编号试听", 300, 70);
    return;
  }
  const data = sample.buffer.getChannelData(0);
  for (let bar = 0; bar < 100; bar++) {
    let peak = 0;
    for (let i = Math.floor(bar * data.length / 100); i < (bar+1)*data.length/100; i++)
      peak = Math.max(peak,Math.abs(data[i]));
    ctx.fillStyle = bar < 25 ? accent : dim;
    const h = Math.max(2, peak * 116);
    ctx.fillRect(bar*6,60-h/2,3,h);
  }
}

async function loadHitSoundSample(packId: string, bus = audio): Promise<void> {
  if (!bus) return;
  if (packId === "hs_click") {
    if (bus === audio) {
      soundSamples = [];
      audioPackId = "hs_click";
    } else previewSamples = [];
    bus.setSamples(null);
    return;
  }
  const pack = hitPacks.find((item) => item.id === packId);
  try {
    const samples = await Promise.all(packId === "hs_gaia"
      ? [1, 2, 3, 4, 5].map(async (index) => {
          const response = await fetch(`/audio/gaia/${index}.wav`);
          if (!response.ok) throw new Error("盖亚音效缺失");
          return { buffer: await bus.decodeAudioData(await response.arrayBuffer()), gainDb: -1 };
        })
      : loadImportedSamples());
    function loadImportedSamples() {
      const assets = assetStore;
      if (!pack || !assets) throw new Error("素材缺失");
      if (pack.sequence && pack.sequence.length !== 5) throw new Error("五段素材数量错误");
      return (pack.sequence ?? [pack.hit]).map(async (part) => {
        const blob = await assets.get(part.assetId);
        if (!blob) throw new Error("素材缺失");
        return { buffer: await bus!.decodeAudioData(await blob.arrayBuffer()), gainDb: part.gainDb };
      });
    }
    if (bus === previewBus && draft.settings.hitSoundPackId === packId) {
      previewSamples = samples;
      previewId = packId;
    } else if (bus === audio && config.snapshot().settings.hitSoundPackId === packId) {
      soundSamples = samples;
      audioPackId = packId;
    } else return;
    bus.setSamples(samples);
    drawSample();
  } catch (error) {
    if (bus !== previewBus && config.snapshot().settings.hitSoundPackId !== packId) return;
    log.warn("hitsound.load_failed", { packId, error: errorText(error) });
    if (bus === audio) audioPackId = "hs_click";
    bus.setSamples(null);
    hitSoundMessage = "音效素材缺失或无法解码，已使用合成 click";
    if (router.current() === "settings") paint("settings");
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
    draft.settings.hitSoundPackId = imported.pack.id;
    draft.dirty = true;
    hitSoundMessage = `已导入 ${file.name}，保存设置后用于训练`;
    paint(router.current());
  } catch (error) {
    log.error("hitsound.import_failed", { file: file.name, error: errorText(error) });
    hitSoundMessage =
      error instanceof SoundImportError ? error.message : "导入失败：无法读取该文件";
    paint(router.current());
  }
}

async function importKillSequenceFiles(files: File[]): Promise<void> {
  const bus = audio;
  if (!bus || !assetStore) {
    hitSoundMessage = "音频或存储不可用，无法导入";
    paint("settings");
    return;
  }
  try {
    const { pack, imports } = await importKillSequence(files, {
      digest: sha256Hex,
      decode: (bytes) => bus.decodeAudioData(bytes),
    });
    for (const imported of imports) {
      if ((await assetStore.get(imported.asset.id)) === null) {
        await assetStore.put(imported.asset.id, new Blob([imported.bytes], { type: imported.asset.mime }));
      }
    }
    await store.hitSounds.put(pack);
    hitPacks = await store.hitSounds.list();
    if (!hitPacks.some((saved) => saved.id === pack.id && saved.sequence?.length === 5)) {
      throw new Error("音效包未能保存");
    }
    draft.settings.hitSoundPackId = pack.id;
    draft.dirty = true;
    hitSoundMessage = "已导入 Kill 1–5，保存设置后用于训练";
  } catch (error) {
    log.error("hitsound.import_sequence_failed", {
      files: files.map((item) => item.name),
      error: errorText(error),
    });
    hitSoundMessage = error instanceof Error ? `导入失败：${error.message}` : "导入失败";
  }
  paint("settings");
}

function paint(route: RouteId): void {
  if (route === "playing" && lastPainted === "playing") return;
  if (route === "settings" && lastPainted !== route) beginSection(section);
  if (route !== "settings" && lastPainted === "settings") beginSection(section);
  if (route !== "result") recording.clearResult();
  if (route === "paused") {
    music.sync(0, false);
    recording.pause();
  }
  const phase = PHASE_OF[route];
  if (phase) flow.sync(phase);
  // 离开会话屏（如暂停后「调整参数」）会销毁会话，阶段必须回到 idle，否则残留 paused 会拒绝下一次启动。
  else if (flow.phase() === "training" || flow.phase() === "paused") flow.sync("idle");
  lastPainted = route;
  // 路由直接切到暂停（如地址栏/外部 hash）时丢弃尚未完成的连续过渡，避免过渡标记永久阻塞暂停。
  if (route === "paused" && roundTransitioning) disposeSession();
  // 暂停前留住上一帧的 canvas 节点：detachView 只解绑渲染上下文，不改位图；
  // 下面把它挂回暂停屏，作为无交互的冻结图（不复制位图、不保留输入）。
  const frozenCanvas = route === "paused"
    ? root.querySelector<HTMLCanvasElement>("canvas.play-canvas")
    : null;
  detachView();
  detachCalibration();
  document.body.dataset.route = route;
  root.replaceChildren(render(view(route)));
  if (frozenCanvas) root.querySelector(".screen--paused")?.prepend(frozenCanvas);
  if (route === "playing") {
    void mountSession();
  } else {
    if (route === "calibration") mountCalibration();
    if (route === "settings") {
      paintCrosshairPreview();
      if (section === 5) drawSample();
      if (confirmDelete) root.querySelector<HTMLButtonElement>("[data-action=music-dismiss]")?.focus();
    }
    if (route !== "paused") disposeSession();
  }
}

async function clearHistory(): Promise<void> {
  if (!window.confirm("确定清空全部历史记录？此操作不可撤销。")) return;
  const logs = logStore;
  if (!logs) {
    statsMessage = "清空失败：行为日志存储不可用，历史尚未删除";
    paint("stats");
    return;
  }
  try {
    await store.rounds.clear();
    rounds = await store.rounds.list();
    lastResult = null;
    if (rounds.length > 0) {
      statsMessage = "清空失败：历史记录仍在，请检查浏览器存储权限";
    } else {
      try {
        await logs.prune(0);
        statsMessage = null;
      } catch {
        statsMessage = "成绩已清空，但行为日志未能清理";
      }
    }
  } catch (error) {
    log.error("history.clear_failed", { error: errorText(error) });
    statsMessage = "清空失败：浏览器存储不可用";
  }
  paint("stats");
}

async function clearAllData(): Promise<void> {
  if (!window.confirm("确定清空此浏览器的训练记录、设置与导入素材？不会删除本机音乐库。此操作不可撤销。")) return;
  try {
    if (!binaryDb) throw new Error("IndexedDB 不可用");
    await clearBinaryData(binaryDb);
    clearLocalData(window.localStorage);
    window.location.reload();
  } catch (error) {
    log.error("data.clear_failed", { error: errorText(error) });
    settingsClearMessage = "清空失败：存储不可用，部分数据可能未删除";
    paint("settings");
  }
}

function previewValorantCrosshair(): void {
  const input = root.querySelector<HTMLTextAreaElement>("[data-hook='crosshair-code']");
  crosshairCode = input?.value ?? "";
  draft.dirty = true;
  settingsMessage = "";
  crosshairPreview = null;
  crosshairMessage = "";
  if (crosshairCode.trim()) {
    try {
      const preset = parseValorantPrimary(crosshairCode, defaultCrosshair());
      if (![preset.inner, preset.outer, preset.dot].some((part) => part.visible && part.opacity > 0)) {
        throw new Error("这段代码没有可见的线条或中心点");
      }
      crosshairPreview = preset;
      crosshairMessage = "预览已生成，点击「保存设置」应用";
    } catch (error) {
      crosshairMessage = error instanceof Error ? error.message : "准星代码无效";
    }
  }
  const preset = draftCrosshair();
  const color = root.querySelector<HTMLInputElement>("[data-field=color]");
  if (color) color.value = preset.color;
  const slider = root.querySelector<HTMLInputElement>("[data-field=outline]");
  if (slider) {
    slider.value = String(preset.outline.enabled ? preset.outline.thicknessPx : 0);
    const output = slider.parentElement?.querySelector("output");
    if (output) output.textContent = `${slider.value} px`;
  }
  for (const group of ["inner", "outer"] as const) {
    const line = preset[group];
    const visible = root.querySelector<HTMLInputElement>(`[data-field="${group}.visible"]`);
    if (visible) visible.checked = line.visible;
    for (const field of ["lengthPx", "thicknessPx", "offsetPx", "opacity"] as const) {
      const control = root.querySelector<HTMLInputElement>(`[data-field="${group}.${field}"]`);
      if (!control) continue;
      control.value = String(line[field]);
      control.disabled = !line.visible;
    }
  }
  const save = root.querySelector<HTMLButtonElement>("[data-action='save-section']");
  if (save) save.disabled = !!crosshairCode.trim() && !crosshairPreview;
  setHud("settings", "仅保存当前分区，保存后立即生效。");
  setHud("crosshair", crosshairMessage);
  paintCrosshairPreview();
}

async function settingsTask(work: () => Promise<void>, message: string) {
  if (busy) return;
  busy = true;
  settingsMessage = message;
  paint("settings");
  try {
    await work();
  } catch (error) {
    log.error("settings.task_failed", { error: errorText(error) });
    settingsMessage = error instanceof Error ? error.message : "操作失败";
  } finally {
    busy = false;
    if (router.current() === "settings") paint("settings");
  }
}

async function saveSection() {
  const current = config.snapshot();
  const previous = current.settings.preferences ?? defaultPreferences();
  const { settings, training } = draft.changes(current);
  const p = settings.preferences;
  if (section === 1 && crosshairCode.trim() && !crosshairPreview) throw new Error("请先修正准星代码");
  if (section === 1 && crosshairPreview) {
    const preset = crosshairPreview;
    if (![preset.inner, preset.outer, preset.dot].some(part => part.visible && part.opacity > 0))
      throw new Error("请至少保留一组可见的十字线或中心点");
    const invalid = validateCrosshair(preset);
    if (invalid.length) throw new Error(invalid[0].message);
    await store.crosshairs.put(preset);
    crosshairPresets = await store.crosshairs.list();
    if (!crosshairPresets.some(item => JSON.stringify(item) === JSON.stringify(preset))) throw new Error("准星存储不可用");
    settings.crosshairId = preset.id;
  }
  if (section === 2 && p?.mode === "music" && !p.musicId)
    throw new Error("请先将生成模式切换为非音乐模式，再移除背景音乐");
  if (section === 6 && p?.playPolicy === "endless-list") {
    let tracks: MusicTrack[];
    try {
      ({ tracks } = await libraryStore.list(new AbortController().signal));
    } catch (error) {
      log.warn("settings.library_list_failed", { error: errorText(error) });
      throw new Error("无法读取本机音乐库，请检查音乐服务后重试");
    }
    if (!tracks.length) throw new Error("无尽曲目列表需要本机音乐库中至少有一首曲目，请先导入音乐");
  }
  await restoring?.catch(() => {});
  if ((section === 2 || section === 4) && p?.mode === "music" && musicError) throw new Error(musicError);
  if (p?.mode === "music" && (section === 4 || section === 2)) {
    if (p.musicId !== selection.id || !music.beatsMs.length)
      throw new Error("没有可用鼓点，请换歌或先将生成策略切回普通模式");
  }
  const changedSong = section === 2 && p?.musicId && p.musicId !== previous.musicId;
  if (section === 2 && p) {
    music.stopPreview();
    const signal = selection.signal;
    await pendingMedia.persist(assetStore, p.imageId);
    if (changedSong) {
      if (selection.id !== p.musicId || !music.durationMs) throw new Error("请重新选择音乐");
      await selection.persist();
      draft.preferences.musicName = p.musicName = selection.name;
      // 入库后曲目一定已发布，不依赖本地列表是否刷新。
      const ref = parseMusicRef(p.musicId);
      await writeBeatmap(ref?.source === "library" ? ref.id : null);
    }
    signal.throwIfAborted();
    if (conflict || config.snapshot() !== current) throw new Error("配置已更新，请确认后重试");
  }
  if (section === 1 && settings.crosshairId && !crosshairPresets.some(c => c.id === settings.crosshairId)
      && settings.crosshairId !== defaultCrosshair().id) throw new Error("本机缺少该准星预设，请重新选择");
  if (section === 0 && (settings.dpi !== current.settings.dpi || settings.sensitivity !== current.settings.sensitivity)) {
    settings.calibration = null;
  }
  const issues = await config.saveSection(settings, training);
  if (issues.length) throw new Error((changedSong ? "已入库，未选用。重试保存即可。" : "") + issues[0].message);
  if (section === 2 && p && previous.imageId !== p.imageId) {
    media.dispose();
    if (p.imageId) {
      media = pendingMedia;
      pendingMedia = new TrainingMedia();
    }
    if (/^image_[0-9a-f-]{36}$/.test(previous.imageId)) await assetStore?.remove(previous.imageId);
  }
  if (section === 0 && p?.rawInput && !settings.calibration) rawInputDenied = false;
  const resume = strategyDraft;
  beginSection(section);
  if (resume) returnToStrategy(resume);
  settingsMessage = resume ? "背景已保存，请单独保存生成策略" : "设置已保存，当前分区已生效";
}

/** 命中缓存时不动盘；首次分析或版本失效时才写回。 */
async function writeBeatmap(trackId: string | null, loadId = selectionLoadId) {
  // 旧曲分析结果不得写到新曲缓存：请求必须最新，且 selection 与实际解码曲目一致。
  if (!canWriteBeatmap({
    trackId,
    selectionId: selection.id,
    requestId: loadId,
    currentRequestId: selectionLoadId,
  }) || trackId === null) return;
  if (!music.timebase || music.cachedBeatmap) return;
  const signal = selection.signal;
  try {
    await libraryStore.saveBeatmap(trackId, toBeatMap(trackId, music.timebase, music.analysis), signal);
    if (beforeMusic) await refreshLibrary();
  } catch (error) {
    // 请求已过期或已被新选择取代：不得用旧错误覆盖当前提示。
    if (signal.aborted || loadId !== selectionLoadId) return;
    log.warn("beatmap.save_failed", { trackId, error: errorText(error) });
    settingsMessage = "拍谱未能写入本机库，下次打开会重新分析";
  }
}

function returnToStrategy(saved: SettingsDraft) {
  section = 4;
  draft = saved;
  strategyDraft = undefined;
  const p = config.snapshot().settings.preferences ?? defaultPreferences();
  draft.preferences.musicId = p.musicId;
  draft.preferences.musicName = p.musicName;
}

function updateMusicView() {
  if (router.current() === "settings" && (section === 2 || section === 4)) paint("settings");
}

function closeLibrary() {
  beforeMusic = undefined;
  libraryRequest?.abort();
  libraryRequest = undefined;
  library = undefined;
  libraryError = "";
  confirmDelete = false;
  music.stopPreview();
}

async function refreshLibrary() {
  libraryRequest?.abort();
  const request = libraryRequest = new AbortController();
  libraryError = "";
  try {
    const result = await libraryStore.list(request.signal);
    if (!request.signal.aborted) library = result;
  } catch (error) {
    if (request.signal.aborted) return;
    log.warn("library.list_failed", { error: errorText(error) });
    library = undefined;
    libraryError = error instanceof Error ? error.message : "读取曲库失败";
  }
  if (!request.signal.aborted) updateMusicView();
}

function openLibrary() {
  if (section === 4) {
    const resume = draft;
    beginSection(2);
    strategyDraft = resume;
  }
  const { musicId, musicName } = draft.preferences;
  beforeMusic = { musicId, musicName, dirty: draft.dirty };
  settingsMessage = "";
  void refreshLibrary();
  updateMusicView();
}

async function loadSelection(start: () => Promise<void>, userChoice: boolean) {
  music.stopPreview();
  const loadId = ++selectionLoadId;
  musicLoading = true;
  musicError = "";
  const task = start();
  const signal = selection.signal;
  // 只让最新一次请求改状态；旧请求即使晚到也不能覆盖新曲或错误。
  const isLatest = () => loadId === selectionLoadId;
  if (userChoice) {
    settingsMessage = "正在读取并分析音乐…";
    updateMusicView();
  }
  try {
    await task;
    if (!isLatest() || signal.aborted) return;
    if (userChoice) {
      draft.preferences.musicId = selection.id;
      draft.preferences.musicName = selection.name;
      const saved = config.snapshot().settings.preferences;
      // 重选/重导已保存且当前生效的同一首不算修改，不再显示待保存或拦截离开。
      if (saved?.musicId !== selection.id || saved.musicName !== selection.name) {
        draft.dirty = true;
        settingsMessage = "已载入预览，保存后生效";
      } else if (!draft.dirty) settingsMessage = "";
    }
    // 已入库的曲目可立刻写缓存；新导入的要等保存时发布后再写。
    // 启动/非用户恢复可能发生在设置草稿创建前，只依据实际选中的引用判断。
    void writeBeatmap(cacheableTrackId(selection.id, userChoice, library?.tracks), loadId);
  } catch (error) {
    if (!isLatest() || signal.aborted) return;
    log.error("music.load_failed", { error: errorText(error), userChoice });
    musicError = error instanceof Error ? error.message : "无法载入音乐";
    settingsMessage = "";
    // 若 music.load 已清掉旧状态，顺序恢复一次：用保留的 Blob/已保存引用，避免同时驻留两份 PCM。
    // 不递归调用 loadSelection，也不覆盖更新的请求。
    if (userChoice && selection.id && music.durationMs === 0) {
      try {
        await selection.reloadCurrent();
      } catch (restoreError) {
        if (isLatest()) log.warn("music.restore_failed", { error: errorText(restoreError) });
      }
      if (!isLatest()) return;
      // 恢复时 onProgress 会写分析进度；失败提示由 musicError 单独展示。
      settingsMessage = "";
    }
  } finally {
    if (isLatest()) {
      musicLoading = false;
      updateMusicView();
    }
  }
}

function restoreSelection(p: Preferences = config.snapshot().settings.preferences ?? defaultPreferences(), force = false) {
  selection.cancel();
  musicLoading = false;
  musicError = "";
  restoring = null;
  if (!force && p.musicId === selection.id && music.durationMs) return;
  // 非用户主动换歌：清掉与已保存选择不匹配的旧曲，避免未保存曲目继续作为训练 BGM。
  if (!p.musicId || p.musicId !== selection.id) {
    selection.clear();
    music.clear();
  }
  if (!p.musicId) return;
  const task = loadSelection(() => selection.restore(p.musicId, p.musicName), false);
  restoring = task;
  void task.finally(() => {
    if (restoring === task) restoring = null;
  });
}

function cancelLibrary() {
  if (!beforeMusic) return;
  draft.preferences.musicId = beforeMusic.musicId;
  draft.preferences.musicName = beforeMusic.musicName;
  draft.dirty = beforeMusic.dirty;
  closeLibrary();
  restoreSelection(draft.preferences);
  if (strategyDraft) returnToStrategy(strategyDraft);
  settingsMessage = "";
  updateMusicView();
}

async function deleteMusic() {
  const ref = parseMusicRef(draft.preferences.musicId);
  if (!confirmDelete || ref?.source !== "library") return;
  confirmDelete = false;
  music.stopPreview();
  await selection.deleteTrack(ref.id, config.snapshot().settings.preferences?.musicId ?? "");
  const p = config.snapshot().settings.preferences ?? defaultPreferences();
  draft.preferences.musicId = p.musicId;
  draft.preferences.musicName = p.musicName;
  draft.dirty = beforeMusic?.dirty ?? false;
  restoreSelection(p);
  await refreshLibrary();
  settingsMessage = "已从本机库删除，当前背景音乐未改变";
}

async function playPreview(index: number) {
  const bus = previewBus ??= createAudioBus({ getVolume: previewHitGain, retriggerMs: 30 });
  const id = draft.settings.hitSoundPackId;
  await bus.unlock();
  if (previewBus !== bus) return;
  if (id === config.snapshot().settings.hitSoundPackId && soundSamples.length) {
    bus.setSamples(soundSamples);
    previewId = id;
    previewSamples = soundSamples;
  } else if (id !== previewId) {
    previewId = "";
    await loadHitSoundSample(id, bus);
  }
  if (previewBus === bus && id === draft.settings.hitSoundPackId) {
    drawSample(index);
    bus.playHit(index);
  }
}

function editField(el: HTMLInputElement | HTMLSelectElement) {
  const key = el.dataset.field;
  if (!key) return;
  const value = el.value;
  const n = Number(value);
  const checked = el instanceof HTMLInputElement && el.checked;
  /* 清空或越界的轨迹/位置数值先不写入草稿，避免隐藏字段污染保存。 */
  if ((key === "trailLengthPx" || key === "trailLengthMs" || key === "positionRadiusPx" || key === "positionThresholdPx"
      || key === "echoBoostDb" || key === "echoBoostMs")
    && !(el instanceof HTMLInputElement && value && el.validity.valid)) return;
  const { settings: s, preferences: p, training: t } = draft;
  draft.dirty = true;
  settingsMessage = "";
  setHud("settings", "有未保存的修改");
  switch (key) {
    case "dpi": case "sensitivity": case "crosshairScale": s[key] = n; break;
    case "volume": s.audio.masterVolume = n; break;
    case "hitVolume": s.audio.hitVolume = n; break;
    case "muted": s.audio.muted = checked; break;
    case "hitMuted": s.audio.hitMuted = checked; break;
    case "musicMuted": s.audio.musicMuted = checked; break;
    case "invertY": s.invertY = checked; break;
    case "logSampleHz": s.logSampleHz = checked ? 60 : 0; break;
    case "hitSoundPackId": s.hitSoundPackId = value; drawSample(); break;
    case "crosshairId":
      s.crosshairId = value;
      crosshairPreview = null;
      crosshairCode = "";
      crosshairMessage = null;
      paint("settings");
      return;
    case "inner.visible": case "outer.visible":
    case "inner.lengthPx": case "outer.lengthPx":
    case "inner.thicknessPx": case "outer.thicknessPx":
    case "inner.offsetPx": case "outer.offsetPx":
    case "inner.opacity": case "outer.opacity":
    case "color": case "outline": {
      const c = crosshairPreview ??= structuredClone(draftCrosshair());
      if (c.id === "ch_standard_cyan") { c.id = "ch_custom"; c.name = "自定义准星"; }
      if (key === "color") c.color = value;
      const [group, field] = key.split(".");
      if (group === "inner" || group === "outer") {
        if (field === "visible") {
          c[group].visible = checked;
          for (const control of root.querySelectorAll<HTMLInputElement>(`.pref-lines input[type=number][data-field^="${group}."]`))
            control.disabled = !checked;
        } else if (field === "lengthPx" || field === "thicknessPx" || field === "offsetPx" || field === "opacity") {
          if (!(el instanceof HTMLInputElement) || !value || !el.validity.valid) return;
          c[group][field] = n;
        }
      }
      if (key === "outline") { c.outline.thicknessPx = n; c.outline.enabled = n > 0; }
      break;
    }
    case "hollow": p.hollow = value === "true"; break;
    case "rawInput": case "saveHistory": case "recordTraining": case "marker": p[key] = checked; break;
    case "trail":
      p.trail = checked;
      paint("settings");
      return;
    case "trailMode":
      p.trailMode = value as typeof p.trailMode;
      paint("settings");
      return;
    case "trailLengthPx": case "trailLengthMs": p[key] = n; break;
    case "positionRadiusPx": case "positionThresholdPx":
      if (Number.isFinite(n)) p[key] = Math.round(n);
      break;
    case "echoBoostDb": case "echoBoostMs":
      if (Number.isFinite(n)) p[key] = Math.round(n);
      break;
    case "echoStrategy":
      p.echoStrategy = value as typeof p.echoStrategy;
      paint("settings");
      return;
    case "background": case "targetColor": p[key] = value; break;
    case "musicVolume": case "brightness": case "beatStep": case "intervalMs": case "leadMs":
    case "aliveMs": case "aliveLimit": p[key] = n; break;
    case "aliveMode":
      p.aliveMode = value as typeof p.aliveMode;
      paint("settings");
      return;
    case "playPolicy":
      p.playPolicy = value as Preferences["playPolicy"];
      paint("settings");
      return;
    case "playRounds":
      if (Number.isFinite(n)) p.playRounds = Math.round(n);
      break;
    case "durationSec":
      if (Number.isFinite(n)) t.durationSec = Math.round(n);
      break;
    case "areaW": case "areaH": t[key] = n/100; break;
    case "radiusPx": case "refreshDelayMs": t[key] = n; break;
    case "mode": case "position": case "leadMode":
      if (key === "mode") p.mode = value as typeof p.mode;
      if (key === "position") p.position = value as typeof p.position;
      if (key === "leadMode") p.leadMs = value === "auto" ? 0 : Math.min(2000,personalLead());
      paint("settings");
      return;
  }
  if (key === "volume" || key === "hitVolume" || key === "muted" || key === "hitMuted") {
    setHud("audio", audioNotice());
  }
  const unit = el.dataset.unit;
  if (unit !== undefined || el.type === "color") {
    const output = el.parentElement?.querySelector("output");
    if (output) output.textContent = unit === "%" ? `${Math.round(n*100)}%` : value + (unit ?? "");
  }
  if (section >= 1 && section <= 3) paintCrosshairPreview();
}

function applyAction(action: string, id?: string): void {
  if (busy && router.current() === "settings") return;
  switch (action) {
    case "start":
    case "replay":
      recording.discard();
      disposeSession();
      step("restart");
      return;
    case "restart":
      recording.discard();
      if (flow.phase() === "paused" && playRun && activeSession) {
        music.sync(0, false);
        audio?.stop();
        detachView();
        activeSession.dispose();
        activeSession = null;
        activeConfig = null;
        roundMusicVolume = 0;
        lastFrame = null;
        pauseNotice = null;
        activeRoundStartedAt = null;
        roundTransitioning = false;
        step("restart");
        return;
      }
      disposeSession();
      step("restart");
      return;
    case "resume":
      resumeSession();
      return;
    case "setup":
      router.navigate("setup");
      return;
    case "quit":
      if (!confirmQuit()) return;
      recording.discard();
      disposeSession();
      step("quit");
      return;
    case "download-recording": {
      const current = recording.current();
      if (current?.status !== "ready") return;
      const link = document.createElement("a");
      link.href = current.url;
      link.download = current.fileName;
      link.click();
      return;
    }
    case "calibrate":
      if (draft?.dirty && !window.confirm("校准使用已保存的输入设置。放弃当前修改并继续？")) return;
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
    case "import-kill-sequence":
      root.querySelector<HTMLInputElement>("[data-hook='kill-sequence-files']")?.click();
      return;
    case "config-import": case "config-export":
      document.getElementById(action)?.click();
      return;
    case "restore-section":
      beginSection(section);
      draft.reset();
      settingsMessage = "已恢复当前分区默认值，保存后生效";
      paint("settings");
      return;
    case "save-section":
      if (section === 1) {
        const invalid = root.querySelector<HTMLInputElement>(".pref-lines input:invalid");
        if (invalid) { invalid.reportValidity(); return; }
      }
      if (section === 3) {
        /* 已显示但未被写入草稿的非法数值不能静默保存成旧值。 */
        const invalid = root.querySelector<HTMLInputElement>(
          "[data-field='trailLengthPx']:invalid, [data-field='trailLengthMs']:invalid",
        );
        if (invalid) {
          settingsMessage = "轨迹数值超出允许范围，请修正后再保存";
          setHud("settings", settingsMessage);
          invalid.reportValidity();
          return;
        }
      }
      void settingsTask(saveSection, "正在保存…");
      return;
    case "music-open": openLibrary(); return;
    case "music-cancel": cancelLibrary(); return;
    case "music-reload": beginSection(2); paint("settings"); return;
    case "music-keep": conflict = false; paint("settings"); return;
    case "music-retry":
      void refreshLibrary();
      if (draft.preferences.musicId && (!music.durationMs || selection.id !== draft.preferences.musicId))
        restoreSelection(draft.preferences, true);
      else musicError = "";
      updateMusicView();
      return;
    case "music-pick": {
      const track = library?.tracks.find(t => t.id === id);
      if (track) void loadSelection(() => selection.choose(track), true);
      return;
    }
    case "music-migrate":
      void loadSelection(() => selection.migrate(), true);
      return;
    case "music-listen": {
      const { muted, musicMuted, masterVolume } = draft.settings.audio;
      music.setVolume(muted || musicMuted ? 0 : masterVolume * draft.preferences.musicVolume);
      music.listen(updateMusicView);
      updateMusicView();
      return;
    }
    case "music-dismiss": case "music-delete":
      confirmDelete = action === "music-delete";
      updateMusicView();
      return;
    case "music-confirm":
      void settingsTask(deleteMusic, "正在删除…");
      return;
    case "remove-image": case "remove-music":
      if (action === "remove-image") draft.preferences.imageId = "";
      else {
        if (!beforeMusic) openLibrary();
        draft.preferences.musicId = "";
        draft.preferences.musicName = "";
        restoreSelection(draft.preferences);
      }
      draft.dirty = true;
      settingsMessage = "已移除，保存后生效";
      paint("settings");
      return;
    case "reset":
      void resetTraining();
      return;
    case "clear":
      if (router.current() === "stats") void clearHistory();
      else if (router.current() === "settings") void clearAllData();
      return;
    default:
      break;
  }
  if (action.startsWith("filter-") && router.current() === "stats") {
    const range = action.slice("filter-".length);
    if (range === "all" || range === "7d" || range === "30d") {
      statsRange = range;
      paint("stats");
    }
    return;
  }
  if (action.startsWith("duration-")) {
    const durationSec = Number(action.slice("duration-".length));
    setupMessage = null;
    if (Number.isInteger(durationSec)) void config.updateTraining({ durationSec, preset: "custom" });
    return;
  }
  if (action.startsWith("preset-")) {
    const preset = PRESET_VALUES[action.slice("preset-".length)];
    setupMessage = null;
    if (preset) void config.updateTraining(preset);
  }
}

function applyControl(el: HTMLInputElement): void {
  const training = el.dataset.training;
  if (!training) return;
  setupMessage = null;
  if (training === "radiusPx") {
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
  store = createLocalStore(window.localStorage);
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
  }, log);

  rounds = await store.rounds.list();
  crosshairPresets = await store.crosshairs.list();
  hitPacks = await store.hitSounds.list();

  try {
    const timeout = Promise.withResolvers<null>();
    setTimeout(() => timeout.resolve(null), 2000);
    const db = await Promise.race([openDb(), timeout.promise]);
    if (db) {
      binaryDb = db;
      logStore = createLogStore(db);
      assetStore = createAssetStore(db);
      void logStore.prune(50);
    }
  } catch (error) {
    log.warn("idb.unavailable", { error: errorText(error) });
    logStore = null;
    assetStore = null;
  }

  audio = createAudioBus({ getVolume: trainingHitGain, retriggerMs: 30 });
  // 首次用户手势解锁音频；之后重复调用是幂等的。
  root.addEventListener("pointerdown", () => {
    music.unlock();
    void audio?.unlock().then(() => setHud("audio", audioNotice()));
  });
  let saved = config.snapshot().settings;
  void loadHitSoundSample(saved.hitSoundPackId);
  async function restoreImage() {
    const next = new TrainingMedia();
    const id = saved.preferences?.imageId ?? "";
    try {
      await next.restore(assetStore, id);
    } catch (error) {
      log.warn("media.restore_failed", { imageId: id, error: errorText(error) });
      settingsMessage = error instanceof Error ? error.message : "无法读取背景图片";
    }
    if (id !== (saved.preferences?.imageId ?? "")) {
      next.dispose();
      return;
    }
    media.dispose();
    media = next;
    if (router.current() === "settings") paintCrosshairPreview();
  }
  if (saved.preferences?.imageId) void restoreImage();
  if (saved.preferences?.musicId) restoreSelection();
  config.subscribe(({ settings }) => {
    const previous = saved;
    saved = settings;
    if (previous.hitSoundPackId !== settings.hitSoundPackId) {
      soundSamples = [];
      void loadHitSoundSample(settings.hitSoundPackId);
    }
    const a = settings.audio, old = previous.audio;
    const muteMusic = a.muted || a.musicMuted;
    const muteHits = a.muted || a.hitMuted || a.hitVolume === 0;
    const musicChange = muteMusic !== (old.muted || old.musicMuted);
    const silenceHits = muteHits && !(old.muted || old.hitMuted || old.hitVolume === 0);
    if (activeSession && musicChange) music.setVolume(muteMusic ? 0 : roundMusicVolume);
    if (silenceHits || (musicChange && music.channelGain > 0)) audio?.stop();
    if (silenceHits || (musicChange && muteMusic)) {
      music.stopEcho();
      music.stopHitBoost();
    }
    if (silenceHits) previewBus?.stop();
    if (musicChange && muteMusic) music.stopPreview();
    const changed = previous.preferences?.musicId !== settings.preferences?.musicId;
    const editing = router.current() === "settings" && section === 2 && (draft.dirty || musicLoading);
    if (changed && editing && settings.preferences?.musicId !== draft.preferences.musicId) conflict = true;
    if (changed && activeSession) deferRestore = true;
    else if (changed && !editing && !busy) restoreSelection();
    if (!busy && previous.preferences?.imageId !== settings.preferences?.imageId) void restoreImage();
    if (router.current() === "settings" && !busy && !draft.dirty && !conflict) beginSection(section);
    paint(router.current());
  });
  router.subscribe(paint);

  root.addEventListener("click", (event) => {
    const el = (event.target as Element | null)?.closest<HTMLElement>("[data-action],[data-section]");
    if (el?.dataset.section !== undefined && !busy) {
      const index = Number(el.dataset.section);
      if (section === index || (draft.dirty && !window.confirm("切换分区将放弃当前未保存的修改，继续？"))) return;
      beginSection(index);
      paint("settings");
      return;
    }
    if (router.current() === "settings" && (event.target as Element)?.closest("a[href='#/home']") &&
        (busy || (draft.dirty && !window.confirm("返回首页将放弃未保存的修改，继续？")))) event.preventDefault();
    if (el?.dataset.action === "preview-sound") void playPreview(Number(el.dataset.index));
    else if (el?.dataset.action) applyAction(el.dataset.action, el.dataset.id);
  });

  root.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.dataset.field) editField(event.target);
    if (event.target instanceof HTMLTextAreaElement && event.target.dataset.hook === "crosshair-code") {
      previewValorantCrosshair();
    }
  });

  root.addEventListener("change", (event) => {
    const control = event.target;
    if (control instanceof HTMLSelectElement && control.dataset.field) {
      editField(control);
      return;
    }
    if (control instanceof HTMLInputElement && control.dataset.field) {
      if (section === 4 && control.type === "number") {
        const next = render(view("settings")).querySelector("aside");
        if (next) root.querySelector("aside")?.replaceWith(next);
      }
      return;
    }
    if (control instanceof HTMLInputElement && control.files?.length &&
        (control.dataset.hook === "background-music" || control.dataset.hook === "background-image")) {
      const file = control.files[0];
      if (control.dataset.hook === "background-music") {
        if (!beforeMusic) openLibrary();
        void loadSelection(() => selection.importFile(file, file.name), true);
      } else void settingsTask(async () => {
        await pendingMedia.select(file);
        draft.preferences.imageId = `image_${crypto.randomUUID()}`;
        draft.dirty = true;
        settingsMessage = "图片已载入，保存后生效";
      }, "正在读取图片…");
      return;
    }
    const sequenceInput = (event.target as HTMLElement | null)?.closest<HTMLInputElement>(
      "[data-hook='kill-sequence-files']",
    );
    if (sequenceInput) {
      const files = Array.from(sequenceInput.files ?? []);
      sequenceInput.value = "";
      if (files.length) void settingsTask(() => importKillSequenceFiles(files), "");
      return;
    }
    const fileInputEl = (event.target as HTMLElement | null)?.closest<HTMLInputElement>(
      "[data-hook='hit-sound-file']",
    );
    if (fileInputEl?.files?.[0]) {
      const file = fileInputEl.files[0];
      fileInputEl.value = "";
      void settingsTask(() => importHitSoundFile(file), "");
      return;
    }
    const el = (event.target as HTMLElement | null)?.closest<HTMLInputElement>(
      "[data-setting],[data-training]",
    );
    if (el) applyControl(el);
  });

  let blurTimer: number | null = null;
  window.addEventListener("blur", () => {
    if (flow.phase() !== "training") return;
    blurTimer = window.setTimeout(() => {
      blurTimer = null;
      pauseSession();
    }, 3000);
  });
  window.addEventListener("focus", () => {
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
  });
  window.addEventListener("pagehide", () => recording.discard());

  // 训练/暂停页禁止浏览器右键菜单；其它路由保持原生行为（可粘贴、可检查页面）。
  document.addEventListener("contextmenu", (event) => {
    const phase = flow.phase();
    if (phase === "training" || phase === "paused") event.preventDefault();
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === " " && router.current() === "calibration" && calibrationRun?.isCapturing()) {
      event.preventDefault();
      finishCalibrationSwipe();
      return;
    }
    if (event.key !== "Escape") return;
    const current = router.current();
    if (current === "settings" && beforeMusic && !busy) {
      if (confirmDelete) applyAction("music-dismiss");
      else cancelLibrary();
      return;
    }
    if (current === "playing") pauseSession();
    else if (current === "paused") resumeSession();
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
    // 失败走设置页提示区：阻塞弹窗会打断训练，也让无头环境无法验证。
    const imported = await importConfigFile(file, config, log);
    if (imported.ok && router.current() === "settings") beginSection(section);
    if (!imported.ok && router.current() !== "settings") router.navigate("settings");
    // 进入设置页会重置草稿提示，文案必须在导航之后写回。
    settingsMessage = imported.message;
    paint(router.current());
    fileInput.value = "";
  });

  router.start();
}

function showBootError(error: unknown): void {
  log.error("boot.failed", { error: errorText(error) });
  root.replaceChildren(render(h("section", { class: "screen screen--home", "data-screen": "boot-error" },
    h("h1", { class: "screen__title" }, "应用初始化失败"),
    h("p", { class: "note", role: "alert", "data-hook": "boot-error" },
      error instanceof Error && error.message ? error.message : "请刷新页面重试。"),
    h("p", { class: "note" }, "本地存储不可用或页面资源加载失败，请检查浏览器设置后刷新。"))));
}

async function resetTraining(): Promise<void> {
  setupMessage = null;
  const issues = await config.resetTraining();
  if (issues.length === 0) return;
  log.warn("setup.reset_failed", { issues: issues.map((issue) => issue.path) });
  setupMessage = issues[0]!.message;
  if (router.current() === "setup") paint("setup");
}

void boot().catch(showBootError);
