import { describe, expect, it } from "vitest";
import type { RoundStats, VNode } from "../../src/model/types";
import { homeScreen } from "../../src/ui/screens/home";
import { pausedScreen } from "../../src/ui/screens/paused";
import { playingScreen } from "../../src/ui/screens/playing";
import { resultScreen } from "../../src/ui/screens/result";
import { settingsScreen } from "../../src/ui/screens/settings";
import { calibrationScreen } from "../../src/ui/screens/calibration";
import { setupScreen } from "../../src/ui/screens/setup";
import { statsScreen } from "../../src/ui/screens/stats";

const stats: RoundStats = {
  hits: 84,
  clicks: 97,
  empty: 13,
  accuracy: 0.866,
  rtAvg: 342,
  rtMin: 198,
  rtMax: 611,
  rtP90: 430,
};

const textOf = (node: VNode | string): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join(" ");

function expectText(node: VNode, required: string[]): string {
  const text = textOf(node);
  for (const item of required) expect(text).toContain(item);
  return text;
}

function expectScreen(root: VNode, name: string): void {
  expect(root.tag).toBe("section");
  expect(root.props?.["data-screen"]).toBe(name);
}

describe("screens", () => {
  it("home shows CTA, last params and recent runs", () => {
    const root = homeScreen({
      last: { durationSec: 60, radiusPx: 16, areaWPct: 60, areaHPct: 60, refreshDelayMs: 0 },
      recent: [
        { startedAtLabel: "12-11 20:31", accuracy: 0.866, rtAvg: 342 },
        { startedAtLabel: "12-11 20:12", accuracy: 0.854, rtAvg: 351 },
        { startedAtLabel: "12-10 21:03", accuracy: 0.832, rtAvg: 366 },
      ],
      storedRounds: 12,
    });

    expectScreen(root, "home");
    expectText(root, [
      "开始训练",
      "上次参数",
      "球半径 16 px",
      "区域 60% × 60%",
      "延迟 0 ms",
      "时长 60 s",
      "最近 3 局",
      "86.6%",
      "342 ms",
      "本地已存 12 局",
    ]);
  });

  it("setup exposes duration, radius, area, refresh, presets and start", () => {
    const root = setupScreen({
      durationSec: 60,
      radiusPx: 16,
      areaWPct: 60,
      areaHPct: 60,
      refreshDelayMs: 0,
      preset: "standard",
    });

    expectScreen(root, "setup");
    expectText(root, [
      "训练配置",
      "单局时长",
      "60 s",
      "30 s",
      "120 s",
      "球半径",
      "16 px",
      "生成区域",
      "60% × 60%",
      "刷新延迟",
      "0 ms",
      "难度预设",
      "休闲",
      "标准",
      "竞技",
      "开始训练",
      "恢复默认参数",
    ]);
  });

  it("playing shows HUD counters, timer and live accuracy", () => {
    const root = playingScreen({
      hits: 84,
      clicks: 97,
      accuracy: 0.866,
      timeLabel: "00:37",
      countdown: null,
    });

    expectScreen(root, "playing");
    expectText(root, ["命中 84", "点击 97", "准确率 86.6%", "00:37", "点击画面锁定指针", "Esc 暂停"]);
  });

  it("paused offers continue, restart, setup and quit", () => {
    const root = pausedScreen({ timeLabel: "00:37", hits: 84, clicks: 97 });

    expectScreen(root, "paused");
    expectText(root, [
      "已暂停",
      "计时已冻结：00:37 · 命中 84 · 点击 97",
      "继续",
      "重开本局",
      "调整参数",
      "退出本局",
      "退出将作废本局",
    ]);
  });

  it("result shows accuracy, counters, reaction times and actions", () => {
    const root = resultScreen({
      stats,
      durationSec: 60,
      radiusPx: 16,
      presetLabel: "标准难度",
      startedAtLabel: "12-11 20:31",
      behavior: {
        samples: 60,
        pathPx: 1234.4,
        avgSpeedPxPerSec: 456.7,
        peakSpeedPxPerSec: 900,
        idleRatio: 0.25,
        reversals: 3,
        jitterPx: 1.234,
        avgDistanceToTargetPx: 88.8,
      },
    });

    expectScreen(root, "result");
    expectText(root, [
      "训练完成",
      "60 秒 · 球半径 16 px · 标准难度 · 12-11 20:31",
      "86.6%",
      "命中 84 · 点击 97",
      "空枪",
      "13",
      "总点击",
      "平均反应",
      "342 ms",
      "最快",
      "198 ms",
      "最慢",
      "611 ms",
      "轨迹长度",
      "1234 px",
      "平均速度",
      "457 px/s",
      "空闲占比",
      "25%",
      "方向反转",
      "3",
      "抖动",
      "1.2 px",
      "平均距靶",
      "89 px",
      "命中位置分布",
      "再来一局（同参）",
      "调整参数",
      "返回首页",
    ]);
  });

  it("stats shows filter chips, chart placeholder and rounds table", () => {
    const root = statsScreen({
      range: "all",
      totalRounds: 12,
      earliestLabel: "12-01",
      rounds: [
        {
          startedAtLabel: "12-11 20:31",
          durationSec: 60,
          radiusPx: 16,
          hits: 84,
          clicks: 97,
          accuracy: 0.866,
          rtAvg: 342,
          deltaPct: 2.1,
        },
        {
          startedAtLabel: "12-11 20:12",
          durationSec: 60,
          radiusPx: 16,
          hits: 82,
          clicks: 96,
          accuracy: 0.854,
          rtAvg: 351,
          deltaPct: -1.2,
        },
      ],
    });

    expectScreen(root, "stats");
    expectText(root, [
      "统计",
      "全部",
      "7 天",
      "30 天",
      "趋势图占位",
      "准确率（%）与平均反应时间（ms）",
      "时间",
      "模式",
      "时长",
      "半径",
      "命中",
      "点击",
      "准确率",
      "平均反应",
      "较上局",
      "12-11 20:31",
      "点小球",
      "60 s",
      "16 px",
      "84",
      "97",
      "86.6%",
      "342 ms",
      "+2.1%",
      "共 12 局",
      "最早 12-01",
      "清空历史",
    ]);
  });

  it("stats empty state guides without an empty chart", () => {
    const root = statsScreen({ range: "7d", rounds: [] });

    expectScreen(root, "stats");
    const text = expectText(root, ["还没有训练记录", "先去完成一局点球训练。", "开始训练"]);
    expect(text).not.toContain("趋势图占位");
    expect(text).not.toContain("清空历史");
  });

  it("settings shows input, calibration, crosshair, sound, volume and data clear", () => {
    const root = settingsScreen({
      sensitivity: 0.42,
      dpi: 800,
      invertY: false,
      calibration: { pxPer360: 15400, cmPer360: 38.9, spreadPct: 1.8 },
      crosshairName: "青色十字",
      crosshairSizePx: 12,
      crosshairGapPx: 6,
      crosshairThicknessPx: 1,
      hitSoundPackName: "短促点击",
      voicePackName: null,
      volume: 0.7,
      muted: false,
      storedRounds: 12,
      storageKb: 48,
    });

    expectScreen(root, "settings");
    expectText(root, [
      "设置",
      "灵敏度",
      "0.42",
      "DPI",
      "800",
      "360° 校准",
      "已校准",
      "38.9 cm/360°",
      "15400",
      "1.8%",
      "重新校准",
      "准星",
      "青色十字",
      "12 px",
      "命中音",
      "短促点击",
      "语音包",
      "关闭",
      "主音量",
      "70%",
      "静音",
      "本地已存 12 局",
      "48 KB",
      "清空全部数据",
      "清空不可撤销，含设置",
    ]);
  });

  it("settings offers calibration when none exists", () => {
    const root = settingsScreen({
      sensitivity: 0.42,
      dpi: 800,
      invertY: true,
      calibration: null,
      crosshairName: "青色十字",
      hitSoundPackName: "短促点击",
      voicePackName: "默认语音",
      volume: 0.7,
      muted: true,
    });

    expectScreen(root, "settings");
    expectText(root, ["未校准", "开始校准", "校准后成绩才可横向比较", "默认语音"]);
  });

  it("settings lists imported hit packs and an import control", () => {
    const root = settingsScreen({
      sensitivity: 0.42,
      dpi: 800,
      invertY: false,
      calibration: null,
      crosshairName: "青色十字",
      hitSoundPackName: "custom.wav",
      hitSoundOptions: [
        { id: "hs_click", name: "内置 · 合成 click" },
        { id: "hs_abc", name: "custom.wav" },
      ],
      hitSoundId: "hs_abc",
      hitSoundMessage: "已导入 custom.wav（120 ms）",
      voicePackName: null,
      volume: 0.7,
      muted: false,
    });

    expectText(root, ["custom.wav", "选择文件…", "已导入 custom.wav（120 ms）", "内置 · 合成 click"]);
  });
});

describe("calibration", () => {
  it("shows progress, instructions and actions while collecting", () => {
    const root = calibrationScreen({
      capturing: false,
      samples: 1,
      target: 3,
      currentPx: 0,
      result: null,
      needsRetry: false,
      message: null,
      dpi: 800,
    });
    expectScreen(root, "calibration");
    expectText(root, [
      "360° 校准",
      "已完成 1 / 3",
      "开始第 2 次",
      "重测",
      "保存校准",
      "取消",
      "当前 DPI 元数据：800",
    ]);
  });

  it("shows result stats and retry warning when spread is high", () => {
    const root = calibrationScreen({
      capturing: false,
      samples: 3,
      target: 3,
      currentPx: 0,
      result: { pxPer360: 9000, cmPer360: 28.6, spreadPct: 6.2 },
      needsRetry: true,
      message: null,
      dpi: 800,
    });
    expectText(root, [
      "9000",
      "28.6 cm",
      "6.2%",
      "三次划动偏差 6.2%，超过 5%：建议点「重测」再保存。",
      "已完成三次",
    ]);
  });
});
