/**
 * 训练录制：从首次 playing 帧起录训练画布与当前音频输出，停止后生成 Blob。
 * 浏览器 API 全部可注入；模块顶层不访问 window。录像不落库，仅由调用方保留到结算页。
 */

export const MAX_RECORDING_MS = 300_000;

export const RECORDING_MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4",
] as const;

export type RecordingExtension = "webm" | "mp4";

export const RECORDING_NOTICES = {
  unsupported: "当前浏览器不支持训练录制，未能保存录像。",
  captureFailed: "无法捕获训练画面，未能保存录像。",
  failed: "录制失败，未能保存录像。",
  empty: "录制未产生有效数据，未能保存录像。",
  audioUnavailable: "未捕获到声音输出，已仅保存画面。",
  maxDuration: "已达到 5 分钟录制上限，已停止录制。",
} as const;

export interface RecordingAudioSource {
  /** 创建/复用录制输出节点并返回音轨；不支持时返回 null。 */
  createRecordingTrack(): MediaStreamTrack | null;
  /** 断开抽头并停止输出轨。 */
  stopRecordingCapture(): void;
}

export interface CaptureCanvas {
  captureStream?: (frameRate?: number) => MediaStream;
}

export interface RecorderLike {
  state?: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event?: unknown) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
  pause(): void;
  resume(): void;
}

export type RecorderCtor = new (stream: MediaStream, options?: MediaRecorderOptions) => RecorderLike;
export type MediaStreamCtor = new (tracks?: MediaStreamTrack[]) => MediaStream;

export interface RecordingDeps {
  MediaRecorder?: RecorderCtor;
  MediaStream?: MediaStreamCtor;
  isTypeSupported?: (mimeType: string) => boolean;
  setTimeout?: (callback: () => void, ms: number) => number;
  clearTimeout?: (id: number) => void;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  now?: () => number;
  dateNow?: () => Date;
}

export interface RecordingReady {
  status: "ready";
  blob: Blob;
  url: string;
  fileName: string;
  size: number;
  mimeType: string;
  durationMs: number;
  notice?: string;
}

export interface RecordingUnavailable {
  status: "unavailable";
  notice: string;
}

export type RecordingOutcome = RecordingReady | RecordingUnavailable;

export interface RecordingStartOptions {
  enabled: boolean;
  canvas: CaptureCanvas;
  audio?: RecordingAudioSource | null;
}

export interface RecordingController {
  /** 每个 play run 只接受一次；enabled=false 时不做任何事。 */
  start(options: RecordingStartOptions): void;
  pause(): void;
  resume(): void;
  /** 停止并返回结果；未开始返回 null，已自动停止时返回同一结果。 */
  stop(): Promise<RecordingOutcome | null>;
  /** 丢弃进行中的录制（不触碰已完成结果）。 */
  discardActive(): void;
  /** 释放已完成结果及其 Blob URL。 */
  clearResult(): void;
  discard(): void;
  current(): RecordingOutcome | null;
  isActive(): boolean;
}

interface ResolvedDeps {
  MediaRecorder?: RecorderCtor;
  MediaStream?: MediaStreamCtor;
  isTypeSupported?: (mimeType: string) => boolean;
  setTimeout: (callback: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  now: () => number;
  dateNow: () => Date;
}

const pad = (value: number, width = 2): string => String(value).padStart(width, "0");

export function recordingFileName(date: Date, extension: RecordingExtension = "webm"): string {
  return `aim-recording-${pad(date.getFullYear(), 4)}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.${extension}`;
}

export function formatRecordingSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRecordingDuration(ms: number): string {
  const total = !Number.isFinite(ms) || ms <= 0 ? 0 : Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

/** 按候选顺序选择首个受支持的录制格式；无候选时回退浏览器默认（按 webm 命名）。 */
export function pickRecordingMime(
  isTypeSupported?: (mimeType: string) => boolean,
): { mimeType: string; extension: RecordingExtension } {
  if (typeof isTypeSupported === "function") {
    for (const mime of RECORDING_MIME_CANDIDATES) {
      let supported = false;
      try {
        supported = isTypeSupported(mime);
      } catch {
        supported = false;
      }
      if (supported) return { mimeType: mime, extension: mime === "video/mp4" ? "mp4" : "webm" };
    }
    return { mimeType: "", extension: "webm" };
  }
  return { mimeType: RECORDING_MIME_CANDIDATES[0], extension: "webm" };
}

function defaultDeps(): ResolvedDeps {
  const g = globalThis as unknown as {
    MediaRecorder?: RecorderCtor & { isTypeSupported?: (mime: string) => boolean };
    MediaStream?: MediaStreamCtor;
    URL?: { createObjectURL?: (blob: Blob) => string; revokeObjectURL?: (url: string) => void };
    performance?: { now?: () => number };
  };
  const recorder = typeof g.MediaRecorder === "function" ? g.MediaRecorder : undefined;
  return {
    MediaRecorder: recorder,
    MediaStream: typeof g.MediaStream === "function" ? g.MediaStream : undefined,
    isTypeSupported: recorder && typeof recorder.isTypeSupported === "function"
      ? (mime) => recorder.isTypeSupported!(mime)
      : undefined,
    setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms) as unknown as number,
    clearTimeout: (id) => globalThis.clearTimeout(id),
    createObjectURL: (blob) => {
      if (typeof g.URL?.createObjectURL !== "function") throw new Error("createObjectURL 不可用");
      return g.URL.createObjectURL(blob);
    },
    revokeObjectURL: (url) => {
      g.URL?.revokeObjectURL?.(url);
    },
    now: () => (typeof g.performance?.now === "function" ? g.performance.now() : Date.now()),
    dateNow: () => new Date(),
  };
}

function resolveDeps(deps: RecordingDeps): ResolvedDeps {
  const base = defaultDeps();
  const isTypeSupported = deps.isTypeSupported ?? base.isTypeSupported;
  return {
    MediaRecorder: deps.MediaRecorder ?? base.MediaRecorder,
    MediaStream: deps.MediaStream ?? base.MediaStream,
    isTypeSupported,
    setTimeout: deps.setTimeout ?? base.setTimeout,
    clearTimeout: deps.clearTimeout ?? base.clearTimeout,
    createObjectURL: deps.createObjectURL ?? base.createObjectURL,
    revokeObjectURL: deps.revokeObjectURL ?? base.revokeObjectURL,
    now: deps.now ?? base.now,
    dateNow: deps.dateNow ?? base.dateNow,
  };
}

type Phase = "idle" | "recording" | "paused" | "stopping" | "done";

function tracksOf(stream: MediaStream, kind: "video" | "audio"): MediaStreamTrack[] {
  try {
    const tracks = kind === "video" ? stream.getVideoTracks() : stream.getAudioTracks();
    return Array.isArray(tracks) ? tracks : [];
  } catch {
    return [];
  }
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  let tracks: MediaStreamTrack[] = [];
  try {
    tracks = stream.getTracks();
  } catch {
    tracks = [];
  }
  for (const track of tracks) {
    try {
      track.stop();
    } catch {
      // 轨道已停止。
    }
  }
}

export function createRecordingController(deps: RecordingDeps = {}): RecordingController {
  const d = resolveDeps(deps);
  let phase: Phase = "idle";
  let generation = 0;
  let startedForRun = false;
  let finalized = false;
  let recorder: RecorderLike | null = null;
  let activeAudio: RecordingAudioSource | null = null;
  let activeStream: MediaStream | null = null;
  let chunks: Blob[] = [];
  let errorNotice: string | null = null;
  let audioNotice: string | null = null;
  let maxReached = false;
  let startedAt = 0;
  let pausedAt: number | null = null;
  let pausedTotal = 0;
  let maxTimer: number | null = null;
  let stopPromise: Promise<RecordingOutcome | null> | null = null;
  let deferred: { promise: Promise<RecordingOutcome | null>; resolve: (value: RecordingOutcome | null) => void } | null = null;
  let result: RecordingOutcome | null = null;
  let selectedMime = "";
  let extension: RecordingExtension = "webm";

  function elapsed(): number {
    const end = pausedAt ?? d.now();
    return Math.max(0, Math.min(MAX_RECORDING_MS, end - startedAt - pausedTotal));
  }

  function clearMaxTimer(): void {
    if (maxTimer === null) return;
    d.clearTimeout(maxTimer);
    maxTimer = null;
  }

  function releaseAudio(): void {
    const source = activeAudio;
    activeAudio = null;
    if (!source) return;
    try {
      source.stopRecordingCapture();
    } catch {
      // 释放失败不影响录像收尾。
    }
  }

  function cleanupResources(): void {
    clearMaxTimer();
    stopStreamTracks(activeStream);
    activeStream = null;
    releaseAudio();
    const rec = recorder;
    recorder = null;
    if (rec) {
      rec.ondataavailable = null;
      rec.onstop = null;
      rec.onerror = null;
    }
  }

  function unavailable(notice: string): RecordingOutcome {
    return { status: "unavailable", notice };
  }

  function buildOutcome(): RecordingOutcome {
    if (errorNotice) return unavailable(errorNotice);
    const valid = chunks.filter((chunk) => chunk && chunk.size > 0);
    chunks = [];
    if (!valid.length) return unavailable(RECORDING_NOTICES.empty);
    const mimeType = valid[0]?.type || selectedMime || "video/webm";
    let blob: Blob;
    try {
      blob = new Blob(valid, { type: mimeType });
    } catch {
      return unavailable(RECORDING_NOTICES.failed);
    }
    if (!(blob.size > 0)) return unavailable(RECORDING_NOTICES.empty);
    let url: string;
    try {
      url = d.createObjectURL(blob);
    } catch {
      return unavailable(RECORDING_NOTICES.failed);
    }
    const notices: string[] = [];
    if (audioNotice) notices.push(audioNotice);
    if (maxReached) notices.push(RECORDING_NOTICES.maxDuration);
    return {
      status: "ready",
      blob,
      url,
      fileName: recordingFileName(d.dateNow(), extension),
      size: blob.size,
      mimeType,
      durationMs: Math.round(elapsed()),
      ...(notices.length ? { notice: notices.join(" ") } : {}),
    };
  }

  /** 幂等地结束当前录制并写入结果。 */
  function finish(gen: number): RecordingOutcome | null {
    if (gen !== generation) return null;
    if (finalized) return result;
    finalized = true;
    cleanupResources();
    const outcome = buildOutcome();
    phase = "done";
    result = outcome;
    return outcome;
  }

  function resolveOutcome(gen: number): void {
    if (gen !== generation) return;
    const outcome = finish(gen);
    if (!outcome) return;
    const pending = deferred;
    deferred = null;
    stopPromise = Promise.resolve(outcome);
    pending?.resolve(outcome);
  }

  function failStart(notice: string): void {
    cleanupResources();
    result = unavailable(notice);
    phase = "done";
    stopPromise = Promise.resolve(result);
  }

  function scheduleMax(): void {
    clearMaxTimer();
    const remaining = MAX_RECORDING_MS - elapsed();
    if (remaining <= 0) {
      maxTimer = d.setTimeout(() => {
        maxTimer = null;
        onMax();
      }, 0);
      return;
    }
    maxTimer = d.setTimeout(() => {
      maxTimer = null;
      onMax();
    }, remaining);
  }

  function onMax(): void {
    if (phase !== "recording" && phase !== "paused") return;
    maxReached = true;
    void beginStop();
  }

  function beginStop(): Promise<RecordingOutcome | null> {
    if (phase === "done") return Promise.resolve(result);
    if (stopPromise) return stopPromise;
    if (phase !== "recording" && phase !== "paused") return Promise.resolve(null);
    const gen = generation;
    phase = "stopping";
    clearMaxTimer();
    const rec = recorder;
    if (!rec) {
      const outcome = finish(gen);
      stopPromise = Promise.resolve(outcome ?? result);
      return stopPromise;
    }
    const pending = Promise.withResolvers<RecordingOutcome | null>();
    deferred = pending;
    stopPromise = pending.promise;
    try {
      rec.stop();
    } catch {
      errorNotice = RECORDING_NOTICES.failed;
      resolveOutcome(gen);
    }
    return pending.promise;
  }

  function start(options: RecordingStartOptions): void {
    if (!options.enabled) return;
    if (startedForRun || phase !== "idle" || result !== null) return;
    startedForRun = true;
    const gen = ++generation;
    finalized = false;
    chunks = [];
    errorNotice = null;
    audioNotice = null;
    maxReached = false;
    pausedAt = null;
    pausedTotal = 0;
    selectedMime = "";
    extension = "webm";

    const Ctor = d.MediaRecorder;
    const canvas = options.canvas;
    if (typeof Ctor !== "function") {
      failStart(RECORDING_NOTICES.unsupported);
      return;
    }
    if (typeof canvas.captureStream !== "function") {
      failStart(RECORDING_NOTICES.captureFailed);
      return;
    }
    let videoStream: MediaStream;
    try {
      videoStream = canvas.captureStream(60);
    } catch {
      failStart(RECORDING_NOTICES.captureFailed);
      return;
    }
    const videoTracks = tracksOf(videoStream, "video");
    if (!videoTracks.length) {
      stopStreamTracks(videoStream);
      failStart(RECORDING_NOTICES.captureFailed);
      return;
    }

    const source = options.audio ?? null;
    let audioTrack: MediaStreamTrack | null = null;
    if (source) {
      try {
        audioTrack = source.createRecordingTrack();
      } catch {
        audioTrack = null;
      }
    }
    if (!audioTrack) audioNotice = RECORDING_NOTICES.audioUnavailable;

    let stream: MediaStream = videoStream;
    if (audioTrack && d.MediaStream) {
      try {
        stream = new d.MediaStream([videoTracks[0]!, audioTrack]);
      } catch {
        stream = videoStream;
        audioNotice = RECORDING_NOTICES.audioUnavailable;
      }
    } else if (audioTrack) {
      audioNotice = RECORDING_NOTICES.audioUnavailable;
    }
    if (stream === videoStream) {
      if (source) {
        try {
          source.stopRecordingCapture();
        } catch {
          // 已释放。
        }
      }
      activeAudio = null;
    } else {
      activeAudio = source;
    }
    activeStream = stream;

    const picked = pickRecordingMime(d.isTypeSupported);
    selectedMime = picked.mimeType;
    extension = picked.extension;
    let rec: RecorderLike;
    try {
      rec = picked.mimeType ? new Ctor(stream, { mimeType: picked.mimeType }) : new Ctor(stream);
    } catch {
      try {
        rec = new Ctor(stream);
        selectedMime = "";
        extension = "webm";
      } catch {
        failStart(RECORDING_NOTICES.unsupported);
        return;
      }
    }
    recorder = rec;
    rec.ondataavailable = (event) => {
      if (gen !== generation) return;
      const data = event?.data;
      if (data && typeof data.size === "number" && data.size > 0) chunks.push(data);
    };
    rec.onstop = () => {
      if (gen !== generation || phase !== "stopping") return;
      resolveOutcome(gen);
    };
    rec.onerror = () => {
      if (gen !== generation || phase === "done") return;
      errorNotice = RECORDING_NOTICES.failed;
      try {
        rec.stop();
      } catch {
        // 录制器可能已自行停止。
      }
      resolveOutcome(gen);
    };
    try {
      rec.start();
    } catch {
      cleanupResources();
      result = unavailable(RECORDING_NOTICES.failed);
      phase = "done";
      stopPromise = Promise.resolve(result);
      return;
    }
    startedAt = d.now();
    phase = "recording";
    scheduleMax();
  }

  function pause(): void {
    if (phase !== "recording" || !recorder) return;
    try {
      recorder.pause();
    } catch {
      return;
    }
    phase = "paused";
    pausedAt = d.now();
    clearMaxTimer();
  }

  function resume(): void {
    if (phase !== "paused" || !recorder) return;
    try {
      recorder.resume();
    } catch {
      return;
    }
    if (pausedAt !== null) pausedTotal += Math.max(0, d.now() - pausedAt);
    pausedAt = null;
    phase = "recording";
    scheduleMax();
  }

  function discardActive(): void {
    generation++;
    clearMaxTimer();
    const rec = recorder;
    const stream = activeStream;
    const audio = activeAudio;
    recorder = null;
    activeStream = null;
    activeAudio = null;
    if (rec) {
      rec.ondataavailable = null;
      rec.onstop = null;
      rec.onerror = null;
      try {
        rec.stop();
      } catch {
        // 已停止或尚未开始：忽略。
      }
    }
    stopStreamTracks(stream);
    if (audio) {
      try {
        audio.stopRecordingCapture();
      } catch {
        // 已释放。
      }
    }
    chunks = [];
    errorNotice = null;
    audioNotice = null;
    maxReached = false;
    startedAt = 0;
    pausedAt = null;
    pausedTotal = 0;
    finalized = false;
    if (deferred) {
      const pending = deferred;
      deferred = null;
      pending.resolve(null);
    }
    stopPromise = null;
    if (result === null) {
      phase = "idle";
      startedForRun = false;
    }
  }

  function clearResult(): void {
    if (result?.status === "ready") {
      try {
        d.revokeObjectURL(result.url);
      } catch {
        // 释放失败不阻断生命周期。
      }
    }
    result = null;
    if (phase === "done" || phase === "idle") {
      phase = "idle";
      startedForRun = false;
      stopPromise = null;
      finalized = false;
    }
  }

  function discard(): void {
    discardActive();
    clearResult();
  }

  return {
    start,
    pause,
    resume,
    stop: beginStop,
    discardActive,
    clearResult,
    discard,
    current: () => result,
    isActive: () => phase === "recording" || phase === "paused" || phase === "stopping",
  };
}
