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
    crosshair: defaultCrosshair(), crosshairOptions: [], crosshairCode: "", storedRounds: 12, historyKb: 48,
    hitSoundOptions: [{ id: "hs_abc", name: "custom.wav" }], audioNotice: "", leadMs: 330,
    beats: [], peaks: [], message: "", busy: false,
  };

  it("进行分区显示策略与时长，同曲局数仅在连续局策略出现", () => {
    const policy = (over: Partial<typeof settings.preferences>) =>
      settingsScreen({ ...settings, section: 6, preferences: { ...settings.preferences, ...over } });
    const fixed = policy({ playPolicy: "fixed", musicId: "", musicName: "" });
    const fixedFields = fieldsOf(fixed);
    expect(fixedFields).toEqual(expect.arrayContaining(["playPolicy", "durationSec"]));
    expect(fixedFields).not.toContain("playRounds");
    const fixedText = expectText(fixed, ["进行策略", "固定时间（单局，可调时长）", "单局时长 (s)", "一直单曲循环同一背景音乐（等待退出）"]);
    expect(fixedText).toContain("固定时间 · 60 秒");
    expect(fixedText).not.toContain("同曲局数 x");

    const rounds = policy({ playPolicy: "rounds", playRounds: 4, musicId: "library:x", musicName: "track.wav" });
    const roundsFields = fieldsOf(rounds);
    expect(roundsFields).toEqual(expect.arrayContaining(["playPolicy", "playRounds"]));
    expect(roundsFields).not.toContain("durationSec");
    const roundsText = expectText(rounds, ["x 局同一背景音乐", "同曲局数 x", "同曲 4 局 · 每局整曲时长", "背景音乐：track.wav", "Esc → 退出本局", "按本机曲库顺序", "保存的修改在下次会话生效", "非固定策略不使用固定训练时长"]);
    expect(roundsText).toContain("非固定策略需先在「背景」中选择并保存背景音乐");

    const endlessSingle = policy({ playPolicy: "endless-single", musicId: "library:x", musicName: "track.wav" });
    expect(fieldsOf(endlessSingle)).not.toContain("durationSec");
    expect(fieldsOf(endlessSingle)).not.toContain("playRounds");
    expectText(endlessSingle, ["单曲循环 · 每局整曲时长", "背景音乐：track.wav"]);
    const endlessList = policy({ playPolicy: "endless-list", musicId: "library:x", musicName: "track.wav" });
    expect(fieldsOf(endlessList)).not.toContain("durationSec");
    expect(fieldsOf(endlessList)).not.toContain("playRounds");
    expectText(endlessList, ["列表循环 · 每局各自曲目时长", "每首曲目自身时长"]);
  });

  it("音效分区显示回声策略，短时增强参数仅在 boost 时出现", () => {
    const audio = (over: Partial<typeof settings.preferences>) =>
      settingsScreen({ ...settings, section: 5, preferences: { ...settings.preferences, ...over } });
    const slice = audio({ echoStrategy: "slice" });
    const sliceFields = fieldsOf(slice);
    expect(sliceFields).toEqual(expect.arrayContaining(["echoStrategy", "hitVolume"]));
    expect(sliceFields).not.toContain("echoBoostDb");
    expect(sliceFields).not.toContain("echoBoostMs");
    expectText(slice, [
      "回声策略", "回声切片（重放拍点）", "短时增强（放大背景音乐）",
      "播放背景音乐时，命中会触发所选音乐反馈（回声切片或短时增强）。没有配乐或音乐静音时，使用所选命中音。",
      "命中音量同时控制回声强度与短时增强幅度",
    ]);
    const boost = audio({ echoStrategy: "boost", echoBoostDb: 8, echoBoostMs: 200 });
    const boostFields = fieldsOf(boost);
    expect(boostFields).toEqual(expect.arrayContaining(["echoStrategy", "echoBoostDb", "echoBoostMs"]));
    expectText(boost, ["短时增强增益 (dB)", "短时增强时长 (ms)", "受削波余量限制"]);
  });

  it("只显示选中分区，恢复与保存入口一致", () => {
    const panels = ["开始校准", "VALORANT 主准星代码", "背景图片", "靶点半径", "位置策略", "custom.wav", "进行策略", "清空全部数据"];
    panels.forEach((label, section) => {
      const root = settingsScreen({ ...settings, section });
      expectScreen(root, "settings");
      const text = expectText(root, [label, "恢复默认", "保存设置"]);
      for (const other of panels) if (other !== label) expect(text).not.toContain(other);
    });
    expect(textOf(settingsScreen({ ...settings, section: 6 }))).toMatch(/进行/);
    expect(textOf(settingsScreen({ ...settings, section: 7 }))).toEqual(expect.stringContaining("清空全部数据"));
  });

  it("数据与关于分区可切换录制训练并说明限制", () => {
    const on = settingsScreen({
      ...settings, section: 7,
      preferences: { ...settings.preferences, recordTraining: true },
    });
    expect(fieldsOf(on)).toEqual(expect.arrayContaining(["saveHistory", "recordTraining", "logSampleHz"]));
    expect(JSON.stringify(on)).toContain('"data-field":"recordTraining"');
    expect(JSON.stringify(on)).toContain('"checked":true');
    expectText(on, [
      "录制训练",
      "录制画面与声音",
      "不包含页面顶部计数 HUD",
      "仅保留在当前结算页",
      "手动点击「下载录像」",
      "最长 5 分钟",
      "仅保存在本机",
    ]);
    const off = settingsScreen({
      ...settings, section: 7,
      preferences: { ...settings.preferences, recordTraining: false },
    });
    expect(JSON.stringify(off)).toContain('"data-field":"recordTraining"');
    expect(JSON.stringify(off)).toContain('"checked":false');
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

  it("曲库离线不冒充空库，草稿与生效曲目可区分", () => {
    const music = { loading:false, error:"无法连接本机音乐库", currentId:"", currentName:"",
      confirming:false, playing:false, ready:false, waveform:[], durationMs:0, migrating:false, bpm:0, cached:false };
    const offline = settingsScreen({ ...settings, section:2, music });
    expect(expectText(offline, ["无法连接本机音乐库", "重试"])).not.toContain("本机音乐库还是空的");
    const empty = settingsScreen({ ...settings, section:2, music:{ ...music, error:"",
      library:{ location:"本机", tracks:[] } } });
    expectText(empty, ["本机音乐库还是空的", "当前使用", "待保存", "导入本地音乐"]);
  });

  it("本地导入未保存时在曲库列表显示待保存项，不冒充空库", () => {
    const music = { loading:false, error:"", currentId:"", currentName:"",
      confirming:false, playing:false, ready:true, waveform:[], durationMs:207000, migrating:false, bpm:180, cached:false,
      library:{ location:"本机", tracks:[] } };
    const pending = settingsScreen({ ...settings, section:2, music,
      preferences:{ ...settings.preferences, musicId:`library:${"a".repeat(64)}`, musicName:"Growl.m4a" } });
    const text = expectText(pending, ["全部曲目  1", "Growl.m4a", "待保存", "保存后入库", "3:27"]);
    expect(text).not.toContain("本机音乐库还是空的");
  });

  it("轨迹存活控件随开关与模式切换", () => {
    const trail = (over: Partial<typeof settings.preferences>) =>
      settingsScreen({ ...settings, section: 3, preferences: { ...settings.preferences, ...over } });
    const off = expectText(trail({ trail: false, trailMode: "length" }), ["显示移动轨迹"]);
    expect(off).not.toContain("轨迹存活");
    const length = expectText(trail({ trail: true, trailMode: "length" }),
      ["轨迹存活", "路径长度 (px)", "保留最近一段移动路径，停下后不会消失。"]);
    expect(length).not.toContain("存活时长 (ms)");
    expect(length).not.toContain("从开局位置起画");
    expect(length).not.toContain("只保留最近一段时间的轨迹");
    const time = expectText(trail({ trail: true, trailMode: "time" }),
      ["轨迹存活", "存活时长 (ms)", "只保留最近一段时间的轨迹，停下后逐渐消失。"]);
    expect(time).not.toContain("路径长度 (px)");
    expect(time).not.toContain("从开局位置起画");
    const hit = expectText(trail({ trail: true, trailMode: "hit" }),
      ["每次命中重新起笔", "从开局位置起画", "空点或漏球不会清除轨迹"]);
    expect(hit).not.toContain("路径长度 (px)");
    expect(hit).not.toContain("存活时长 (ms)");
    expect(hit).not.toContain("保留最近一段移动路径");
  });

  it("生成位置策略按类型显示半径/阈值控件并说明约束语义", () => {
    const position = (over: Partial<typeof settings.preferences>) =>
      settingsScreen({ ...settings, section: 4, preferences: { ...settings.preferences, ...over } });
    const uniform = position({ position: "uniform" });
    expect(fieldsOf(uniform)).toEqual(expect.arrayContaining(["position", "areaW", "areaH"]));
    expect(fieldsOf(uniform)).not.toContain("positionRadiusPx");
    expect(fieldsOf(uniform)).not.toContain("positionThresholdPx");
    const center = position({ position: "center" });
    expect(fieldsOf(center)).not.toContain("areaW");
    expect(fieldsOf(center)).not.toContain("positionRadiusPx");
    const circle = position({ position: "circle", positionRadiusPx: 90 });
    expect(fieldsOf(circle)).toContain("positionRadiusPx");
    expect(fieldsOf(circle)).not.toContain("positionThresholdPx");
    expectText(circle, ["中心圆半径 (px)", "中心圆在生成区域中心", "自动收窄", "生成区域内"]);
    const x = position({ position: "x", positionThresholdPx: 35 });
    expect(fieldsOf(x)).toContain("positionThresholdPx");
    expect(fieldsOf(x)).not.toContain("positionRadiusPx");
    expectText(x, ["相邻 X 坐标最大变化 (px)", "按生成顺序与上一靶比较", "上一靶已命中、过期或被替换", "首靶不受限制", "阈值 0"]);
    const y = position({ position: "y", positionThresholdPx: 36 });
    expectText(y, ["相邻 Y 坐标最大变化 (px)"]);
    const distance = position({ position: "distance", positionThresholdPx: 37 });
    expectText(distance, ["相邻靶最大距离 (px)", "位置不变"]);
    expect(fieldsOf(distance)).not.toContain("positionRadiusPx");
  });

  it("节奏模式使用个人提前量并提示缺少音乐", () => {
    expectText(settingsScreen({ ...settings, section: 4, preferences: { ...settings.preferences, mode: "music" } }),
      ["鼓点前 330 ms", "请先在背景中保存音乐", "每 2 拍生成 1 个"]);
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
