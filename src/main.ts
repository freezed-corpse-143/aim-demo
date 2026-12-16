import type {
  AssetStore,
  Clock,
  CrosshairPreset,
  DurationMode,
  HitSoundPack,
  LocalScriptRecord,
  LogEvent,
  LogStore,
  LuaScriptRunner,
  MusicLibrary,
  MusicRepeat,
  MusicTrack,
  Preferences,
  RenderFrame,
  RunSummary,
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
  ValidationIssue,
  VNode,
} from "./model/types";
import type { PositionScriptId } from "./game/lua";
import { computeStats, summarize } from "./model/metrics";
import { BUNDLED_SPAWN_SCRIPTS, isBundledSpawnScript, spawnParamsIssue, spawnScriptIssue, validateCrosshair } from "./model/validate";
import { parseValorantPrimary } from "./model/valorant-code";
import { mulberry32 } from "./model/prng";
import { clearLocalData, createLocalStore, ROUND_CAP, STORAGE_KEYS, type LocalStore } from "./store/local";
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
import { formatConfigV2, parseConfigText } from "./app/config-v2";
import { importConfigFile } from "./app/config-file";
import { createLogger, errorText } from "./app/logger";
import { filterRounds } from "./app/history";
import { createSession } from "./app/session";
import { confirmQuit, createFlow, type FlowEvent, type ScreenPhase } from "./app/flow";
import { buildSessionSetup } from "./app/session-setup";
import { queueRound, type RunResult } from "./app/round-persist";
import { LOG_RETENTION } from "./app/log";
import { buildLogExportZip, collectLogExport, exportStatusLabel } from "./app/log-export";
import {
  playlistRotation,
  playlistStartOrder,
  roundDurationMs,
  roundDurationSec,
  shouldContinue,
  startListIndex,
  usesListRotation,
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
import { attachHitDiagnostics, hitBoostFactor, hitVolumeGain } from "./audio/hit-gain";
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

const SEC = { basic: 0, config: 1, script: 2, appearance: 3, music: 4, spawn: 5, audio: 6, data: 7 } as const;

interface PlayRun {
  runId: string;
  durationMode: DurationMode;
  rounds: number | null;
  repeat: MusicRepeat;
  /** 会话级冻结设置/训练参数;连续各轮不随外部设置变化。 */
  savedSettings: Settings;
  savedTraining: RoundParams;
  completedRounds: number;
  baseMs: number;
  musicId: string;
  musicName: string;
  tracks: MusicTrack[];
  trackIndex: number;
  savedPrefs: Preferences;
  results: Promise<RunResult> | null;
  totals: { rounds: number; hits: number; clicks: number; misses: number; rtSum: number; rtCount: number };
}
interface PreparedRound {
  session: SessionConfig;
  musicGain: number;
  musicMuted: boolean;
}
type RoundPrepare = { ok: true; value: PreparedRound } | { ok: false; message: string };

let playRun: PlayRun | null = null;
let playEpoch = 0;
let roundTransitioning = false;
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
let lastResult: RunResult | null = null;
let lastRunSummary: RunSummary | null = null;
let logExportInfo = "";
let configJsonText = "";
let configIssues: ValidationIssue[] = [];
let configImportName = "";
let configImportLegacy = false;
let pendingHeaderImport: ConfigFileLike | null = null;
let localScript: LocalScriptRecord | null = null;
let trustedLocalScript: { name: string; hash: string } | null = null;
let scriptError: string | null = null;
let launchToken = 0;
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

function syncConfigText(): void {
  configJsonText = formatConfigV2(draft.config());
  configIssues = [];
}

function beginSection(index: number) {
  closeLibrary();
  conflict = false;
  strategyDraft = undefined;
  beforeMusic = undefined;
  trustedLocalScript = null;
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
  configImportName = "";
  configImportLegacy = false;
  syncConfigText();
  if (section === SEC.music) {
    beforeMusic = { musicId: draft.preferences.musicId, musicName: draft.preferences.musicName, dirty: false };
    void refreshLibrary();
  }
  if (section === SEC.script) void refreshLocalScript();
}

/** 切换分区共享同一草稿；只有进入/保存/应用/放弃草稿时才重建。 */
function selectSection(index: number) {
  if (section === SEC.music && index !== SEC.music) {
    closeLibrary();
    beforeMusic = undefined;
  }
  section = index;
  if (section === SEC.music) {
    if (!beforeMusic) beforeMusic = { musicId: draft.preferences.musicId, musicName: draft.preferences.musicName, dirty: draft.dirty };
    void refreshLibrary();
  }
  if (section === SEC.script) void refreshLocalScript();
}

function draftCrosshair() {
  return crosshairPreview ?? (draft.settings.crosshairId === defaultCrosshair().id ? defaultCrosshair() :
    crosshairPresets.find(p => p.id === draft.settings.crosshairId) ?? defaultCrosshair());
}
let crosshairMessage: string | null = null;
let lastFrame: RenderFrame | null = null;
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
  const zoom = section === SEC.appearance ? Math.min(12, style.zoom * w / 200 / Math.max(1, scale)) : 1;
  if (!w || !h) return;
  const radiusPx = draft.training.radiusPx;
  setHud("diameter", `直径 ${radiusPx*2} px，圆内均可命中。`);
  setHud("crosshair-scale", `预览 ${Number(zoom.toFixed(2))}× · 训练尺寸 ${scale}×`);
  const renderer = createCanvasRenderer(canvas, {
    crosshair: { ...preset, scaleWithResolution: false },
    background: p.background,
    previewZoom: zoom * scale,
    contrast: true,
    image: p.imageId ? pendingMedia.image ?? media.image : undefined,
    brightness: p.brightness,
    targetColor: p.targetColor, hollow: p.hollow,
  });
  renderer.resize(w, h);
  renderer.render({
    canvas: { w, h }, crosshair: { x: w/2, y: h/2 },
    targets: section === SEC.appearance ? [{ id:"preview", specId:"preview", x:w*0.73, y:h/2, radiusPx, bornAtMs:0, hits:0 }] : [],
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
  const last = route === "result" && lastResult ? lastResult.latest?.round : rounds[0];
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
        scriptNotice: scriptError,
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
        behavior: lastResult?.latest?.behavior,
        historyNotice: lastResult?.notice,
        scriptNotice: scriptError,
        runSummary: lastRunSummary ?? undefined,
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

    case "settings": {
      const selectedScript = draft.preferences.spawnScript;
      const scriptOptions: { value: string; label: string }[] = [
        { value: "", label: "内置默认（无 Lua 运行时）" },
        ...BUNDLED_SPAWN_SCRIPTS.map((name) => ({ value: name, label: `内置 · ${name}` })),
      ];
      if (localScript) scriptOptions.push({ value: localScript.name, label: `本地 · ${localScript.name}` });
      if (selectedScript && !scriptOptions.some((option) => option.value === selectedScript)) {
        scriptOptions.push({ value: selectedScript, label: `${selectedScript}（本地脚本缺失）` });
      }
      const scriptWarning = selectedScript && !isBundledSpawnScript(selectedScript)
        && (!localScript || localScript.name !== selectedScript)
        ? `本地脚本 ${selectedScript} 尚未保存或名称不匹配；请重新选择并明确同意运行后再应用。`
        : undefined;
      return settingsScreen({
        section, settings: draft.settings, training: draft.training, preferences: draft.preferences,
        crosshair: draftCrosshair(), crosshairCode,
        crosshairOptions: [defaultCrosshair(), ...crosshairPresets.filter(p => validateCrosshair(p).length === 0)],
        hitSoundOptions: [...builtinSounds, ...hitPacks],
        audioNotice: audioNotice(), storedRounds: rounds.length, leadMs: personalLead(),
        historyKb: section === SEC.data ? Math.ceil(new Blob([JSON.stringify(rounds)]).size / 1024) : 0,
        logRetention: LOG_RETENTION, logExportInfo: logExportInfo || undefined,
        configText: configJsonText, configIssues, configImportName: configImportName || undefined,
        configLegacy: configImportLegacy, scriptOptions,
        scriptSummary: describeScript(selectedScript, localScript),
        scriptWarning, scriptError, localScript,
        beats: music.beatsMs, busy, conflict,
        music: section === SEC.music ? {
          library, currentId: config.snapshot().settings.preferences?.musicId ?? "",
          currentName: config.snapshot().settings.preferences?.musicName ?? "",
          loading: musicLoading, error: libraryError || musicError,
          playing: music.listening, durationMs: music.durationMs, waveform: music.waveform,
          migrating: parseMusicRef(draft.preferences.musicId)?.source === "indexeddb",
          confirming: confirmDelete, ready: selection.id === draft.preferences.musicId && music.durationMs > 0,
          bpm: music.analysis.bpm, cached: music.cachedBeatmap,
        } : undefined,
        peaks: section === SEC.spawn ? music.preview(draft.preferences.leadMs || personalLead(), draft.preferences.beatStep) : [],
        message: settingsClearMessage || settingsMessage || hitSoundMessage || crosshairMessage ||
          ((section === SEC.music || section === SEC.spawn) && musicError) || "",
      });
    }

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

function prefsRequiresMusic(): boolean {
  const p = savedPreferences();
  return p.mode === "music" || p.durationMode === "track" || p.musicRepeat === "list";
}

function describeScript(name: string | null, local: LocalScriptRecord | null): string {
  if (!name) return "内置默认（无 Lua 运行时）";
  if (isBundledSpawnScript(name)) return `内置脚本 · ${name}`;
  if (local && local.name === name) return `本地脚本 · ${name}（已同意，${local.bytes} B）`;
  return `本地脚本 · ${name}（缺失或未同意）`;
}

async function refreshLocalScript(): Promise<void> {
  try {
    localScript = await store.localScript.load();
  } catch (error) {
    log.warn("script.local_load_failed", { error: errorText(error) });
    localScript = null;
  }
  if (router.current() === "settings") paint("settings");
}

function createPlayRun(): PlayRun {
  const snapshot = config.snapshot();
  const prefs = snapshot.settings.preferences ?? defaultPreferences();
  return {
    runId: crypto.randomUUID(),
    durationMode: prefs.durationMode ?? "fixed",
    savedSettings: structuredClone(snapshot.settings),
    savedTraining: structuredClone(snapshot.training),
    rounds: prefs.rounds === undefined ? 1 : prefs.rounds,
    repeat: prefs.musicRepeat ?? "single",
    completedRounds: 0,
    baseMs: 0,
    musicId: prefs.musicId,
    musicName: prefs.musicName,
    tracks: [],
    trackIndex: -1,
    savedPrefs: structuredClone(prefs),
    results: null,
    totals: { rounds: 0, hits: 0, clicks: 0, misses: 0, rtSum: 0, rtCount: 0 },
  };
}

function runSummaryOf(run: PlayRun): RunSummary | null {
  if (run.totals.rounds <= 1) return null;
  const { hits, clicks, misses, rtSum, rtCount, rounds } = run.totals;
  const attempts = clicks + misses;
  return {
    rounds,
    hits,
    clicks,
    misses,
    accuracy: attempts === 0 ? 0 : hits / attempts,
    rtAvg: rtCount > 0 ? rtSum / rtCount : null,
  };
}

function prepareRound(
  canvas: HTMLCanvasElement,
  track: { musicId: string; musicName: string },
  baseMs: number,
  countdownMs: number,
  runId: string,
  snapshot?: { settings: Settings; training: RoundParams },
): RoundPrepare {
  const { settings, training } = snapshot ?? config.snapshot();
  const prefs = settings.preferences ?? defaultPreferences();
  const loaded = selection.id === track.musicId && music.durationMs > 0;
  let durationMs: number;
  let roundTraining: RoundParams;
  if (prefs.durationMode === "track") {
    if (!loaded) {
      return { ok: false, message: "当前背景音乐尚未加载完成，无法按曲目完整时长开始本局。" };
    }
    durationMs = roundDurationMs("track", training.durationSec * 1000, music.durationMs);
    if (!(durationMs > 0)) {
      return { ok: false, message: "当前背景音乐没有有效时长，无法按曲目完整时长开始本局。" };
    }
    roundTraining = { ...training, durationSec: roundDurationSec(durationMs) };
  } else {
    durationMs = roundDurationMs("fixed", training.durationSec * 1000, 0);
    roundTraining = training;
  }
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
  const rect = canvas.getBoundingClientRect();
  // 节奏模式即使静音也使用已加载音乐拍点；普通模式只给可听音乐提供拍点,
  // 内置位置脚本在 session-setup 中只于 music 模式消费拍点,避免普通配乐强制跟拍。
  const audibleMusic = loaded && !(settings.audio.muted || settings.audio.musicMuted)
    && settings.audio.masterVolume > 0 && prefs.musicVolume > 0;
  const wantBounds = loaded && (prefs.mode === "music" || (!!prefs.spawnScript && audibleMusic));
  const windowBeats = wantBounds ? music.timelineWindow(baseMs, durationMs) : [];
  const beats = prefs.mode === "music" ? windowBeats : [];
  const scriptBeats = prefs.spawnScript && loaded && (prefs.mode === "music" || audibleMusic)
    ? windowBeats
    : undefined;
  const setup = buildSessionSetup({
    training: roundTraining,
    preferences: prefs,
    settings,
    runId,
    seed,
    canvas: {
      w: Math.max(320, Math.round(rect.width) || 1440),
      h: Math.max(240, Math.round(rect.height) || 900),
      dpr: window.devicePixelRatio || 1,
    },
    logSampleHz: settings.logSampleHz,
    beats,
    personalLeadMs: personalLead(),
    countdownMs,
    musicId: track.musicId,
    musicName: track.musicName,
    durationMs,
    scriptBeats,
  });
  if (!setup.ok) return setup;
  return {
    ok: true,
    value: {
      session: setup.config,
      musicGain: prefs.musicVolume * settings.audio.masterVolume,
      musicMuted: settings.audio.muted || settings.audio.musicMuted,
    },
  };
}

function setScriptNotice(message: string | null): void {
  scriptError = message;
  const el = root.querySelector<HTMLElement>('[data-hud="script-error"]');
  if (!el) return;
  if (message) {
    el.hidden = false;
    el.removeAttribute("hidden");
    el.textContent = message;
  } else {
    el.hidden = true;
    el.textContent = "";
  }
}

async function startRoundScript(
  config: SessionConfig,
): Promise<{ ok: true; runner: LuaScriptRunner } | { ok: false; message: string }> {
  const name = config.scriptId;
  if (!name) return { ok: false, message: "未选择脚本" };
  try {
    // 只有显式选择脚本时才动态加载 Lua 模块；普通训练路径零加载。
    const lua = await import("./game/lua");
    if (isBundledSpawnScript(name)) {
      const id = name.slice(0, -".lua".length).toLowerCase() as PositionScriptId;
      const started = await lua.startBundledPositionScriptRunner(id, {
        seed: config.seed,
        params: config.scriptParams ?? {},
      });
      if (started.ok) return { ok: true, runner: started.runner };
      return { ok: false, message: `${name} 初始化失败：${started.error.message}` };
    }
    const record = await store.localScript.load();
    if (!record || record.name !== name) {
      return { ok: false, message: `本地脚本 ${name} 未保存或名称不匹配，请重新选择并明确同意运行。` };
    }
    const sourceBytes = new TextEncoder().encode(record.source);
    const sourceHash = await sha256Hex(
      sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset + sourceBytes.byteLength) as ArrayBuffer,
    );
    if (sourceHash !== record.hash) {
      return { ok: false, message: `本地脚本 ${name} 源码与同意哈希不一致，请重新选择文件并明确同意运行。` };
    }
    const started = await lua.startLuaScriptRunner({
      source: record.source,
      scriptId: record.name,
      seed: config.seed,
      params: config.scriptParams ?? {},
    });
    if (!started.ok) {
      return { ok: false, message: `${name} 初始化失败：${started.error.message}` };
    }
    if (started.runner.scriptHash !== record.hash) {
      started.runner.dispose();
      return { ok: false, message: `本地脚本 ${name} 哈希不匹配，请重新选择文件并明确同意运行。` };
    }
    return { ok: true, runner: started.runner };
  } catch (error) {
    return { ok: false, message: `脚本加载失败：${errorText(error)}` };
  }
}

async function launchRound(
  canvas: HTMLCanvasElement,
  prepared: PreparedRound,
  run: PlayRun,
  baseMs: number,
  reuseView: boolean,
): Promise<boolean> {
  const token = ++launchToken;
  const previous = activeSession;
  activeSession = null;
  previous?.dispose();
  roundMusicVolume = prepared.musicGain;
  music.setVolume(prepared.musicMuted ? 0 : roundMusicVolume);
  activeConfig = prepared.session;
  activeRoundStartedAt = null;
  roundPreparedAt = new Date().toISOString();
  let ended = false;
  setScriptNotice(null);
  let runner: LuaScriptRunner | undefined;
  let initError: string | undefined;
  if (prepared.session.scriptId) {
    roundTransitioning = true;
    const started = await startRoundScript(prepared.session);
    if (token !== launchToken || playRun !== run || router.current() !== "playing") {
      if (started.ok) started.runner.dispose();
      return false;
    }
    if (started.ok) {
      runner = started.runner;
      prepared.session.scriptId = runner.scriptId;
      prepared.session.scriptHash = runner.scriptHash;
    } else {
      initError = started.message;
      prepared.session.scriptHash = null;
      setScriptNotice(initError);
    }
  }
  const session = createSession(
    {
      clock: rafClock,
      rng: mulberry32(prepared.session.seed),
      script: runner,
      scriptError: initError,
      onScriptError: (message) => {
        setScriptNotice(message);
      },
      onHitAudio: (index) => {
        const channelGain = music.channelGain;
        const { settings: current } = config.snapshot();
        const prefs = current.preferences ?? defaultPreferences();
        let meta: NonNullable<LogEvent["meta"]>;
        if (channelGain > 0) {
          const boostFactor = hitBoostFactor(current.audio, prefs.echoBoostDb);
          meta = boostFactor > 1
            ? music.playHitBoost({ boostDb: prefs.echoBoostDb, boostFactor, durationMs: prefs.echoBoostMs })
            : { audio: "silent", gain: 0, reason: "gain" };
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
  return true;
}

function disposeSession(): void {
  const run = playRun;
  const restorePrefs = config.snapshot().settings.preferences ?? run?.savedPrefs ?? defaultPreferences();
  const needsRestore = run?.repeat === "list" || deferRestore;
  launchToken++;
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
  if (playRun !== run) return;
  roundTransitioning = true;
  const [result] = await Promise.all([run.results, recording.stop()]);
  if (playRun !== run) return;
  // 结算时再与持久化列表对齐，包含其他标签页写入或删除的历史。
  try {
    const saved = await store.rounds.list();
    if (playRun !== run) return;
    rounds = saved;
  } catch (error) {
    log.warn("round.refresh_failed", { error: errorText(error) });
    if (playRun !== run) return;
  }
  const summary = runSummaryOf(run);
  const needsAwaitRestore = run.repeat === "list" || deferRestore;
  disposeSession();
  roundTransitioning = true;
  const epochAfterDispose = playEpoch;
  if (needsAwaitRestore) await restoring?.catch(() => {});
  if (playEpoch !== epochAfterDispose) return;
  lastRunSummary = summary;
  lastResult = notice
    ? { latest: result?.latest ?? null, notice: [result?.notice, notice].filter(Boolean).join(" ") }
    : result;
  step("finish");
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

async function prepareListRound(run: PlayRun, canvas: HTMLCanvasElement): Promise<PreparedRound | null> {
  const initial = run.trackIndex < 0;
  if (initial) {
    try {
      const { tracks } = await libraryStore.list(selection.signal);
      if (playRun !== run) return null;
      run.tracks = tracks;
    } catch (error) {
      if (playRun === run) log.warn("play.library_list_failed", { error: errorText(error) });
      return null;
    }
  }
  const order = initial
    ? playlistStartOrder(startListIndex(run.tracks, run.musicId), run.tracks.length)
    : playlistRotation(run.trackIndex, run.tracks.length);
  for (const idx of order) {
    const track = run.tracks[idx]!;
    const loaded = await ensureTrackLoaded(track);
    if (playRun !== run) return null;
    if (!loaded) continue;
    const prepared = prepareRound(canvas, { musicId: `library:${track.id}`, musicName: track.displayName }, 0, initial ? 3000 : 0, run.runId, { settings: run.savedSettings, training: run.savedTraining });
    if (!prepared.ok) {
      log.warn("play.list_track_unusable", { trackId: track.id, message: prepared.message });
      continue;
    }
    run.trackIndex = idx;
    run.musicId = `library:${track.id}`;
    run.musicName = track.displayName;
    run.baseMs = 0;
    return prepared.value;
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
  if (playRun !== run) return;
  roundTransitioning = true;
  logExportInfo = "";
  const completed = ++run.completedRounds;
  run.totals.rounds += 1;
  run.totals.hits += result.hits.length;
  run.totals.clicks += result.clicks;
  run.totals.misses += result.misses;
  for (const hit of result.hits) {
    run.totals.rtSum += hit.rt;
    run.totals.rtCount += 1;
  }
  run.results = queueRound(run.results, {
    result, session: sessionConfig, settings: sessionConfig.settings,
    canvas: { ...sessionConfig.canvas, dpr: sessionConfig.dpr ?? (window.devicePixelRatio || 1) },
    startedAt, logs: logStore, rounds: store.rounds, log,
  });
  // 连续训练的下一轮需要近期反应时间，不为此反复读取和迁移全部历史。
  // 只接受当前仍活跃且未取消的训练：取消后迟到的保存不得插到新一局前面。
  const epoch = playEpoch;
  void run.results.then(({ latest }) => {
    if (playRun !== run || playEpoch !== epoch || !latest?.saved) return;
    rounds = [latest.round, ...rounds.filter(r => r.id !== latest.round.id)].slice(0, ROUND_CAP);
  });
  if (!shouldContinue(run.rounds, completed)) {
    await finalizePlayRun(run);
    return;
  }
  const canvas = root.querySelector<HTMLCanvasElement>("canvas.play-canvas");
  if (!canvas) {
    await finalizePlayRun(run, "训练画布不可用，连续训练已结束。");
    return;
  }
  if (usesListRotation(run.repeat)) {
    const next = await prepareListRound(run, canvas);
    if (playRun !== run) return;
    if (!next) {
      await finalizePlayRun(run, "本机曲库中没有可用的下一首曲目，连续训练已结束。");
      return;
    }
    const launched = await launchRound(canvas, next, run, 0, true);
    if (launched && playRun === run) roundTransitioning = false;
    return;
  }
  const nextBaseMs = baseMs + result.durationMs;
  const prepared = prepareRound(
    canvas,
    { musicId: run.musicId, musicName: run.musicName },
    nextBaseMs,
    0,
    run.runId,
    { settings: run.savedSettings, training: run.savedTraining },
  );
  if (!prepared.ok) {
    await finalizePlayRun(run, prepared.message);
    return;
  }
  run.baseMs = nextBaseMs;
  const launched = await launchRound(canvas, prepared.value, run, nextBaseMs, true);
  if (launched && playRun === run) roundTransitioning = false;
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
    lastResult = null;
    lastRunSummary = null;
  }
  const run = playRun;
  const pendingRestore = restoring;
  if (pendingRestore) {
    await pendingRestore.catch(() => {});
    if (playRun !== run || router.current() !== "playing" || !canvas.isConnected) return;
  }
  const countdownMs = run.completedRounds === 0 ? 3000 : 0;

  if (usesListRotation(run.repeat) && run.trackIndex < 0) {
    roundTransitioning = true;
    const first = await prepareListRound(run, canvas);
    if (playRun !== run) return;
    if (first) {
      const launched = await launchRound(canvas, first, run, 0, false);
      if (launched && playRun === run) roundTransitioning = false;
    } else {
      disposeSession();
      router.navigate("settings");
      beginSection(SEC.music);
      settingsMessage = "本机音乐库为空或没有可用曲目，无法开始列表循环。";
      paint("settings");
    }
    return;
  }

  const prepared = prepareRound(
    canvas,
    { musicId: run.musicId, musicName: run.musicName },
    run.baseMs,
    countdownMs,
    run.runId,
    { settings: run.savedSettings, training: run.savedTraining },
  );
  if (!prepared.ok) {
    if (playRun === run) {
      playRun = null;
      playEpoch++;
    }
    router.navigate("settings");
    beginSection(prefsRequiresMusic() ? SEC.music : SEC.basic);
    settingsMessage = prepared.message;
    paint("settings");
    return;
  }
  const launched = await launchRound(canvas, prepared.value, run, run.baseMs, false);
  if (launched && playRun === run) roundTransitioning = false;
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
  if (route === "settings" && lastPainted !== "settings") beginSection(section);
  if (route === "settings" && pendingHeaderImport) {
    const file = pendingHeaderImport;
    pendingHeaderImport = null;
    void importConfigPreview(file);
  }
  if (route !== "settings" && lastPainted === "settings") {
    closeLibrary();
    const saved = config.snapshot().settings.preferences ?? defaultPreferences();
    if (selection.id !== saved.musicId) restoreSelection(saved);
  }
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
      if (section === SEC.audio) drawSample();
      if (confirmDelete) root.querySelector<HTMLButtonElement>("[data-action=music-dismiss]")?.focus();
    }
    if (route !== "paused") disposeSession();
  }
}

async function exportLogs(): Promise<void> {
  const summary = await collectLogExport(rounds, logStore);
  logExportInfo = exportStatusLabel(summary);
  if (summary.exported === 0) {
    settingsMessage = logExportInfo;
    return;
  }
  const zip = buildLogExportZip(summary);
  const blob = new Blob([zip.buffer as ArrayBuffer], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `aim-logs-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}.zip`;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  settingsMessage = logExportInfo;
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
    logExportInfo = "";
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

function refreshDraftDirty(): void {
  const { settings, training } = draft.changes(config.snapshot());
  draft.dirty = Object.keys(settings).length > 0 || Object.keys(training).length > 0;
}

function configErrorDom(): HTMLElement | null {
  return root.querySelector<HTMLElement>('[data-hook="config-errors"]');
}

function renderConfigErrorDom(): void {
  const el = configErrorDom();
  if (!el) return;
  el.replaceChildren();
  if (configIssues.length === 0) return;
  const title = document.createElement("strong");
  title.textContent = "校验问题";
  el.append(title);
  for (const issue of configIssues) {
    const row = document.createElement("div");
    row.textContent = `${issue.path}：${issue.message}`;
    el.append(row);
  }
}

/** 解析 JSON 文本并同步进共享草稿（不落库）；返回是否合法。 */
function parseConfigIntoDraft(formatText: boolean): boolean {
  const parsed = parseConfigText(configJsonText);
  if (!parsed.ok || !parsed.config) {
    configIssues = parsed.issues;
    renderConfigErrorDom();
    return false;
  }
  if (parsed.legacy && parsed.snapshot) draft.loadSnapshot(parsed.snapshot);
  else draft.loadConfig(parsed.config);
  configIssues = [];
  if (formatText) configJsonText = formatConfigV2(draft.config());
  refreshDraftDirty();
  renderConfigErrorDom();
  return true;
}

async function commitDraft(message: string): Promise<boolean> {
  const current = config.snapshot();
  const previous = current.settings.preferences ?? defaultPreferences();
  const { settings, training } = draft.changes(current);
  if (crosshairCode.trim() && !crosshairPreview) throw new Error("请先修正准星代码");
  if (crosshairPreview) {
    const preset = crosshairPreview;
    if (![preset.inner, preset.outer, preset.dot].some(part => part.visible && part.opacity > 0))
      throw new Error("请至少保留一组可见的十字线或中心点");
    const invalid = validateCrosshair(preset);
    if (invalid.length) throw new Error(invalid[0].message);
    await store.crosshairs.put(preset);
    crosshairPresets = await store.crosshairs.list();
    if (!crosshairPresets.some(item => JSON.stringify(item) === JSON.stringify(preset))) throw new Error("准星存储不可用");
    settings.crosshairId = preset.id;
    draft.settings.crosshairId = preset.id;
  }
  const nextPrefs: Preferences = { ...previous, ...(settings.preferences ?? {}) };
  if (nextPrefs.spawnScript && !isBundledSpawnScript(nextPrefs.spawnScript)) {
    if (!localScript || localScript.name !== nextPrefs.spawnScript) {
      throw new Error(`本地脚本 ${nextPrefs.spawnScript} 未保存或名称不匹配，请重新选择并明确同意运行`);
    }
    const trusted = trustedLocalScript?.name === localScript.name
      && trustedLocalScript.hash === localScript.hash;
    if (!trusted) {
      if (!window.confirm(`即将运行本地脚本「${localScript.name}」（SHA-256 ${localScript.hash.slice(0, 16)}…）。确认在本机专用 Worker 中运行吗？`)) {
        throw new Error("未确认运行本地脚本，配置未保存");
      }
      trustedLocalScript = { name: localScript.name, hash: localScript.hash };
    }
  }
  const paramsIssue = spawnParamsIssue(nextPrefs.spawnParams);
  if (paramsIssue) throw new Error(`spawnParams：${paramsIssue}`);
  await restoring?.catch(() => {});
  if (nextPrefs.mode === "music" && musicError) throw new Error(musicError);
  if (nextPrefs.mode === "music" && nextPrefs.musicId && selection.id === nextPrefs.musicId
      && music.durationMs > 0 && !music.beatsMs.length) {
    throw new Error("没有可用鼓点，请换歌或先将生成策略切回普通模式");
  }
  const musicChanged = nextPrefs.musicId !== previous.musicId || nextPrefs.musicName !== previous.musicName;
  const imageChanged = nextPrefs.imageId !== previous.imageId;
  if (musicChanged || imageChanged) {
    music.stopPreview();
    const signal = selection.signal;
    if (imageChanged) await pendingMedia.persist(assetStore, nextPrefs.imageId);
    if (musicChanged && nextPrefs.musicId) {
      if (selection.id === nextPrefs.musicId && music.durationMs > 0) {
        await selection.persist();
        settings.preferences = { ...(settings.preferences ?? {}), musicName: selection.name } as Preferences;
        draft.preferences.musicName = selection.name;
        const ref = parseMusicRef(nextPrefs.musicId);
        await writeBeatmap(ref?.source === "library" ? ref.id : null);
      } else if (!parseMusicRef(nextPrefs.musicId)) {
        throw new Error("请重新选择音乐");
      }
    }
    signal.throwIfAborted();
    if (conflict || config.snapshot() !== current) throw new Error("配置已更新，请确认后重试");
  }
  const crosshairId = settings.crosshairId ?? current.settings.crosshairId;
  if (crosshairId && !crosshairPresets.some(c => c.id === crosshairId) && crosshairId !== defaultCrosshair().id) {
    throw new Error("本机缺少该准星预设，请重新选择");
  }
  if ((settings.sensitivity !== undefined && settings.sensitivity !== current.settings.sensitivity)
      || (settings.dpi !== undefined && settings.dpi !== current.settings.dpi)) {
    settings.calibration = null;
  }
  const issues = await config.saveSection(settings, training);
  if (issues.length) throw new Error((musicChanged ? "已入库，未选用。重试保存即可。" : "") + `${issues[0]!.path}：${issues[0]!.message}`);
  const saved = config.snapshot().settings;
  const savedPrefs = saved.preferences ?? previous;
  if (imageChanged) {
    media.dispose();
    if (savedPrefs.imageId) {
      media = pendingMedia;
      pendingMedia = new TrainingMedia();
    }
    if (/^image_[0-9a-f-]{36}$/.test(previous.imageId)) await assetStore?.remove(previous.imageId);
  }
  if (savedPrefs.rawInput && !saved.calibration) rawInputDenied = false;
  if (musicChanged && selection.id !== savedPrefs.musicId) restoreSelection(savedPrefs, true);
  beginSection(section);
  settingsMessage = message;
  return true;
}

async function saveSection() {
  await commitDraft("设置已保存，当前草稿已生效");
}

async function applyConfigFromEditor(): Promise<void> {
  configIssues = [];
  if (!parseConfigIntoDraft(false)) {
    const first = configIssues[0];
    throw new Error(first ? `${first.path}：${first.message}` : "配置校验未通过");
  }
  const cfg = draft.config();
  const issues: ValidationIssue[] = [];
  if (cfg.crosshair.preset !== "default"
      && cfg.crosshair.preset !== defaultCrosshair().id
      && !crosshairPresets.some((preset) => preset.id === cfg.crosshair.preset)) {
    issues.push({ path: "crosshair.preset", message: "本机不存在该准星预设" });
  }
  if (cfg.spawn.script && !isBundledSpawnScript(cfg.spawn.script)) {
    const record = await store.localScript.load();
    localScript = record;
    if (!record || record.name !== cfg.spawn.script) {
      issues.push({ path: "spawn.script", message: "配置引用的本地脚本未保存或名称不匹配；请手动选择并同意运行" });
    } else {
      const confirmed = window.confirm(`配置引用了本地脚本「${record.name}」（SHA-256 ${record.hash.slice(0, 16)}…）。确认在本机专用 Worker 中运行并应用该配置吗？`);
      if (!confirmed) {
        issues.push({ path: "spawn.script", message: "未确认运行本地脚本，配置未应用" });
      } else {
        trustedLocalScript = { name: record.name, hash: record.hash };
      }
    }
  }
  if (issues.length > 0) {
    configIssues = issues;
    throw new Error(`${issues[0]!.path}：${issues[0]!.message}`);
  }
  await commitDraft("配置已应用，已保存");
  configImportName = "";
  configImportLegacy = false;
  configIssues = [];
}

function formatConfigEditor(): void {
  try {
    const raw = JSON.parse(configJsonText) as unknown;
    configJsonText = JSON.stringify(raw, null, 2);
  } catch {
    configIssues = [{ path: "$", message: "不是合法 JSON" }];
    renderConfigErrorDom();
    paint("settings");
    return;
  }
  parseConfigIntoDraft(false);
  renderConfigErrorDom();
  paint("settings");
}

function downloadTextFile(text: string, name: string, mime = "application/json"): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function exportDraftConfig(): void {
  if (section === SEC.config && !parseConfigIntoDraft(false)) {
    settingsMessage = "配置校验未通过，未导出";
    return;
  }
  const text = formatConfigV2(draft.config());
  const parsed = parseConfigText(text);
  if (!parsed.ok) {
    configIssues = parsed.issues;
    renderConfigErrorDom();
    settingsMessage = "配置校验未通过，未导出";
    paint("settings");
    return;
  }
  downloadTextFile(text, CONFIG_FILE_NAME);
  settingsMessage = "已导出当前配置草稿（v2），不含本地脚本源码";
  paint("settings");
}

function importConfigPreview(file: ConfigFileLike): Promise<void> {
  return (async () => {
    let text: string;
    try {
      text = await file.text();
    } catch (error) {
      log.error("config.read_failed", { file: file.name, error: errorText(error) });
      settingsMessage = "读取配置文件失败，请重试";
      paint("settings");
      return;
    }
    const parsed = parseConfigText(text);
    if (!parsed.ok || !parsed.config) {
      configIssues = parsed.issues;
      configImportName = "";
      renderConfigErrorDom();
      settingsMessage = "导入预览失败：配置未通过校验，当前草稿保持不变";
      paint("settings");
      return;
    }
    if (parsed.legacy && parsed.snapshot) draft.loadSnapshot(parsed.snapshot);
    else draft.loadConfig(parsed.config);
    configJsonText = formatConfigV2(draft.config());
    configImportName = file.name;
    configImportLegacy = !!parsed.legacy;
    configIssues = [];
    refreshDraftDirty();
    settingsMessage = parsed.legacy
      ? "已载入旧版配置预览并迁移为 v2，尚未应用；点击「应用配置」后生效"
      : "已载入配置预览，尚未应用；点击「应用配置」后生效";
    paint("settings");
  })();
}

async function importLocalScriptFile(file: ConfigFileLike): Promise<void> {
  if (file.size > 64 * 1024) throw new Error("脚本源码超过 64 KiB 上限");
  const source = await file.text();
  const bytes = new TextEncoder().encode(source).byteLength;
  if (bytes > 64 * 1024) throw new Error("脚本源码超过 64 KiB 上限");
  const issue = spawnScriptIssue(file.name);
  if (issue) throw new Error(issue);
  const confirmed = window.confirm(
    `将在本机专用 Worker 中运行本地 Lua 脚本「${file.name}」（不上传，不加载网络资源）。确认保存源码并同意运行？`,
  );
  if (!confirmed) {
    settingsMessage = "已取消本地脚本导入";
    paint("settings");
    return;
  }
  const hash = await sha256Hex(new TextEncoder().encode(source).buffer as ArrayBuffer);
  const record: LocalScriptRecord = {
    schemaVersion: 1,
    name: file.name,
    source,
    bytes,
    hash,
    consentedAt: new Date().toISOString(),
  };
  await store.localScript.save(record);
  localScript = record;
  trustedLocalScript = { name: record.name, hash: record.hash };
  draft.preferences.spawnScript = file.name;
  draft.preferences.spawnParams = {};
  draft.dirty = true;
  configImportName = "";
  syncConfigText();
  settingsMessage = "已保存本地脚本并同意运行；保存设置或应用后生效";
  paint("settings");
}

async function removeLocalScript(): Promise<void> {
  if (!localScript) return;
  if (!window.confirm(`移除本地脚本「${localScript.name}」源码？引用它的配置将无法运行。`)) return;
  const name = localScript.name;
  await store.localScript.save(null);
  localScript = null;
  if (trustedLocalScript?.name === name) trustedLocalScript = null;
  if (draft.preferences.spawnScript === name) draft.preferences.spawnScript = null;
  draft.dirty = true;
  syncConfigText();
  settingsMessage = "已移除本地脚本，保存设置后生效";
  paint("settings");
}

interface ConfigFileLike {
  name: string;
  size: number;
  text(): Promise<string>;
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

function updateMusicView() {
  if (router.current() === "settings" && section === SEC.music) paint("settings");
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
  if (section !== SEC.music) {
    selectSection(SEC.music);
    if (router.current() === "settings") paint("settings");
    return;
  }
  beforeMusic ??= { musicId: draft.preferences.musicId, musicName: draft.preferences.musicName, dirty: draft.dirty };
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
      syncConfigText();
      refreshDraftDirty();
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
  closeLibrary();
  restoreSelection(draft.preferences);
  syncConfigText();
  refreshDraftDirty();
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
  refreshDraftDirty();
  syncConfigText();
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
  /* 清空或越界的数值先不写入草稿，避免隐藏字段污染保存。 */
  if ((key === "trailLengthPx" || key === "trailLengthMs" || key === "echoBoostDb" || key === "echoBoostMs"
      || key === "rounds" || key === "durationSec" || key === "radiusPx" || key === "sensitivity")
    && !(el instanceof HTMLInputElement && value !== "" && el.validity.valid)) return;
  const { settings: s, preferences: p, training: t } = draft;
  draft.dirty = true;
  settingsMessage = "";
  setHud("settings", "有未保存的修改");
  switch (key) {
    case "trainPreset": {
      const preset = PRESET_VALUES[value];
      if (preset) Object.assign(t, preset);
      else t.preset = "custom";
      syncConfigText();
      refreshDraftDirty();
      paint("settings");
      return;
    }
    case "durationMode":
      p.durationMode = value as typeof p.durationMode;
      syncConfigText();
      refreshDraftDirty();
      paint("settings");
      return;
    case "roundsInfinite":
      p.rounds = checked ? null : 1;
      syncConfigText();
      refreshDraftDirty();
      paint("settings");
      return;
    case "rounds":
      if (Number.isFinite(n)) p.rounds = Math.round(n);
      break;
    case "musicRepeat":
      p.musicRepeat = value as typeof p.musicRepeat;
      syncConfigText();
      refreshDraftDirty();
      paint("settings");
      return;
    case "spawnScript":
      p.spawnScript = value === "" ? null : value;
      syncConfigText();
      refreshDraftDirty();
      paint("settings");
      return;
    case "dpi": case "sensitivity": case "crosshairScale": s[key] = n; break;
    case "volume": s.audio.masterVolume = n; break;
    case "hitVolume": s.audio.hitVolume = n; break;
    case "muted": s.audio.muted = checked; break;
    case "hitMuted": s.audio.hitMuted = checked; break;
    case "musicMuted": s.audio.musicMuted = checked; break;
    case "invertY": s.invertY = checked; break;
    case "logSampleHz":
      if (value === "0" || value === "60" || value === "120") s.logSampleHz = Number(value) as 0 | 60 | 120;
      break;
    case "hitSoundPackId": s.hitSoundPackId = value; drawSample(); break;
    case "crosshairId":
      s.crosshairId = value;
      crosshairPreview = null;
      crosshairCode = "";
      crosshairMessage = null;
      syncConfigText();
      refreshDraftDirty();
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
    case "echoBoostDb": case "echoBoostMs":
      if (Number.isFinite(n)) p[key] = Math.round(n);
      break;
    case "background": case "targetColor": p[key] = value; break;
    case "musicVolume": case "brightness": case "beatStep": case "intervalMs": case "leadMs":
    case "aliveMs": case "aliveLimit": p[key] = n; break;
    case "aliveMode":
      p.aliveMode = value as typeof p.aliveMode;
      paint("settings");
      return;
    case "durationSec":
      if (Number.isFinite(n)) t.durationSec = Math.round(n);
      break;
    case "areaW": case "areaH": t[key] = n/100; break;
    case "radiusPx": case "refreshDelayMs": t[key] = Math.round(n); break;
    case "mode": case "leadMode":
      if (key === "mode") p.mode = value as typeof p.mode;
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
  syncConfigText();
  refreshDraftDirty();
  if (section === SEC.appearance) paintCrosshairPreview();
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
        launchToken++;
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
    case "config-format":
      formatConfigEditor();
      return;
    case "config-revert":
      beginSection(SEC.config);
      settingsMessage = "已恢复当前已保存配置";
      paint("settings");
      return;
    case "config-restore-default":
      draft.reset();
      configImportName = "";
      configImportLegacy = false;
      syncConfigText();
      refreshDraftDirty();
      settingsMessage = "已载入默认配置草稿，应用后生效";
      paint("settings");
      return;
    case "config-import-pick":
      root.querySelector<HTMLInputElement>("[data-hook='config-import-file']")?.click();
      return;
    case "config-export-draft":
      exportDraftConfig();
      return;
    case "config-apply":
      void settingsTask(applyConfigFromEditor, "正在校验并应用配置…");
      return;
    case "script-pick-local":
      root.querySelector<HTMLInputElement>("[data-hook='local-script-file']")?.click();
      return;
    case "script-remove-local":
      void settingsTask(removeLocalScript, "正在移除本地脚本…");
      return;
    case "export-logs":
      void settingsTask(exportLogs, "正在检查并打包行为日志…");
      return;
    case "restore-section":
      draft.reset();
      configImportName = "";
      configImportLegacy = false;
      syncConfigText();
      refreshDraftDirty();
      settingsMessage = "已恢复当前分区默认值，保存后生效";
      paint("settings");
      return;
    case "save-section": {
      const invalid = root.querySelector<HTMLInputElement>("[data-field]:invalid");
      if (invalid) {
        settingsMessage = "请先修正标红的字段";
        setHud("settings", settingsMessage);
        invalid.reportValidity();
        return;
      }
      void settingsTask(saveSection, "正在保存…");
      return;
    }
    case "music-open": openLibrary(); return;
    case "music-cancel": cancelLibrary(); return;
    case "music-reload": beginSection(SEC.music); paint("settings"); return;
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
      syncConfigText();
      refreshDraftDirty();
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
  try {
    localScript = await store.localScript.load();
  } catch {
    localScript = null;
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
    if (silenceHits || (musicChange && muteMusic)) music.stopHitBoost();
    if (silenceHits) previewBus?.stop();
    if (musicChange && muteMusic) music.stopPreview();
    const changed = previous.preferences?.musicId !== settings.preferences?.musicId;
    const editing = router.current() === "settings" && section === SEC.music && (draft.dirty || musicLoading);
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
      if (section === index) return;
      selectSection(index);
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
    if (event.target instanceof HTMLTextAreaElement && event.target.dataset.hook === "config-json") {
      configJsonText = event.target.value;
      parseConfigIntoDraft(false);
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
    if (control instanceof HTMLInputElement && control.files?.length
        && control.dataset.hook === "config-import-file") {
      const file = control.files[0]!;
      control.value = "";
      void settingsTask(() => importConfigPreview(file), "正在读取配置预览…");
      return;
    }
    if (control instanceof HTMLInputElement && control.files?.length
        && control.dataset.hook === "local-script-file") {
      const file = control.files[0]!;
      control.value = "";
      void settingsTask(() => importLocalScriptFile(file), "正在读取本地脚本…");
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
    downloadTextFile(config.exportJson(), CONFIG_FILE_NAME);
  });
  document.getElementById("config-import")?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    section = SEC.config;
    if (router.current() !== "settings") {
      pendingHeaderImport = file;
      router.navigate("settings");
    } else {
      beginSection(SEC.config);
      void importConfigPreview(file);
    }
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
