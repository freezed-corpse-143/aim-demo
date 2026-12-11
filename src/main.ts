import type { Round, RoundStats, Settings, VNode } from "./model/types";
import { computeStats } from "./model/metrics";
import { createLocalStore } from "./store/local";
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
let settings: Settings | null = null;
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
  const s = settings;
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
        durationSec: p?.durationSec ?? 60,
        radiusPx: p?.radiusPx ?? 16,
        areaWPct: Math.round((p?.areaW ?? 0.6) * 100),
        areaHPct: Math.round((p?.areaH ?? 0.6) * 100),
        refreshDelayMs: p?.refreshDelayMs ?? 0,
        preset: (p?.preset ?? "standard") as SetupPreset,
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
        durationSec: p?.durationSec ?? 60,
        radiusPx: p?.radiusPx ?? 16,
        presetLabel: PRESET_LABEL[p?.preset ?? "standard"] ?? "自定义",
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
        sensitivity: s?.sensitivity ?? 0.42,
        dpi: s?.dpi ?? 800,
        invertY: s?.invertY ?? false,
        calibration: s?.calibration
          ? {
              pxPer360: s.calibration.pxPer360,
              cmPer360: s.calibration.cmPer360Estimate,
              spreadPct: s.calibration.quality.spreadPct,
            }
          : null,
        crosshairName: s?.crosshairId ?? "—",
        hitSoundPackName: s?.hitSoundPackId ?? "—",
        voicePackName: s?.voicePackId ?? null,
        volume: s?.audio.masterVolume ?? 0.8,
        muted: s?.audio.muted ?? false,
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

router.subscribe(paint);

root.addEventListener("click", (event) => {
  const el = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
  const action = el?.dataset.action;
  if (!action) return;

  switch (action) {
    case "start":
    case "resume":
    case "restart":
    case "replay":
      session.hits = 0;
      session.clicks = 0;
      router.navigate("playing");
      break;
    case "setup":
      router.navigate("setup");
      break;
    case "quit":
      router.navigate("home");
      break;
    default:
      // 训练参数、筛选、校准等控件尚未接控制器，保持页面状态不变。
      break;
  }
});

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const current = router.current();
  if (current === "playing") router.navigate("paused");
  else if (current === "paused") router.navigate("playing");
});

async function boot(): Promise<void> {
  settings = await store.settings.load();
  rounds = await store.rounds.list();
  router.start();
}

void boot();
