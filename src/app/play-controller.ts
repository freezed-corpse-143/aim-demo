import type {
  DurationMode,
  Logger,
  LuaScriptRunner,
  MusicRepeat,
  MusicTrack,
  Preferences,
  RoundParams,
  SessionConfig,
  SessionResult,
  Settings,
} from "../model/types";
import { errorText } from "./logger";
import {
  playlistRotation,
  playlistStartOrder,
  shouldContinue,
  startListIndex,
  usesListRotation,
} from "./play-policy";
import {
  accumulateRunTotals,
  createRunTotals,
  type RoundResultManager,
  type RunTotals,
} from "./round-results";

export interface TrackRef {
  musicId: string;
  musicName: string;
}

export interface PreparedRound {
  session: SessionConfig;
  musicGain: number;
  musicMuted: boolean;
}

export type RoundPrepare =
  | { ok: true; value: PreparedRound }
  | { ok: false; message: string };

export interface PlayRun {
  runId: string;
  durationMode: DurationMode;
  rounds: number | null;
  repeat: MusicRepeat;
  /** 会话级冻结设置/训练参数；连续各轮不随外部设置变化。 */
  savedSettings: Settings;
  savedTraining: RoundParams;
  completedRounds: number;
  baseMs: number;
  musicId: string;
  musicName: string;
  tracks: MusicTrack[];
  trackIndex: number;
  savedPrefs: Preferences;
  totals: RunTotals;
}

export interface PlaySnapshot {
  settings: Settings;
  training: RoundParams;
  preferences: Preferences;
}

export interface PrepareRoundInput {
  canvas: HTMLCanvasElement;
  track: TrackRef;
  baseMs: number;
  countdownMs: number;
  runId: string;
  snapshot: { settings: Settings; training: RoundParams };
}

export interface LaunchRoundInput {
  canvas: HTMLCanvasElement;
  prepared: PreparedRound;
  run: PlayRun;
  baseMs: number;
  reuseView: boolean;
  /** 当前 launch token、run、epoch 与路由仍有效。 */
  isCurrent: () => boolean;
  onEnd: (result: SessionResult, sessionConfig: SessionConfig, startedAt: string) => void;
}

export interface DisposePlayInput {
  run: PlayRun | null;
  restorePrefs: Preferences;
  needsRestore: boolean;
}

export interface PlayControllerDeps {
  results: RoundResultManager;
  log: Logger;
  readSnapshot: () => PlaySnapshot;
  restorePreferences: (run: PlayRun | null) => Preferences;
  getCanvas: () => HTMLCanvasElement | null;
  isPlayingRoute: () => boolean;
  prepareRound: (input: PrepareRoundInput) => RoundPrepare;
  launchRound: (input: LaunchRoundInput) => Promise<boolean>;
  listTracks: () => Promise<MusicTrack[]>;
  loadTrack: (track: MusicTrack) => Promise<boolean>;
  waitForRestore: () => Promise<void> | null;
  stopRecording: () => Promise<unknown>;
  cleanup: (input: DisposePlayInput) => void;
  requiresMusic: () => boolean;
  clearLogExportInfo: () => void;
  onStartError: (input: { kind: "list-empty" | "prepare"; message: string }) => void;
  onFinish: () => void;
  newRunId?: () => string;
  /** 暂停页重开：调用当前会话的异步 restart()（脚本会重建运行器）。 */
  restartActiveSession?: () => Promise<void>;
  /** 会话已进入重开 idle 后，切换回 playing 展示并重置视图/音频接线。 */
  presentRestart?: () => void;
}

export interface RecreateScriptInput {
  /** 初始选择时的脚本名（内置精确文件名或本地文件名），不是运行器的裸 id。 */
  requestedScript: string;
  session: SessionConfig;
  startScript: (config: SessionConfig) => Promise<
    | { ok: true; runner: LuaScriptRunner }
    | { ok: false; message: string }
  >;
  isCurrent: () => boolean;
}

/** 为会话异步 restart 重建同一脚本/参数/种子；过期后释放迟到运行器并返回错误。 */
export async function recreateScriptForRound(
  input: RecreateScriptInput,
): Promise<{ runner?: LuaScriptRunner; error?: string }> {
  const started = await input.startScript({ ...input.session, scriptId: input.requestedScript });
  if (!started.ok) return { error: started.message };
  if (!input.isCurrent()) {
    started.runner.dispose();
    return { error: "训练已取消，已忽略脚本重建" };
  }
  return { runner: started.runner };
}

/**
 * 连续训练控制器：独占 run/token/transition/列表轮换/累计与结束编排。
 * 具体 DOM、音频、会话创建、脚本加载与播放路由由 main 的注入回调完成。
 */
export class PlayController {
  private runState: PlayRun | null = null;
  private epoch = 0;
  private transitioning = false;
  private launchToken = 0;
  private deferRestore = false;
  private restartInFlight = false;
  private restartToken = 0;

  constructor(private readonly deps: PlayControllerDeps) {}

  currentRun(): PlayRun | null {
    return this.runState;
  }

  isTransitioning(): boolean {
    return this.transitioning;
  }

  markDeferredRestore(): void {
    this.deferRestore = true;
  }

  /** 创建下一局的独立运行快照；不启动会话。 */
  private createRun(): PlayRun {
    const snapshot = this.deps.readSnapshot();
    const prefs = snapshot.preferences;
    const id = this.deps.newRunId?.() ?? crypto.randomUUID();
    this.deps.results.clearFinal();
    return {
      runId: id,
      durationMode: prefs.durationMode ?? "fixed",
      rounds: prefs.rounds === undefined ? 1 : prefs.rounds,
      repeat: prefs.musicRepeat ?? "single",
      savedSettings: structuredClone(snapshot.settings),
      savedTraining: structuredClone(snapshot.training),
      completedRounds: 0,
      baseMs: 0,
      musicId: prefs.musicId,
      musicName: prefs.musicName,
      tracks: [],
      trackIndex: -1,
      savedPrefs: structuredClone(prefs),
      totals: createRunTotals(),
    };
  }

  private isCurrentRun(run: PlayRun): boolean {
    return this.runState === run;
  }

  private async launchPrepared(
    canvas: HTMLCanvasElement,
    prepared: PreparedRound,
    run: PlayRun,
    baseMs: number,
    reuseView: boolean,
  ): Promise<boolean> {
    const token = ++this.launchToken;
    const epoch = this.epoch;
    if (prepared.session.scriptId) this.transitioning = true;
    const launched = await this.deps.launchRound({
      canvas,
      prepared,
      run,
      baseMs,
      reuseView,
      isCurrent: () => this.launchToken === token && this.epoch === epoch
        && this.runState === run && this.deps.isPlayingRoute(),
      onEnd: (result, sessionConfig, startedAt) => {
        void this.handleRoundEnd(result, sessionConfig, startedAt, run, baseMs);
      },
    });
    if (launched && this.isCurrentRun(run) && this.launchToken === token && this.epoch === epoch) {
      this.transitioning = false;
    }
    return launched;
  }

  async mount(canvas: HTMLCanvasElement): Promise<void> {
    if (!this.runState) this.runState = this.createRun();
    const run = this.runState;
    const pendingRestore = this.deps.waitForRestore();
    if (pendingRestore) {
      await pendingRestore.catch(() => {});
      if (!this.isCurrentRun(run) || !this.deps.isPlayingRoute() || !canvas.isConnected) return;
    }
    const countdownMs = run.completedRounds === 0 ? 3000 : 0;
    if (usesListRotation(run.repeat) && run.trackIndex < 0) {
      this.transitioning = true;
      const first = await this.prepareListRound(run, canvas);
      if (!this.isCurrentRun(run)) return;
      if (first) {
        await this.launchPrepared(canvas, first, run, 0, false);
      } else {
        this.dispose();
        this.deps.onStartError({
          kind: "list-empty",
          message: "本机音乐库为空或没有可用曲目，无法开始列表循环。",
        });
      }
      return;
    }
    const prepared = this.deps.prepareRound({
      canvas,
      track: { musicId: run.musicId, musicName: run.musicName },
      baseMs: run.baseMs,
      countdownMs,
      runId: run.runId,
      snapshot: { settings: run.savedSettings, training: run.savedTraining },
    });
    if (!prepared.ok) {
      if (this.isCurrentRun(run)) this.dispose();
      this.deps.onStartError({
        kind: "prepare",
        message: prepared.message,
      });
      return;
    }
    await this.launchPrepared(canvas, prepared.value, run, run.baseMs, false);
  }

  private async prepareListRound(run: PlayRun, canvas: HTMLCanvasElement): Promise<PreparedRound | null> {
    const initial = run.trackIndex < 0;
    if (initial) {
      try {
        const tracks = await this.deps.listTracks();
        if (!this.isCurrentRun(run)) return null;
        run.tracks = tracks;
      } catch (error) {
        if (this.isCurrentRun(run)) this.deps.log.warn("play.library_list_failed", { error: errorText(error) });
        return null;
      }
    }
    const order = initial
      ? playlistStartOrder(startListIndex(run.tracks, run.musicId), run.tracks.length)
      : playlistRotation(run.trackIndex, run.tracks.length);
    for (const idx of order) {
      const track = run.tracks[idx]!;
      const loaded = await this.deps.loadTrack(track);
      if (!this.isCurrentRun(run)) return null;
      if (!loaded) continue;
      const prepared = this.deps.prepareRound({
        canvas,
        track: { musicId: `library:${track.id}`, musicName: track.displayName },
        baseMs: 0,
        countdownMs: initial ? 3000 : 0,
        runId: run.runId,
        snapshot: { settings: run.savedSettings, training: run.savedTraining },
      });
      if (!prepared.ok) {
        this.deps.log.warn("play.list_track_unusable", { trackId: track.id, message: prepared.message });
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

  private async handleRoundEnd(
    result: SessionResult,
    sessionConfig: SessionConfig,
    startedAt: string,
    run: PlayRun,
    baseMs: number,
  ): Promise<void> {
    if (!this.isCurrentRun(run)) return;
    this.transitioning = true;
    this.deps.clearLogExportInfo();
    const completed = ++run.completedRounds;
    accumulateRunTotals(run.totals, result);
    const epoch = this.epoch;
    void this.deps.results.commit({
      runId: run.runId,
      result,
      session: sessionConfig,
      startedAt,
      isCurrent: () => this.isCurrentRun(run) && this.epoch === epoch,
    });
    if (!shouldContinue(run.rounds, completed)) {
      await this.finalize(run);
      return;
    }
    const canvas = this.deps.getCanvas();
    if (!canvas) {
      await this.finalize(run, "训练画布不可用，连续训练已结束。");
      return;
    }
    if (usesListRotation(run.repeat)) {
      const next = await this.prepareListRound(run, canvas);
      if (!this.isCurrentRun(run)) return;
      if (!next) {
        await this.finalize(run, "本机曲库中没有可用的下一首曲目，连续训练已结束。");
        return;
      }
      await this.launchPrepared(canvas, next, run, 0, true);
      return;
    }
    const nextBaseMs = baseMs + result.durationMs;
    const prepared = this.deps.prepareRound({
      canvas,
      track: { musicId: run.musicId, musicName: run.musicName },
      baseMs: nextBaseMs,
      countdownMs: 0,
      runId: run.runId,
      snapshot: { settings: run.savedSettings, training: run.savedTraining },
    });
    if (!prepared.ok) {
      await this.finalize(run, prepared.message);
      return;
    }
    run.baseMs = nextBaseMs;
    await this.launchPrepared(canvas, prepared.value, run, nextBaseMs, true);
  }

  private async finalize(run: PlayRun, notice?: string): Promise<void> {
    if (!this.isCurrentRun(run)) return;
    this.transitioning = true;
    const [result] = await Promise.all([this.deps.results.awaitPending(run.runId), this.deps.stopRecording()]);
    if (!this.isCurrentRun(run)) return;
    try {
      await this.deps.results.refresh();
      if (!this.isCurrentRun(run)) return;
    } catch (error) {
      this.deps.log.warn("round.refresh_failed", { error: errorText(error) });
      if (!this.isCurrentRun(run)) return;
    }
    const needsAwaitRestore = run.repeat === "list" || this.deferRestore;
    this.dispose();
    this.transitioning = true;
    const epochAfterDispose = this.epoch;
    if (needsAwaitRestore) await this.deps.waitForRestore()?.catch(() => {});
    if (this.epoch !== epochAfterDispose) return;
    this.deps.results.setFinal(run.totals, result, notice);
    this.deps.onFinish();
  }

  dispose(): void {
    const run = this.runState;
    const restorePrefs = this.deps.restorePreferences(run);
    const needsRestore = run?.repeat === "list" || this.deferRestore;
    this.launchToken++;
    this.epoch++;
    this.restartToken++;
    this.runState = null;
    this.transitioning = false;
    this.restartInFlight = false;
    this.deferRestore = false;
    if (run) this.deps.results.forgetPending(run.runId);
    this.deps.cleanup({ run, restorePrefs, needsRestore });
  }

  /** 暂停页「重开本局」：保留当前 run，调用会话 restart 并守卫异步/重叠/过期。 */
  async restartPaused(): Promise<boolean> {
    if (!this.runState || this.restartInFlight) return false;
    const run = this.runState;
    const epoch = this.epoch;
    const token = ++this.restartToken;
    this.restartInFlight = true;
    this.transitioning = true;
    let failed = false;
    try {
      const pending = this.deps.restartActiveSession?.();
      if (!pending) {
        failed = true;
      } else {
        this.deps.presentRestart?.();
        await pending;
      }
    } catch {
      // 会话自身把重建失败转为回退和 onScriptError；这里只负责收尾守卫状态。
      failed = true;
    } finally {
      if (token === this.restartToken) this.restartInFlight = false;
    }
    if (token !== this.restartToken || this.runState !== run || this.epoch !== epoch) return false;
    this.transitioning = false;
    return !failed && this.deps.isPlayingRoute();
  }
}

