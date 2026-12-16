import { describe, expect, it } from "vitest";
import type { RoundStats, VNode } from "../../src/model/types";
import { homeScreen } from "../../src/ui/screens/home";
import { pausedScreen } from "../../src/ui/screens/paused";
import { playingScreen } from "../../src/ui/screens/playing";
import { resultScreen } from "../../src/ui/screens/result";
import { settingsScreen } from "../../src/ui/screens/settings";
import { defaultCrosshair, defaultPreferences, defaultSettings, defaultTraining } from "../../src/store/migrations";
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
const fieldsOf = (node: VNode | string): string[] =>
  typeof node === "string" ? [] : [
    ...(typeof node.props?.["data-field"] === "string" ? [node.props["data-field"] as string] : []),
    ...(node.children ?? []).flatMap(fieldsOf),
  ];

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
    expect(JSON.stringify(root)).not.toContain("setup-message");
  });

  it("setup preview reflects radius and area, and surfaces an app message", () => {
    const root = setupScreen({
      durationSec: 60,
      radiusPx: 10,
      areaWPct: 40,
      areaHPct: 50,
      refreshDelayMs: 0,
      preset: "custom",
      message: "恢复默认参数失败：本地写入失败",
    });

    const preview = root.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.class === "setup-grid",
    )?.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.class === "setup-side",
    )?.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.class === "preview",
    );
    expect(preview?.props?.style).toContain("--preview-diameter:20px");
    expect(preview?.props?.style).toContain("--preview-area-w:40%");
    expect(preview?.props?.style).toContain("--preview-area-h:50%");
    const area = preview?.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.class === "preview__area",
    );
    expect(area?.children?.some(
      (node) => typeof node !== "string" && node.props?.class === "preview__ball",
    )).toBe(true);
    expectText(root, ["参数预览", "松手后生效，参数随本局保存"]);

    const message = root.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.["data-hook"] === "setup-message",
    );
    expect(message?.props?.role).toBe("status");
    expect(textOf(message!)).toBe("恢复默认参数失败：本地写入失败");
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

  it("paused renders a lock-failure notice only when one is given", () => {
    const base = { timeLabel: "00:37", hits: 84, clicks: 97 };
    const mark = "pause-card__notice";
    expect(JSON.stringify(pausedScreen(base))).not.toContain(mark);
    expect(JSON.stringify(pausedScreen({ ...base, notice: null }))).not.toContain(mark);
    expect(JSON.stringify(pausedScreen({ ...base, notice: "" }))).not.toContain(mark);

    const root = pausedScreen({ ...base, notice: "指针锁定失败：点击继续后点击画面重试" });
    expect(JSON.stringify(root)).toContain(mark);
    expectText(root, [
      "指针锁定失败：点击继续后点击画面重试",
      "继续",
      "重开本局",
      "调整参数",
      "退出本局",
    ]);
  });

  it("result plots saved hit coordinates instead of a placeholder", () => {
    const root = resultScreen({
      stats, durationSec: 60, radiusPx: 16, presetLabel: "标准难度", startedAtLabel: "12-11 20:31",
      hits: [{ x: 0.5, y: 0.5 }, { x: 0.25, y: 0.75 }], area: { w: 1000, h: 600 },
    });
    const circles: VNode[] = [];
    const walk = (node: VNode): void => {
      if (node.tag === "circle") circles.push(node);
      for (const child of node.children ?? []) if (typeof child !== "string") walk(child);
    };
    walk(root);
    expect(circles.map(c => [c.props?.cx, c.props?.cy])).toEqual([["500.0", "300.0"], ["250.0", "450.0"]]);
    const hitmap = root.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.class === "card result-distribution",
    )?.children?.find((node): node is VNode => typeof node !== "string" && node.tag === "svg");
    expect(hitmap?.props?.viewBox).toBe("0 0 1000 600");
    expect(hitmap?.props?.style).toContain("--hitmap-w:1000");
    expect(hitmap?.props?.style).toContain("--hitmap-h:600");
    expect(JSON.stringify(root)).toContain('"data-hits":"2"');
    expect(textOf(root)).not.toContain("占位");
  });

  it("result separates spatial accuracy from beat matching", () => {
    const root = resultScreen({
      stats, durationSec: 60, radiusPx: 16, presetLabel: "标准难度", startedAtLabel: "12-11 20:31",
      beat: { windowMs: 80, shown: 30, onBeat: 21, ratio: 0.7, biasMedianMs: 12, absP90Ms: 46 },
    });
    expectText(root, ["合拍率 70%", "落在 ±80 ms 的命中 21 / 出靶 30", "节奏偏差中位数 12 ms · 绝对偏差 P90 46 ms", "86.6%"]);
    const plain = resultScreen({
      stats, durationSec: 60, radiusPx: 16, presetLabel: "标准难度", startedAtLabel: "12-11 20:31",
    });
    expect(JSON.stringify(plain)).not.toContain("合拍率");
  });

  it("stats labels rhythm rounds and shows beat ratio without the library", () => {
    const root = statsScreen({
      range: "all",
      rounds: [{
        startedAtLabel: "12-11", durationSec: 60, radiusPx: 16, hits: 20, clicks: 24,
        accuracy: 0.8, rtAvg: 300, beatRatio: 0.5, beatTrack: "鼓点.wav",
      }, {
        startedAtLabel: "12-10", durationSec: 60, radiusPx: 16, hits: 20, clicks: 24,
        accuracy: 0.8, rtAvg: 300, beatRatio: null, beatTrack: null,
      }],
    });
    expectText(root, ["合拍率", "50%", "跟拍", "点小球"]);
    expect(JSON.stringify(root)).toContain("鼓点.wav");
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
      "旧局没有记录命中坐标，无法还原分布。",
      "再来一局（同参）",
      "调整参数",
      "返回首页",
    ]);
  });

  it("legacy result with unknown expiry does not display a fabricated percentage", () => {
    const root = resultScreen({
      stats: { ...stats, accuracy: null },
      durationSec: 60, radiusPx: 16, presetLabel: "标准难度", startedAtLabel: "12-11 20:31",
    });
    expectText(root, ["准确率", "—", "旧局未记录到期漏球数"]);
    expect(textOf(root)).not.toContain("0%");
  });

  it("playing explains why sound is silent before unlock", () => {
    const root = playingScreen({
      hits: 0, clicks: 0, accuracy: 0, timeLabel: "00:10", countdown: null,
      audioNotice: "音频未解锁：点击页面启用声音",
    });
    expectText(root, ["音频未解锁：点击页面启用声音"]);
    const footer = root.children?.find(
      (node): node is VNode => typeof node !== "string" && node.tag === "footer",
    );
    expect(footer?.children?.some(
      (node) => typeof node !== "string" && node.props?.["data-hud"] === "audio"
        && node.props?.["aria-live"] === "polite",
    )).toBe(true);
  });

  it("stats shows aggregate accuracy and reaction for the selected range", () => {
    const root = statsScreen({
      range: "30d",
      rounds: [{
        startedAtLabel: "12-11", durationSec: 60, radiusPx: 16,
        hits: 1, clicks: 2, accuracy: 0.5, rtAvg: 250,
      }],
      summary: { accuracy: 0.5, rtAvg: 250 },
    });
    expectText(root, ["总体准确率 50%", "命中平均反应 250 ms"]);
  });

  it("stats shows filter chips, accessible trend values and rounds table", () => {
    const root = statsScreen({
      range: "7d",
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
      "准确率（%）与平均反应时间（ms）",
      "时间",
      "模式",
      "时长",
      "半径",
      "命中",
      "点击",
      "准确率",
      "平均反应",
      "较上局（百分点）",
      "12-11 20:31",
      "点小球",
      "60 s",
      "16 px",
      "84",
      "97",
      "86.6%",
      "342 ms",
      "+2.1",
      "-1.2",
      "共 2 局",
      "最早 12-01",
      "清空历史",
    ]);
    expect(textOf(root)).not.toContain("+2.1%");
    const svg = root.children?.find(
      (node): node is VNode => typeof node !== "string" && node.tag === "div" && node.props?.class === "card stats-chart",
    )?.children?.find((node): node is VNode => typeof node !== "string" && node.tag === "svg");
    expect(svg?.props?.role).toBe("img");
    expect(textOf(svg!)).toContain("12-11 20:31：准确率 86.6%，平均反应 342 ms");
    const accuracy = svg?.children?.filter(
      (node): node is VNode => typeof node !== "string" && node.props?.["data-series"] === "accuracy",
    );
    const reaction = svg?.children?.filter(
      (node): node is VNode => typeof node !== "string" && node.props?.["data-series"] === "reaction",
    );
    expect(accuracy?.find((node) => node.tag === "line")?.props).toMatchObject({
      x1: 20, y1: 21.68, x2: 300, y2: 20.72,
    });
    expect(reaction?.find((node) => node.tag === "line")?.props).toMatchObject({
      x1: 20, y1: 10, x2: 300, y2: 12.05,
    });
  });

  it("stats single sample plots a point without a line and skips missing reaction data", () => {
    const root = statsScreen({
      range: "7d",
      rounds: [{
        startedAtLabel: "12-12 12:00",
        durationSec: 60,
        radiusPx: 16,
        hits: 0,
        clicks: 2,
        accuracy: 0,
        rtAvg: null,
      }],
    });
    const chart = root.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.class === "card stats-chart",
    );
    const svg = chart?.children?.find((node): node is VNode => typeof node !== "string" && node.tag === "svg");
    expect(svg?.children?.filter((node) => typeof node !== "string" && node.tag === "line" && node.props?.["data-series"])).toHaveLength(0);
    expect(svg?.children?.filter((node) => typeof node !== "string" && node.tag === "circle" && node.props?.["data-series"] === "accuracy")).toHaveLength(1);
    expect(textOf(chart!)).toContain("无反应时间数据");
    expect(textOf(root)).toContain("0%");
    expect(textOf(root)).not.toContain("趋势图占位");
  });

  it("stats unknown legacy accuracy shows a gap instead of a zero", () => {
    const row = (label: string, accuracy: number | null) => ({
      startedAtLabel: label, durationSec: 60, radiusPx: 16, hits: 0,
      clicks: 0, accuracy, rtAvg: null,
    });
    const root = statsScreen({
      range: "all",
      rounds: [row("12-12", 0.75), row("12-11", null), row("12-10", 0.5)],
    });
    const chart = root.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.class === "card stats-chart",
    );
    const svg = chart?.children?.find((node): node is VNode => typeof node !== "string" && node.tag === "svg");
    expect(svg?.children?.filter((node) => typeof node !== "string" && node.tag === "line" && node.props?.["data-series"] === "accuracy")).toHaveLength(0);
    expect(svg?.children?.filter((node) => typeof node !== "string" && node.tag === "circle" && node.props?.["data-series"] === "accuracy")).toHaveLength(2);
    expect(textOf(root)).toContain("12-11");
    expect(textOf(root)).toContain("—");
    expect(textOf(svg!)).toContain("12-11：准确率 —");
  });

  it("stats distinguishes an empty range from no history", () => {
    const root = statsScreen({ range: "7d", rounds: [], totalRounds: 3 });
    expectText(root, ["该时间范围内没有训练记录", "查看全部"]);
    const empty = root.children?.find(
      (node): node is VNode => typeof node !== "string" && node.props?.class === "empty",
    );
    expect(empty?.children?.some(
      (node) => typeof node !== "string" && node.props?.["data-action"] === "filter-all",
    )).toBe(true);
    expect(root.children?.some((node) => typeof node !== "string" && node.props?.class === "card stats-chart")).toBe(false);
  });

  it("stats empty state guides without an empty chart", () => {
    const root = statsScreen({ range: "7d", rounds: [] });

    expectScreen(root, "stats");
    const text = expectText(root, ["还没有训练记录", "先去完成一局点球训练。", "开始训练"]);
    expect(text).not.toContain("趋势图占位");
    expect(text).not.toContain("清空历史");
  });

  const settings = {
    settings: defaultSettings(), training: defaultTraining(), preferences: defaultPreferences(),
    crosshair: defaultCrosshair(), crosshairOptions: [{ id: "ch_standard_cyan", name: "默认" }], crosshairCode: "",
    storedRounds: 12, historyKb: 48,
    hitSoundOptions: [{ id: "hs_abc", name: "custom.wav" }], audioNotice: "", leadMs: 330,
    beats: [], peaks: [], message: "", busy: false,
    configText: '{"version": 2}', configIssues: [],
    scriptOptions: [
      { value: "", label: "内置默认（无 Lua 运行时）" },
      { value: "center.lua", label: "内置 · center.lua" },
    ],
    scriptSummary: "内置默认（无 Lua 运行时）",
  };

  it("基础分区紧凑展示高频设置，次要项折叠在更多基础设置", () => {
    const root = settingsScreen({ ...settings, section: 0 });
    const fields = fieldsOf(root);
    expect(fields).toEqual(expect.arrayContaining([
      "trainPreset", "spawnScript", "durationMode", "durationSec", "radiusPx", "sensitivity",
      "crosshairId", "hitVolume", "roundsInfinite", "rounds", "musicRepeat", "rawInput",
    ]));
    expect(fields).not.toContain("echoBoostDb");
    expect(fields).not.toContain("echoBoostMs");
    const text = expectText(root, [
      "训练预设", "出靶脚本", "轮长", "单局时长 (s)", "靶点半径", "灵敏度", "准星预设",
      "选择音乐", "命中反馈音量", "更多基础设置", "无限轮（手动退出）", "轮数", "音乐循环",
      "60 秒 × 1 轮 · 单曲循环", "高级项在「更多基础设置」里",
      "命中增强参数（feedback.boostDb / feedback.boostMs）可在「配置文件」中调整",
    ]);
    expect(text).not.toContain("短时增强增益 (dB)");

    const track = settingsScreen({ ...settings, section: 0, preferences: { ...settings.preferences, durationMode: "track", rounds: null, musicRepeat: "list" } });
    expect(fieldsOf(track)).not.toContain("durationSec");
    expect(fieldsOf(track)).not.toContain("rounds");
    expectText(track, ["整曲时长", "整曲时长 × 无限轮 · 列表循环", "需要先选择背景音乐"]);
  });

  it("配置文件分区共用草稿并显示字段错误、导入预览与操作按钮", () => {
    const root = settingsScreen({
      ...settings, section: 1,
      configImportName: "old.json", configLegacy: true,
      configIssues: [{ path: "training.rounds", message: "必须是 1–999 的整数或 null（手动退出）" }],
    });
    expectText(root, [
      "配置文件 JSON (v2)", "配置文件 v2", "格式化", "恢复默认", "导入文件预览", "导出配置",
      "恢复当前已保存", "应用配置", "校验问题", "training.rounds：必须是 1–999 的整数或 null（手动退出）",
      "旧版配置预览（已迁移为 v2，尚未应用）", "old.json", "点击「应用配置」后才会写入并生效",
      "导出不含本机路径、令牌、音乐二进制、历史或脚本源码", "基础表单只编辑其中的高频字段",
    ]);
    const json = JSON.stringify(root);
    expect(json).toContain('"data-hook":"config-json"');
    expect(json).toContain('"data-hook":"config-errors"');
    expect(json).toContain('"data-action":"config-apply"');
    expect(json).toContain('"data-action":"config-revert"');
  });

  it("训练脚本分区显示脚本状态、本地源码信息和显式同意提示", () => {
    const local = {
      schemaVersion: 1 as const, name: "custom.lua", source: "-- x", bytes: 12,
      hash: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789", consentedAt: "2026-12-16T00:00:00.000Z",
    };
    const root = settingsScreen({
      ...settings, section: 2, localScript: local,
      scriptSummary: "本地脚本 · custom.lua（已同意，12 B）", scriptWarning: "本地脚本未找到",
    });
    expectText(root, [
      "训练脚本", "当前脚本", "本地脚本 · custom.lua（已同意，12 B）", "选择本地脚本（需确认运行）",
      "已保存本地脚本", "custom.lua · 12 B", "SHA-256 abcdef0123456789…", "移除本地脚本", "脚本状态", "本地脚本未找到",
      "脚本边界", "专用 Worker", "回退内置生成", "不会自动执行或加载本地脚本", "不会从网络或配置路径加载源码",
    ]);
    expect(JSON.stringify(root)).toContain('"data-hook":"script-params"');
    const empty = settingsScreen({ ...settings, section: 2, localScript: null });
    expectText(empty, ["尚未保存本地脚本", "源码单独保存在本机"]);
  });

  it("只显示选中分区，恢复与保存入口一致", () => {
    const panels = [
      [0, "开始校准", "恢复默认", "保存设置"],
      [1, "配置文件 JSON (v2)", "恢复当前已保存", "应用配置"],
      [2, "选择本地脚本（需确认运行）", "恢复默认", "保存设置"],
      [3, "VALORANT 主准星代码", "恢复默认", "保存设置"],
      [4, "读取本机音乐库", "恢复默认", "保存设置"],
      [5, "生成模式", "恢复默认", "保存设置"],
      [6, "自定义五段命中音", "恢复默认", "保存设置"],
      [7, "清空全部数据", "恢复默认", "保存设置"],
    ] as const;
    for (const [section, label, restore, save] of panels) {
      const root = settingsScreen({ ...settings, section });
      expectScreen(root, "settings");
      expectText(root, [label, restore, save]);
    }
    expect(textOf(settingsScreen({ ...settings, section: 6 }))).toMatch(/音效/);
    expect(textOf(settingsScreen({ ...settings, section: 7 }))).toEqual(expect.stringContaining("清空全部数据"));
    const secondary = settingsScreen({ ...settings, section: 6 });
    const json = JSON.stringify(secondary);
    expect(json).toContain('"class":"pref-nav-more","open":true');
    expectText(secondary, ["基础", "配置文件", "训练脚本", "更多设置 · 音效"]);
    expect(JSON.stringify(settingsScreen({ ...settings, section: 0 }))).toContain('"open":false');
  });

  it("数据与关于分区可切换录制训练、采样率并说明保留与导出限制", () => {
    const on = settingsScreen({
      ...settings, section: 7,
      preferences: { ...settings.preferences, recordTraining: true },
      logRetention: 50, logExportInfo: "已导出 1 个有效日志（V1 0 / V2 1）；缺失 0 局；损坏 0 局；导出范围：全部历史 1 局。",
    });
    expect(fieldsOf(on)).toEqual(expect.arrayContaining(["saveHistory", "recordTraining", "logSampleHz"]));
    expect(JSON.stringify(on)).toContain('"data-field":"recordTraining"');
    expect(JSON.stringify(on)).toContain('"checked":true');
    expectText(on, [
      "录制训练", "录制画面与声音", "不包含页面顶部计数 HUD", "仅保留在当前结算页",
      "手动点击「下载录像」", "最长 5 分钟", "仅保存在本机", "导出行为日志（.aimlog ZIP）",
      "行为日志最多保留最近 50 局", "已导出 1 个有效日志", "掉帧错过的采样槽计入 droppedSamples",
    ]);
    expect(JSON.stringify(on)).toContain('"data-action":"export-logs"');
    expect(textOf(on)).not.toContain("记录鼠标轨迹 记录鼠标轨迹");
    const off = settingsScreen({ ...settings, section: 7, preferences: { ...settings.preferences, recordTraining: false } });
    expect(JSON.stringify(off)).toContain('"checked":false');
  });

  it("音效分区保留主音量/音效包/试听，反馈增强说明指向基础分区且无回声策略", () => {
    const root = settingsScreen({ ...settings, section: 6 });
    const fields = fieldsOf(root);
    expect(fields).toEqual(expect.arrayContaining(["volume", "hitSoundPackId", "hitMuted", "muted"]));
    expect(fields).not.toContain("echoStrategy");
    expect(fields).not.toContain("echoBoostDb");
    const text = expectText(root, [
      "主音量", "命中音", "自定义单段命中音", "自定义五段命中音", "静音命中音", "全部静音",
      "命中音量在「基础」", "feedback.boostDb / feedback.boostMs 可在「配置文件」中调整",
      "试听只播放所选音效",
    ]);
    expect(text).not.toContain("回声策略");
    expect(text).not.toContain("回声切片");
  });

  it("外观分区保留准星、背景素材与靶点外观；轨迹存活控件随开关和模式切换", () => {
    const root = settingsScreen({ ...settings, section: 3 });
    expectText(root, [
      "外观预览", "VALORANT 主准星代码", "背景图片", "靶点颜色", "命中标记", "显示移动轨迹",
      "背景色", "背景亮度", "直径 32 px，圆内均可命中",
    ]);
    expect(JSON.stringify(root)).toContain('"data-hook":"crosshair-preview"');
    const trail = (over: Partial<typeof settings.preferences>) =>
      settingsScreen({ ...settings, section: 3, preferences: { ...settings.preferences, ...over } });
    const off = expectText(trail({ trail: false, trailMode: "length" }), ["显示移动轨迹"]);
    expect(off).not.toContain("轨迹存活");
    const length = expectText(trail({ trail: true, trailMode: "length" }),
      ["轨迹存活", "路径长度 (px)", "保留最近一段移动路径，停下后不会消失。"]);
    expect(length).not.toContain("存活时长 (ms)");
    const time = expectText(trail({ trail: true, trailMode: "time" }),
      ["存活时长 (ms)", "只保留最近一段时间的轨迹，停下后逐渐消失。"]);
    expect(time).not.toContain("路径长度 (px)");
    const hit = expectText(trail({ trail: true, trailMode: "hit" }),
      ["每次命中重新起笔", "从开局位置起画", "空点或漏球不会清除轨迹"]);
    expect(hit).not.toContain("路径长度 (px)");
  });

  it("曲库离线不冒充空库，草稿与生效曲目可区分", () => {
    const music = {
      loading: false, error: "无法连接本机音乐库", currentId: "", currentName: "",
      confirming: false, playing: false, ready: false, waveform: [], durationMs: 0, migrating: false, bpm: 0, cached: false,
    };
    const offline = settingsScreen({ ...settings, section: 4, music });
    expect(expectText(offline, ["无法连接本机音乐库", "重试", "音乐音量", "静音背景音乐"])).not.toContain("本机音乐库还是空的");
    const empty = settingsScreen({
      ...settings, section: 4,
      music: { ...music, error: "", library: { location: "本机", tracks: [] } },
    });
    expectText(empty, ["本机音乐库还是空的", "当前使用", "待保存", "导入本地音乐", "MP3、WAV、OGG、M4A"]);
  });

  it("本地导入未保存时在曲库列表显示待保存项，不冒充空库", () => {
    const music = {
      loading: false, error: "", currentId: "", currentName: "",
      confirming: false, playing: false, ready: true, waveform: [], durationMs: 207000, migrating: false, bpm: 180, cached: false,
      library: { location: "本机", tracks: [] },
    };
    const pending = settingsScreen({
      ...settings, section: 4, music,
      preferences: { ...settings.preferences, musicId: `library:${"a".repeat(64)}`, musicName: "Growl.m4a" },
    });
    const text = expectText(pending, ["全部曲目  1", "Growl.m4a", "待保存", "保存后入库", "3:27"]);
    expect(text).not.toContain("本机音乐库还是空的");
  });

  it("出靶与靶点分区保留传统生成模式、区域与脚本接管说明", () => {
    const root = settingsScreen({ ...settings, section: 5 });
    expect(fieldsOf(root)).toEqual(expect.arrayContaining(["mode", "areaW", "areaH", "refreshDelayMs"]));
    expect(fieldsOf(root)).not.toContain("position");
    expectText(root, ["生成模式", "生成区域（宽 × 高）", "位置策略已迁移为内置 Lua 脚本", "命中后延迟"]);
    const script = settingsScreen({ ...settings, section: 5, preferences: { ...settings.preferences, spawnScript: "center.lua" } });
    expectText(script, ["脚本接管出靶", "当前已选择脚本 center.lua"]);
    const interval = settingsScreen({ ...settings, section: 5, preferences: { ...settings.preferences, mode: "interval", intervalMs: 700 } });
    expect(fieldsOf(interval)).toEqual(expect.arrayContaining(["intervalMs"]));
  });

  it("节奏模式使用个人提前量并提示缺少音乐", () => {
    const root = settingsScreen({
      ...settings, section: 5, beats: [100, 200], peaks: [0.2, 0.8],
      preferences: { ...settings.preferences, mode: "music", musicId: "" },
    });
    expectText(root, ["自动 · 鼓点前 330 ms", "每 2 拍生成 1 个", "请先在背景中保存音乐", "选择音乐 →", "提前 330 ms"]);
    const survival = settingsScreen({
      ...settings, section: 5,
      preferences: { ...settings.preferences, mode: "music", aliveMode: "time", aliveMs: 1200 },
    });
    expect(fieldsOf(survival)).toEqual(expect.arrayContaining(["aliveMode", "aliveMs"]));
  });

  it("result 汇总按总计数显示连续轮次并显示脚本提示", () => {
    const root = resultScreen({
      stats, durationSec: 60, radiusPx: 16, presetLabel: "标准难度", startedAtLabel: "12-11 20:31",
      runSummary: { rounds: 3, hits: 10, clicks: 12, misses: 2, accuracy: 10 / 14, rtAvg: 300 },
      scriptNotice: "脚本初始化失败：超时",
    });
    expectText(root, [
      "本次连续训练汇总", "轮数 3 · 总命中 10 · 总点击 12 · 总漏球 2", "71.4%",
      "准确率按总命中 ÷（总点击 + 总漏球）计算 · 平均反应 300 ms", "脚本初始化失败：超时",
    ]);
    expect(JSON.stringify(root)).toContain('"data-hook":"run-summary"');
    expect(JSON.stringify(root)).toContain('"data-hook":"script-notice"');
  });

  it("result 有录像时显示下载按钮、信息和保留说明", () => {
    const root = resultScreen({
      stats, durationSec: 60, radiusPx: 16, presetLabel: "标准难度", startedAtLabel: "12-11 20:31",
      recording: {
        status: "ready",
        fileName: "aim-recording-20260102-030405.webm",
        sizeLabel: "2.5 MB",
        durationLabel: "1:05",
        notice: "已达到 5 分钟录制上限，已停止录制。",
      },
    });
    expectText(root, [
      "训练录像",
      "aim-recording-20260102-030405.webm",
      "2.5 MB",
      "1:05",
      "下载录像",
      "仅保留在当前结算页",
      "刷新、开始下一局或退出后不保留",
      "请手动下载保存",
      "已达到 5 分钟录制上限",
    ]);
    const json = JSON.stringify(root);
    expect(json).toContain('"data-action":"download-recording"');
    expect(json).toContain('"data-hook":"recording-notice"');
  });

  it("result 录像失败只显示提示，未开启录制不渲染录像区域", () => {
    const failed = resultScreen({
      stats, durationSec: 60, radiusPx: 16, presetLabel: "标准难度", startedAtLabel: "12-11 20:31",
      recording: { status: "unavailable", notice: "当前浏览器不支持训练录制，未能保存录像。" },
    });
    expectText(failed, ["当前浏览器不支持训练录制，未能保存录像。"]);
    const failedJson = JSON.stringify(failed);
    expect(failedJson).toContain('"role":"status"');
    expect(failedJson).toContain('"data-hook":"recording-notice"');
    expect(failedJson).not.toContain("download-recording");
    expect(textOf(failed)).not.toContain("下载录像");

    const disabled = resultScreen({
      stats, durationSec: 60, radiusPx: 16, presetLabel: "标准难度", startedAtLabel: "12-11 20:31",
    });
    expect(textOf(disabled)).not.toContain("训练录像");
    expect(JSON.stringify(disabled)).not.toContain("recording");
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
