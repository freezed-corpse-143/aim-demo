# Roadmap 与进度（唯一事实来源）

> 本项目**只有这一份进度文档**。每次改动完成、每次提交前，更新下表的「状态 / 证据 / 下一步」。
> 不要新建 `progress.md`、`TODO.md` 或类似文件。

最后更新：2026-12-16 · 索引：`codegraph init`（历史快照：36 文件 / 622 节点 / 1 915 边）

## 0. 快照

| 指标 | 当前值 | 取证命令 |
|---|---|---|
| 类型检查 | 通过（主程序与服务端均 0 错误） | `./node_modules/.bin/tsc --noEmit`；`./node_modules/.bin/tsc --noEmit -p server/tsconfig.json` |
| 单元/集成测试 | **当前全量：707 项 / 56 文件（2026-12-16 18:31，含 perf 与 `tests/game/lua-dev-deps.test.ts`）**；本轮 Vite 冷启动修复定向 65 项 / 4 文件；历史快照：698/55、65/4、619/49 等见 §6 | `./node_modules/.bin/vitest run`（707/56 通过）；`./node_modules/.bin/vitest run tests/game/lua.test.ts tests/game/lua-position.test.ts tests/game/lua-dev-deps.test.ts tests/app/script-session.test.ts`（65/4 通过） |
| 浏览器验收 | 真实浏览器已验：M21 音效、M22 日志导出、M23 配置 v2/连续训练、M24 可选 Lua/回退、M25 设置导航、架构拆分后的现有 e2e 回归，以及本轮中心脚本暂停/恢复/重开→结算；真人锁定/命中/失焦历史证据保留；**用户已确认训练脚本 UI 修复后训练成功（仅确认进入训练/出靶正常，不等同完整歌曲/手动音频听感或长会话验收）**；原始输入回退与 4K 真机仍缺 | 见 §6 对应行：「M21 减法与结算可靠性」「M22 RoundLog V2 与导出」「最终时序组合验收」「M23 配置 v2 验收」「M24 可选 Lua 验收」「M25 设置收敛验收」「P1 架构收口与 Lua 重启」（测试/截图路径 `%TEMP%/aim-m23-evidence-20261216/`、`%TEMP%/aim-m23-accept-20261216/`、`%TEMP%/aim-demo-stats-e2e-b7c54dd7.png`） |
| 运行时依赖 | 默认训练路径零第三方依赖；**可选 Lua 脚本使用 wasmoon**，仅当用户显式选择脚本时动态加载 Worker；不选择脚本不加载 | `package.json` / `src/main.ts` 动态 `import('./game/lua')` |

受影响区域可按 `tests/model`、`tests/store`、`tests/game`、`tests/app`、`tests/render`、`tests/ui`、`tests/integration`、`tests/audio` 分别运行；以上全量结果是本次快照，旧阶段的分区域计数仅作历史证据。
## 1. 里程碑

状态：✅ 完成 · 🟡 部分（有代码未接线/未验收） · ⬜ 未开始

> 历史口径说明（2026-12-16）：下表 M11、M12、M17–M19 保留发生时验收摘要；其中旧 `slice` 回声默认与 `echoStrategy`、60 Hz 日志默认、七分区/草稿语义、四进行策略/`playPolicy`/`playRounds` 均已由 M21–M25 取代。当前行为以 M21–M25 行、§8、[训练核心](../architecture/training-core.md)及 requirements/data-model/runtime/prototype 为准；历史证据仍完整保留在 §6。

| # | 里程碑 | 状态 | 验收标准 |
|---|---|---|---|
| M0 | 需求、数据模型、运行时模型、技术选型 | ✅ | `docs/{requirements,architecture}` 各份互不矛盾，示例 JSON 可解析 |
| M1 | 风险 spike（指针/音频/日志） | ✅ | 三个 spike 有实测数字并写回 [`../architecture/tech-stack.md §6.1`](../architecture/tech-stack.md) |
| M2 | 工程骨架与共享契约 | ✅ | Vite+TS+Vitest 可跑；`src/model/types.ts` 为唯一契约 |
| M3 | 计算层（指标/校验/映射/校准/PRNG） | ✅ | 39 测试；文档数值对拍 |
| M4 | 存储层（localStorage / IndexedDB / 迁移） | ✅ | 21 测试；损坏 JSON 不抛错；200 局上限；逐条键 `{order,value}` + 旧数组只读合并、`null` 墓碑与 `rounds:` 前缀清理，见 §6 |
| M5 | 时序与输入基础件 | ✅ | `app/session.ts` 已接 `game/loop.ts`；`main.ts` 已接 `game/input.ts`；17 个 game 测试 |
| M6 | 七屏 UI（VNode 工厂） | ✅ | 每屏单一根节点与 `data-screen`，页面结构和样式分离，按原型对齐视觉，见 §6 |
| M7 | 路由与应用外壳 | ✅ | 8 单测 + 浏览器 14 次跳转 |
| M8 | 配置系统（文件→UI→编辑→写回→热更新） | ✅ | 10 单测 + 双标签页实测（§6） |
| M9a | 靶点属性模型（TargetSpec / 池 / 校验 / 迁移） | ✅ | 15 测试；`Round.spawner.targets` 快照可校验 |
| M9b | 训练会话核心 | ✅ | 接线完成：真实浏览器跑完一局并落库；见 §2 |
| M10 | Canvas 渲染与准星/命中动效 | 🟡 | 内线移动/开火扩散、移动轨迹三种存活策略（按命中分段 / 固定路径长度 / 固定时间）和 1080p 比例缩放、VALORANT 主准星代码导入→预览→训练已接；burst/freeze、4K 真人验收待做 |
| M11 | 音频（命中音导入 / 音量 / 总线） | 🟡 历史（M21 已取代旧回声/slice 默认） | 【历史记录；当前行为见 M21/训练核心：已删除 `echoStrategy`/`slice` 回声与旧回声诊断，有可听音乐只做短时增强，无音乐回退音效包/合成；保留 `echoBoostDb`/`echoBoostMs`】总线 + 单段/五段命中音导入 + 未解锁提示 + 独立命中音量（0–100% 线性；回退音效包上限为音乐通道 −9 dB，有可听音乐时回声以音乐通道为 0 dB 基准并受 1−可听音乐增益削波余量约束）+ 单声接管（旧声 12 ms 淡出）已接；无配乐/音乐静音用五段原录音；有可听配乐改为按最近已播放的可用历史拍点起音回声（强拍中按 120 ms RMS 选最强、平手取较新；1 ms 起音/保持 8 ms/30 ms 降至 30%/末尾 8 ms 收尾，最长 120 ms，无可用拍点近期 100 ms 回退，弱片段有界增强），静音实时同步含跨标签与暂停恢复；每次 hit.meta 记录音源/实际增益/取样/拍点，并自 2026-12-15 起附全路由混音/上下文快照与回声选择/峰值/同步漂移诊断（字段见数据模型 §3.2），语音包待做，不做 ducking。2026-12-15 新增 `echoStrategy`（slice/boost）与短时增强包络（`playHitBoost`，5 ms 起音/25 ms 保持/指数回落、hitVolume 线性缩放、0.98 上限、重触发连续衔接、暂停/静音/重同步/换局取消），策略与参数设置页可配，浏览器验收见 §6，真人听感待验收。 |
| M12 | 行为日志采样与持久化 | ✅ 历史（M22 已取代 V1/60 Hz 默认） | 【历史 2026-12-12：当时为 60 Hz SoA + 事件；当前为 RoundLog V2，默认 120 Hz，旧显式 0/60/120 保留并兼容 V1 只读，见 M22】60 Hz SoA + 事件 → IndexedDB；`Round.logId` 已落库；见 §5 |
| M13 | 校准流程（360° 横扫） | ✅ | 三次划动 + 偏差提示 + 保存；下一局快照携带 |
| M14 | 统计聚合与筛选 | ✅ | 7/30 天筛选、跨局聚合、真实 SVG 趋势、确认清空历史与日志已接 |
| M15 | 端到端门禁与异常处理 | 🟡 | 固定 seed 集成 + 可重跑 E2E（暂停作废/完局落库/筛选）；按条存储/旧数组/清空双标签与写失败注入已验；真实指针命中尚无 E2E 证据 |
| M16 | 工程规范落地 | ✅ | 边界/CI/版本/性能门禁已建；`app/` 会话与结算用例、会话状态机、`Logger` 注入、导入失败走 UI 提示均已落地，见 §10 |
| M17 | 分区设置与训练外观 | ✅ 历史（导航与分区数已由 M25 取代） | 【历史：七分区草稿；当前设置导航为 3 主项 + 「更多设置」5 区（共 8 区），基础 8 个可见高频项 + 折叠区，见 M25】原型已通过；七分区、草稿保存、背景、准星、靶点、试听及本地设置已接，见 §6 |
| M18 | 靶点生成策略与音乐节奏训练 | 🟡 历史部分（M21 已删除 `echoStrategy`；M24/M25 已将位置策略迁为内置 Lua 脚本）；二期阶段 5 完成，用户已确认跟拍手感；stft-2 待实曲复听；M4A 音乐导入仍为当前能力 | 【历史记录：位置策略与 `echoStrategy` 的当前状态见 M21/M24/M25 与 requirements「位置与训练脚本」；仅跟拍手感与 M4A 导入仍为当前验收】跟拍出靶「很合节拍」；旧歌主动迁入与实曲听感待确认，旧缓存由 stft-2 下次自动重算，见 §8.2；首页恢复不依赖设置草稿，冷缓存回写已验；位置策略选项/参数/持久化与「上一靶」相邻语义见需求 §4 与运行时 §4；命中短时增强策略/参数/持久化见 §6 与原型 §3.2，用户实曲确认短时增强效果很好（2026-12-15），见 §8；M4A 音乐导入支持见 §6（2026-12-16，隔离 Edge 真曲验收），仅 AAC 编码 M4A 可用，ALAC 等非 AAC 被拒。 |
| M19 | 进行策略与连续训练 | 🟡 历史（M23 正交模型已取代四策略/`playPolicy`/`playRounds`；M25 已取代设置分区导航） | 【历史记录 2026-12-14；当前结束条件见 M23 的 `durationMode`×`rounds`×`musicRepeat`，设置页无独立「进行」分区】Settings「进行」分区共 8 项导航、四策略与可调单局时长；`durationSec` 10–300 仅 fixed 显示使用，非 fixed 按当前曲目完整时长（Round 快照 1–900 秒、`params.durationSec` 向上取整）；固定/多轮/无尽单曲/无尽列表主路径实跑，退出仅丢当前轮并保留已完成轮；进行分区摘要已缩短为单行（曲名单独显示），tsc 0、tests/ui 3 文件 40 项通过，截图确认无重叠/溢出；未跑非固定无音乐/空库保存错误 UI 与真实曲目加载失败（相关单测覆盖策略/边界/缺音乐）。 |
| M20 | 训练录制与保存 | ✅ | Settings「数据与关于」`recordTraining` 开关（默认关）+ 首帧开录（跨连续轮次一份）/暂停同步/5 分钟上限/结算前停止；`canvas.captureStream(60)` + 原生 `MediaRecorder`，音频输出端抽头（音乐或命中音，不改播放图）；结算「训练录像」卡片与手动下载，Blob 不落库；隔离 Edge 验收通过，限制见 §8 与运行时 §10 |

## 2. M9b 训练会话核心（已完成证据）

**目标**：点「开始训练」后能完整跑一局并落库。

范围：
- 3-2-1 倒数 → 计时 → 结束，时间基准 `performance.now()`。
- 目标生成：`SpawnerConfig` + seeded PRNG；命中即刷新、场上 1 球。
- 靶点池：按 `targetPick` 从 `TargetSpec[]` 抽取；armed 保护期、多段靶、存活期与 `countsAsMiss` 判定（模型已完成，见 M9a）。
- 命中判定：指针在球内、一次点击只算一球。
- 会话状态机：`idle → countdown → playing → paused → result`。
- 结算：组装 `Round`（含 `seed`、`calibration`、`spawner` 快照），`store.rounds.add()`。
- 异常：Pointer Lock 丢失、失焦、Esc。

验收：
1. 60 秒局跑完，`aim:v0:rounds` 新增一条，字段通过 `validateRound`。
2. 命中/空枪/准确率与手工计数一致（测试用固定 seed + 脚本注入点击）。
3. 暂停期间计时与生成冻结；恢复不追帧（复用 `createLoop` 的暂停语义）。
4. 失焦 3 秒自动暂停，`Round.pausedMs` 不进入 `durationMs`（若需要则扩展模型）。
5. 命中记录携带 `targetId` / `targetSpecId` / `tMs`，且 `targetSpecId` 能在本局 `spawner.targets` 中找到。

依赖：M5（loop/pointer）、M3（metrics/validate/prng）、M4（rounds store）。

G0 证据（2026-12-12）：`types.ts` 已冻结 `SessionState / SessionConfig / RenderFrame / Renderer / SessionController / SessionDeps`；`TargetView.x/y` 明确为画布 CSS px。

G1–G3 证据（2026-12-12）：
- S1 合并：`app/spawn.ts` + `app/session.ts`，38 应用测试；S2 合并：`render/*`，15 渲染测试。
- 独立复核（`reviewer`）PASS，并修复其 P3：暂停在倒数阶段丢失数字、清屏未覆盖取整后的物理表面、`rt/tMs` 测试盲区、放宽重试未断言调用次数。
- 早期只支持 afterHit、uniform、static；M18 扩展时序与位置，见 §8.1。
- 浏览器证据：Vite + 真实 Chromium 渲染 800×600（DPR 1.5 → 1200×900），准星描边/内线/外线/点与目标圆位置正确。
- 新增口径：`SessionResult.misses`；HUD 准确率分母 = `clicks + misses`。

S3 接线（2026-12-12）：
- `main.ts`：`playing` 路由挂载 `createSession` + `createCanvasRenderer` + `createPointerInput`；每帧只改 HUD 文本，不重建 DOM；`onEnd` → `buildRound` → 校验 → `rounds.add` → 结算页。
- `app/round.ts`：参数 → `SpawnerConfig` 快照；结果 → `Round`（含 seed/input/calibration/spawner），校验失败不落库。
- `game/input.ts`：Pointer Lock（`unadjustedMovement` 失败回退）、未锁定时点击请求锁定、锁定后相对位移与点击、失锁暂停、双失败提示。
- 失焦 3 秒自动暂停；`Esc` 暂停；`Result`/`Home` 出口销毁会话，未完成局不落库。
- 浏览器证据：10 秒局（配置 10 s，倒计时 3 s）跑完，`aim:v0:rounds` 新增 1 条（`durationMs=10000`、`clicks=0`、`hits=0`、`spawner=sp_from_params`），结算页显示真实用户数据；失焦 3.2 s 后进入暂停，计时冻结在 `00:07` 不再变化。
- 限制：自动化环境未授予 Pointer Lock（`document.pointerLockElement=null`），因此“真实鼠标命中”仍由单元测试覆盖；需真人手感验收。

旧缺口（S3 已关闭）：`rounds.add` 0 处调用、`main.ts` 未接会话、Pointer Lock 未接。

## 3. M10 渲染

范围：
- `src/render/`：Canvas 2D 画布、DPR 缩放、固定逻辑坐标系 1440×900。
- 准星：参数化内线/外线/中心点/描边，误差张开（移动 + 开火），可选精灵层。
- 轨迹：环形缓冲 + 透明度衰减；`prefers-reduced-motion` 关闭。
- 命中动效：marker/ring/burst，3 Hz 闪光的硬上限；粒子池预分配。
- 目标：球体、可选的漂移。

验收：
1. `CrosshairPreset` 的每个字段在画布上有可见效果（逐项截图对照）。
2. 1080p 与 4K 下准星尺寸按 `scaleWithResolution` 缩放一致（像素测量）。
3. 144 Hz 下渲染单帧 ≤ 8 ms（`performance.now()` 采样 300 帧中位数）。
4. 减少动效开启时无轨迹/抖动。

基础版覆盖画布/DPR、目标圆、参数化准星（描边/内线/外线/点）。
命中反馈（2026-12-12）：
- `render/fx.ts`：`DEFAULT_HIT_FX`（cross marker + ring，320 ms）、`impactProgress`、`drawImpacts`；`RenderFrame.nowMs/impacts` 由会话提供（最后 8 次命中）。
- 绘制顺序：目标 → ring → marker → 准星；`prefers-reduced-motion` 只画 120 ms 静态 marker。
- 浏览器截图：三个不同 age 的命中同时可见；marker 两臂垂直，`rotateDeg=0` 为「+」、45° 为「×」。
补充（2026-12-12）：内线移动/点击扩散、16 点/150 ms 衰减轨迹；`prefers-reduced-motion` 关闭轨迹；`scaleWithResolution` 按视口高/1080 缩放。浏览器 1707×943、DPR 1.5 截图见 §6；离屏 Canvas 1080p × 300 帧中位数测得 0 ms（浏览器计时精度约 1 ms，**仅合成单目标基线，不能据此断言 144 Hz 真机达标**）。
离屏 Chromium 4K CSS 画布（3840×2160，DPR 1.5 → 5760×3240）已出图，截图 `%TEMP%/aim-demo-4k-canvas.png`；这是渲染输出，不等于 4K 显示器上的手感或帧耗时验收。未做：burst、freeze/shake、精灵层（无素材需求先不建）、4K 实机截图与真实负载帧耗时。

## 4. M11 音频

范围：`AudioContext` 总线（sfx/voice/master）、命中音导入管线（SHA-256、解码、归一化）、polyphony + retrigger、语音单通道 + ducking。

验收：
1. 导入 wav/mp3/ogg 各一，3 MB 上限与错误提示可用。
2. 连点 90 次不糊（`retriggerMs` 生效），声部数不超 `polyphony`。
3. 首次点击解锁音频；未解锁时 UI 明示静音状态。

状态 🟡（2026-12-12）：
- `audio/import.ts`：文件头嗅探（wav/mp3/ogg）、3 MB 上限、SHA-256 去重 id、解码验证、峰值归一化到 -1 dBFS（增益上限 +24 dB）。
- 素材二进制进 IndexedDB `assets`（按哈希键）；`HitSoundPack` 存 `aim:v0:hitsounds`，归一化增益写进 `pack.hit.gainDb`（不单独持久化 `SoundAsset` 元数据）。
- 设置页：命中音下拉（内置 + 已导入）、`选择文件…`、导入结果提示；`config.updateSettings` 选中后热更新。
- `AudioBus.decodeAudioData/setSamples`：单段或五段导入样本优先于内置 click，按各段 `gainDb` 缩放；解码失败自动退回内置。
- 浏览器实测：构造 100 ms WAV 两次导入 → 仅 1 个 pack/asset（去重），`hs_e00254b728ff` 选中，下一局 `Round.hitSoundPackId` 对齐。
- 未做：语音包、连击层；未解锁提示见下方本次补充。

状态 🟡（2026-12-12，最小闭环）：
- `audio/limiter.ts`：retrigger + polyphony 纯逻辑（6 测试）。
- `audio/bus.ts`：懒创建 `AudioContext`、`unlock()`、LCG 确定性 50 ms click、8 声部/30 ms retrigger（`main.ts` 传入）、抢最旧声部、muted/音量阻塞计数。
- `main.ts`：命中（`session.click() === true`）即 `playHit(hits - 1)`；首次 `pointerdown` 解锁。
- 浏览器证据：`unlock → running`；10 次间隔 40 ms 命中 → `played=10 / blocked=0 / active=0`；muted 总线 `blocked=1`。
本次补充（2026-12-12）：Playing/Settings 提示未解锁、静音/不支持状态；浏览器在设置页首次点击前显示「音频未解锁」，点击后提示清空。未做：语音/ducking/连击层（没有真实语音素材与触发交互，不先造空管线）。
本次五段样板（2026-12-12）：设置页可一次选择用户自备 Kill 1–5 五个文件，按编号排序、逐段验证并保存到同一包；命中计数决定循环段号，第六次回到 Kill 1，空枪不推进，新局归零。`tests/audio/bus.test.ts` 覆盖 1→5→1、单段/内置音效、限流与静音；Chromium 5192 用五段自合成 WAV 实测少一段拒绝、五段选中、刷新后保留选择且 IndexedDB 有 5 个素材，开始训练仍为该包；未通过真人指针验证六次连续命中听感。未导入或分发盖亚原声音频，真实素材及授权仍需用户提供。

## 5. M12 行为日志 / M13 校准

**M12**：`RoundLog` 由 `createSampler` 驱动；`app/log.ts` 量化（1/8 px）+ 二进制编码；`createLogStore` 写入 IndexedDB；prune 保留最近 50 局。

状态 ✅（2026-12-12）：
- 会话按 `Settings.logSampleHz`（0/60/120）采样；每样本 14 B SoA；记录 `spawn / click / hit / miss / pause / resume` 事件。
- `buildRound` 把 `roundId` 对齐到 `Round.id`；`main` 编码后写入 `logs`，成功才设置 `round.logId`，失败保持 `null` 不影响落库。
- 浏览器证据：10 s 局产生 `n=600` 样本、8 616 B、`sampleHz=60`、`logId == roundId`；`logs` 库 1 条。
补充（同日）：
- `inputHz` 改为整局峰值输入事件率（1 秒桶）；浏览器实测 10 次事件 → `inputHz=10`，`logId == roundId`。
- `flags` 已写：bit1 失焦（`document.hasFocus()`）、bit2 按下（mousedown/mouseup）；浏览器实测按住 1.2 s 有 73 个采样带 bit2。
- 派生指标 `model/behavior.ts`：轨迹长度、平均/峰值速度、空闲占比、方向反转、抖动、平均距靶；结算页新增对应 6 项。过冲量未实现。
- 修复真实 Chromium 下的 IDB 事务缺陷：`await` 读请求后在同一事务写入会 `TransactionInactiveError`；put/prune 改为先读事务、后写事务。

**M13**：设置页「开始校准」进入全屏态，累计 `movementX` 求 `pxPer360`，三次取均值，`spreadPct > 5` 提示重测；结果写入 `Settings.calibration`，后续 `Round` 快照携带。
验收：校准后 `cm/360°` 显示为估算值并标注；重载页面后仍保留。

状态 ✅（2026-12-12）：
- `app/calibration.ts`：3 次划动状态机；单次最小位移 200 px、反向取绝对值、偏差 > 5% 提示重测；`measuredAt` 可注入时钟。
- `ui/screens/calibration.ts` + 路由 `#/calibration`：开始第 N 次 → 指针锁定 → 水平 360° → 空格结束；实时显示本次位移与进度。
- `game/input.ts` 新增 `rawMove`（不受锁定影响），校准页用它累计 `movementX`；普通训练不用。
- 保存走 `config.updateSettings({ calibration })`，经 `validateSettings` 校验；设置页立即显示 `pxPer360 / cm/360° / 偏差`。
- 浏览器实测：三次 6000/6100/5900 px → `pxPer360=6000`、偏差 1.4%、`cm/360°≈19.05`；保存后设置页显示；下一局 `Round.calibration.pxPer360=6000`。

## 6. 证据索引

> 历史证据按发生时口径保留；旧 60 Hz/七分区/四进行策略/`position` 字段/`echoStrategy` 与 `slice` 默认已被 M21–M25 取代，当前契约以 §8 与架构/需求文档为准。

| 能力 | 证据 |
|---|---|
| 指针原始增量 | [`tech-stack.md §6.1`](../architecture/tech-stack.md)：`unadjustedMovement` granted，~108 Hz |
| 音频 | 同上：`baseLatency` 10 ms + `outputLatency` 40 ms；8 声部 0.2 ms |
| 日志开销 | 同上：7200 样本 0.7 ms，14 B/样本 |
| 路由 | 浏览器实跑 14 次跳转（home→stats→settings→setup→playing→paused→setup→playing→paused→playing→paused→home→result） |
| 配置热更新 | 双标签页：A 写 0.77 → B 读到 0.77；B 写 0.33 → A 无刷新变 0.33 |
| 测试 | `./node_modules/.bin/tsc --noEmit` 退出 0；`./node_modules/.bin/vitest run` 45 文件 / 440 通过；浏览器脚本 `node --check` 退出 0 |
| 会话核心 | `tests/app` 42 通过：倒数/命中/空枪/armed/多段/到期/暂停/重开/fail-fast/结算组装 |
| M6 / M17 视觉与样式 | 2026-12-13：对照 FigCraft 主帧与设置原型，保留当前功能和配置入口；[样式归属](../design/prototype.md#21-样式归属与改动规则)。边界、双端类型检查、Vite 生产构建通过；UI、流程与训练集成 5 文件 43 项通过。Chromium 1440×900 实点首页 → 配置 → 训练 → Esc 暂停 → 继续 → 结算 → 统计；暂停前后画布靶点和准星像素数一致，调整后结算三个操作都在首屏。390×844 实点首页、配置与设置七分区无文档横向溢出，轨迹开关完整可见。非逐像素比对，未验证真机 360° 校准。 |
| 渲染器 | `tests/render` 15 通过 + Chromium 截图（准星与目标位置正确，DPR 1.5） |
| M10 移动轨迹 | 2026-12-13：设置 → 靶点 → 显示移动轨迹，保留原开关；开启默认按命中分段，空点或漏球不断线。固定路径长度默认 300 px，固定时间默认 150 ms。边界检查、主程序与服务类型检查通过，相关 Vitest 21 文件 267 项通过（含折线裁剪、停顿再动、跨帧命中、旧配置）。Chromium 5247 实点：500 px、800 ms 分别保存刷新回读，非法值拦截；切回按命中分段，中心出靶 2 次点击 2 次命中，第二次命中后旧线清除并从命中点重新起笔。截图：系统临时目录 aim-trail-settings.png、aim-trail-hit.png、aim-trail-hit2.png。 |
| M10 帧路径（瓶颈实测） | 2026-12-13：实测（仓库外报告 render.md/data.md）显示 GPU 路径主线程 0.01–0.04 ms，成本在像素写入：4K 纯色整帧 6.0 ms（clearRect 3.0 + 不透明填充 2.8），带背景图 35 ms（每帧 drawImage 缩放 24.3）。优化为：不透明纯色跳过 clearRect 只写一次（1×1 取色探测 alpha，按背景字符串缓存；半透明/未设色仍清屏）；背景图与亮度层烘焙进同像素尺寸离屏缓存，每帧 copy 整面替换；图未加载完回退旧路径。复测 4K 纯色 6.0→2.9–3.1、4K DPR2 25.7→11.1–12.6、4K 带图 35→6.0–6.8，1440 无退化；纯色/带图像素 diff 均为 0。`tsc` 双端 0、边界检查通过、全量 45 文件 450 项通过；Chromium 5265 实局截图 bg14-round-default-opaque.png、bg10-round-image-persisted.png。未测 GPU 内部光栅与真机 144 Hz。 |
| 端到端 | 10 s 局落库 1 条（durationMs 10000，spawner sp_from_params）；失焦 3 s 后暂停且计时冻结 |
| 输入 | `tests/game` 17 通过：原始增量回退、锁定判定、点击/暂停、锁失败提示、峰值频率 |
| 行为日志 | 10 s 局：600 样本 / 8 616 B / 60 Hz；`logId == roundId`；编码往返测试通过 |
| 日志增强 | `inputHz=10`（峰值桶）；按住 1.2 s 有 73 个采样置 bit2；结算页显示 6 项轨迹指标 |
| IDB 事务 | 真实 Chromium 复测通过（修复前 put 静默失败、`logId` 为 null） |
| 命中动效 | 浏览器截图：3 个 age（0/120/240 ms）的 ring+marker 与准星/目标同帧正确；reduced-motion 单测 |
| 命中音 | 浏览器：`running`，10 次命中 `played=10 blocked=0`；muted `blocked=1`；声部归零 |
| 真实应用 | 10 s 局：canvas 挂载、计时 00:09、结算落库 1 条，无页面错误 |
| 校准 | 三次划动 6000/6100/5900 → `pxPer360=6000`、偏差 1.4%；保存后下一局快照携带 |
| 命中音导入 | 100 ms WAV 导入两次 → 1 pack/1 asset（SHA-256 去重）；选中 id 与下一局快照一致 |
| 会话状态机 | `tests/app/flow.test.ts` 5 项：转移表、拒绝表（9 组）、restart、深链 sync、退订；浏览器 5444：开始→Esc 暂停→Esc 恢复→10 s 结算，重开/退出/调整参数三条支路均正确落路由，无 `flow.event_rejected` 告警 |
| 会话配置组装 | `tests/app/session-setup.test.ts` 5 项：普通/间隔/音乐模式、鼓点缺失返回文案、旧 IndexedDB 曲目不写节奏快照 |
| 结算落库 | `tests/app/round-persist.test.ts` 4 项：日志写失败降级但成绩保存、关闭保存历史不写盘、校验失败不写盘 |
| 日志注入 | `tests/app/logger.test.ts` 4 项：结构化细节、sink 抛错不打断、环形保留、`errorText`；边界脚本拒绝 `alert(` 与 `logger` 之外的 `console.*` |
| 配置导入提示 | `tests/app/config-file.test.ts` 4 项：失败文案只列前三条并计数、读文件失败记 error；浏览器实测导入非法 JSON 后设置页出现「配置导入失败：…另有 17 项问题」，无阻塞弹窗 |
| Kill 1–5 五段样板 | `tests/audio/import.test.ts`：缺段/重复/坏音频拒绝；`tests/audio/bus.test.ts`：第 1–5/6 次选 1–5/1，单段/静音/限流；Chromium 5192 五段自合成 WAV 实导入 5 个不同 asset、刷新仍选中 `hs_seq_e24a55f5851b` 并进入训练，截图 `%TEMP%/ego-browser-shot-946801.png`；未测试盖亚原声及真机连点。 |
| 准确率一致性 | 模型测试：0 点击、空枪、到期漏球及旧局未知计数；新局 `Round.misses` 落库，旧局可能有到期漏球时准确率为 `—`；跨模块固定 seed 命中+空枪→组局→落库→历史准确率 50% |
| VALORANT 主准星导入 | `tests/model/valorant-code.test.ts` + Chromium 本地服务 5191：可见内线横纵长度不同仍报错；洋红主准星可保存并用于训练。用户提供的黑色中心点代码在 Chromium 5192 实测预览可保存、训练背景 RGB(119,119,119)、中心点 RGB(11,11,11)；截图 `%TEMP%/ego-browser-shot-721180.png`。ADS/狙击镜忽略，预览为近似效果。 |
| 默认命中音 | Chromium 5198 新设置页显示「内置 · 盖亚的复仇（1–5）」，五个 WAV 请求均返回完整字节，无解码错误提示；`cmp` 与用户分段文件逐一相同。类型检查及 14 文件 126 项相关测试通过，未真人试听。 |
| M17/M18 | 2026-12-13：`tsc --noEmit` 通过，Vitest 受影响区域及输入共 29 文件 293 项通过。Chromium 5217 实点七区，恢复默认时 DPI 草稿 800、持久值仍为 1400；保存后生效。导入图片、5.wav，刷新后音乐仍在、波形可见；24 px 半径同步准备页。实跑固定间隔设置、音乐模式开局、Esc 暂停及恢复；未验真人合拍。截图 `%TEMP%/ego-browser-shot-319377.png`、`ego-browser-shot-051361.png`。 |
| M18 二期设计依据 | 用户确认试听效果可接受，不要求逐拍精准；未提供逐拍标签，不据此推算精确率。静态核对 `SettingsDraft`、`TrainingMedia`、`TrainingMusic`、`mountSession`、`scheduledSpawn`、`buildRound`、迁移、集成与 E2E 脚本，见 [接入设计 §1](../architecture/music-integration.md)。不是新服务或二期训练的运行证据。 |
| M18 阶段 0 · 曲库原型 | 2026-12-13：FigCraft MCP 保存并重开 `%USERPROFILE%/designs/out/fps-training-prototype.figcraft`，页「M18 · 节奏训练评审」共 36 帧、9 个流程起点、149 条跳转，所有帧可达，无悬空目标。按连接表核对 13 条路径，截图检查选曲、试听、异常、移除与删除。仅为原型证据，无真实音频播放、文件操作或服务运行。 |
| M18 阶段 0 · 技术评审 | 2026-12-13：用户通过曲库原型。`AGENTS.md`、[工程规范](../工程规范.md)和[技术选型](../architecture/tech-stack.md)已同步。`tsc --noEmit` 通过；`vitest run tests/model` 9 文件 146 项通过，覆盖旧曲引用、哈希、摘要边界、跳拍、空谱、坏缓存和时基变化。仅验证[数据契约](../architecture/data-model.md)，未运行曲库服务、解码器或资源实测。 |
| M18 阶段 1 · 服务与曲库 | 2026-12-13：`server/` 独立进程 + 同源 `/api/music`；真实验音（MP3/WAV/Ogg）、SHA-256 去重、流式限额、独占与断流恢复、拒绝外部来源与非法路径。根与服务 `tsc --noEmit` 均 0；服务测试 2 文件 10 项通过，受影响区域 25 文件 286 项，全量 35 文件 360 项通过。Chromium 实跑（`node server/launch.ts --test-library`、临时根、合成 6 s WAV）：空库 → 导入 → 试听/暂停 → 保存 → 刷新后仍为当前曲目 → 移除背景后库文件仍在 → 二次确认后永久删除 → 取消丢弃草稿 → 重复导入仍 1 首 → 生成策略「选择音乐 →」进入并取消回到草稿。裸 Vite 只开页面时显示「音乐库或验音工具不可用」+ 重试，不冒充空库，保存与普通训练可用。同轮补了临时根兜底：启动器在关停时删除子进程报告的根，强杀残留在下次启动清扫（实测 2 天前的残留被清、近期的保留）。未验：旧 IndexedDB 曲目主动迁入（无旧数据，仅单测覆盖）、真人听感、资源预算实测。 |
| M18 阶段 2 · 背景播放 | 2026-12-13：Chromium 单标签实跑（隔离临时库、合成 20 s WAV、非跟拍模式）：点「开始训练」到首个音源 `start` 相隔 3039 ms，即倒计时结束后开播；`loop=true`；前台连续 21 s 只有 1 次 `start`，无抖动。Esc 暂停停源；继续从 3.04 s 接续（暂停期间计时冻结）；重开本局在倒计时后从 0 重新对齐；退出本局停源。试听在库内可播，取消与离开设置均停源。第二标签改选曲与音乐音量时，正在运行的一局保持原曲（8 s 缓冲不换）与原增益 0.48；下一局才采用新音量 0。新增 `tests/audio/music.test.ts` 钉住「同步推进不重启、暂停后按会话时间重排并循环」。未做：后台标签节流下的重对齐策略（真实使用会因失焦暂停）。 |
| M18 阶段 3 · 分析与缓存 | 2026-12-13：一期的能量突增换成 Worker 里的 STFT（1024 点 Hann、512 hop）多频带正谱通量，末帧按自相关估速并用相位网格贴拍，静音与无周期噪声直接判「仅背景」。分块 2 s 送入 Worker，不复制整曲；缓存键为曲目哈希 + `stft-1` + 本次解码 `timebase`，不一致才重算。合成鼓点单测：84/120/145 BPM 均在 ±1.5 BPM、拍点落格 35 ms 内，分块与整段结果完全一致，噪声与静音不出拍。Chromium 实跑（隔离临时库）：合成 120 BPM 鼓点得「约 119 BPM · 23 个鼓点」，保存后写 `beats-v1.json`，列表派生「可跟拍」，刷新后行内显示「已缓存拍谱」且不再 PUT；纯噪声 8 s 判「未检测到可靠鼓点」，缓存为空谱、状态「仅背景」。服务端补 PUT/GET `/beatmap`：无令牌或跨来源 403，换曲目、旧算法版本、解码时长不符均 400。修复两处实跑缺陷：拍强度归一化超过 1 被契约拒收；缓存写在曲目入库之前导致 404。未验：进度百分比只在极短片段外肉眼确认（未截到中间值）；真实歌曲的听感与误报仍需用户试听。 |
| M18 阶段 4 · 严格跟拍 | 2026-12-13：排程为「出靶 = 拍 − 提前量」，每靶存自己的 `beatMs`，`Hit.beatOffsetMs` 改为命中 − 该靶鼓点；卡顿拖过的拍整拍跳过、不补靶。固定间隔模式保持原「新靶替换旧靶记漏球」。单测覆盖拍前出靶与负偏差、暂停不推进拍、过密整拍跳过。Chromium 隔离 30 s 局（120 BPM 缓存拍谱、画布中心、每 2 拍出靶）：中心连点 29 命中 / 0 漏，偏差 −193…+72 ms；全程不点 0 命中 / 29 漏。 |
| M11 双静音 | 2026-12-13：`Settings.audio` 增加 `hitMuted`（音效分区）与 `musicMuted`（背景分区），`muted` 仍为总静音。Chromium 隔离实跑：只开背景静音时音乐增益为 0；只开命中音静音时音乐增益仍为 0.48，音效分区提示「命中音已静音」；两个开关分别保存、互不改写。`tsc` 双端通过，`vitest` 36 文件 377 项通过。 |
| M11 命中音混音（用户反馈） | 2026-12-13：用户实测盖亚录音有底噪、比音乐响、重尾盖住音乐。离线处理在仓库外 `%USERPROFILE%/AudioWork/aim-demo-gaia-hit-2026-12-13`（原始录音保留，处理后可复现）：滤波降噪、五段由 1.7–4.8 s 压到 0.17–0.18 s，峰值 −5.7…−8.1 dBFS、RMS −17 dBFS、无削波，>300 Hz 强泛音偏差 ≤2%。应用侧新增「命中音量」（默认 50%；100% 仍是音乐通道的 −9 dB，随本局实际音乐增益缩放，无音乐时按主音量独立播放），旧声接管淡出 12 ms，音乐全程不 ducking。边界检查、双端类型检查通过；本轮受影响 15 文件 133 项 Vitest 通过。Chromium 隔离实跑：音乐通道 0.48，命中 100% 为 0.1518（约 −10 dB）、试听 50% 为 0.0759，旧声 ramp 12 ms，命中期间音乐 source 无 stop；命中音量 0 时提示「命中音已静音」且不新增增益，背景分区恢复默认不覆盖命中音量。A/B 试听件在同目录 `compare/`。未做：真人复听新旧对比、真机喇叭响度。 |
| 旧固定回溯版，已由历史拍点起音版取代；原记录保留：命中回声（2026-12-14） | 前端/服务 tsc、边界检查、tests/{audio,app,integration,ui} 25 文件 210 项通过（含低增益、静音、曲首/循环、连击、暂停恢复）。隔离 Edge + Vite 5217 实点设置→音效；独立音频页用实际 TrainingMusic 和 48 kHz 合成曲做差，120 BPM 段回溯 125 ms、空拍谱 100 ms，尾段与原曲差值 RMS 均为 0，暂停后静音。未做真人命中听感验收。 |
| 历史拍点起音回声（2026-12-14） | 按实际已播放拍点（≤4候选/近2.5s，拍点后≥120ms，4ms预卷，最长120ms；静音跳过、弱拍≤4×且调度后采样峰值≤传入增益），2.5ms起音/衰减至1%/8ms收尾，无拍或首拍前近期≤100ms回退；历史跨暂停保留、新局/换曲清空。双端tsc、边界检查、tests/{audio,app,integration,ui,model,store} 39文件438项通过。隔离Edge+临时曲库真实UI与指针锁定实测：运行/暂停及跨标签保存音乐+命中静音时musicGain 0.48→0、PCM归零，取消命中静音播Gaia，取消音乐静音淡出Gaia恢复0.48且下次命中只走echo；真实60s整局IndexedDB日志hit.meta依次echo(beatMs1749/offset1745)/silent(muted)/pack(hs_gaia,sampleIndex2)/echo(beatMs10752)。浏览器真实音频图实测精确拍后选择当时已完整播放拍点并渲染非零回声、弱拍峰值受限、循环接缝、暂停恢复与新局清历史；未做物理扬声器/真人听感验收。 |
| 回声增益控制变量与上限修正（2026-12-14） | `echoHitGain` 以可听音乐为 0 dB 基准：`audibleMusic = clamp01(musicGain)`，`base = min(clamp01(master), audibleMusic)`，`ceiling = min(base, max(0, 1 − audibleMusic))`，再乘 `clamp01(hitVolume)`；总静音/命中静音/无音乐为 0；回退音效包/click 仍用 `hitVolumeGain`（相对音乐通道 −9 dB）。基线主音量 0.8、音乐 0.6、命中 100% → `audibleMusic = 0.48`，回声增益 0.48（旧 −9 dB 为 0.17031，新比旧高 9 dB）；保证样本峰值 ≤ 传入增益，最坏单位峰值音乐 + 回声 ≤1。双端 tsc、边界检查退出 0，tests 39 文件 443 项通过。隔离无头 Edge + Vite test-library（实际 TrainingMusic + echoHitGain，OfflineAudioContext 合成 M1/M3，2.392 s 命中）：旧 −9 dB M1/M3 回声 RMS120 −37.29/−37.13 dBFS、相对同窗 −9.59/−3.38 dB；新 0 dB −28.29/−28.13 dBFS、相对同窗 −0.59/+5.62 dB；残差峰值 0.1924/0.2005，合成峰值 0.3744，clip/nearClip 均 0。其它因素（旧 −9 dB）：4 候选最强源比最新源高约 3.4 dB，旧四分之一拍 −40.69 dBFS（比最强候选低 6.96 dB）；60/120/180 ms 包络仅差 2–4 dB；音乐密度是主要掩蔽因素。新听感件：`%TEMP%/aim-echo-distinct-20261214/listening-new-0db`（旧 sweep 同父目录）。仅合成音频、非真实曲库/用户歌曲，未做物理扬声器/主观听感；本轮只改增益控制，候选/包络/弱片段归一化未改；真实 IDB 旧记录 2 局/150 命中无 hit.meta（诊断前），无真实整局逐命中证据。 |
| 命中回声诊断插桩（2026-12-15） | `attachHitDiagnostics` 为 echo/pack/click/silent 全部路由附 `musicGain`/`masterVolume`/`musicVolume`/`hitVolume`/`muted`/`hitMuted`/`musicMuted`/`contextState`/`sampleRate`/`baseLatencyMs`/`outputLatencyMs`/`hasSource`，并附 `syncDriftMs`/`syncRestarts`（当前 `contextDiagnostics` 始终提供，无上下文/未同步为 0），原字段优先保留；成功回声附 `echoBase`/`chosenType`(strong|weak|fallback)/`candidateCount`/`peak`/`rms`/`boost`/`playheadMs`/`playedStartMs`/`chosenOccurrenceMs`/`chosenAgeMs`/`outputPeakEstimate`/`analysisBpm`/`beatCount`/`beatCached`/`syncDriftMs`/`syncRestarts`，静音回声附 `echoBase`（有限时）与 `contextState`。`sync()` 记录保持源时的 `syncDriftMs=((now−started)×1000−elapsedMs)`，重启/新局/清理归零并计数 `syncRestarts`。舍入：峰/RMS/输出峰值 6 位有效数字，时间/漂移 1 位小数，boost/延迟 2 位小数；随 `RoundLog.events[hit].meta` JSON 头往返，不新增列或 schema。双端 `tsc --noEmit` 退出 0、边界检查通过、全量 vitest **48 文件 579 项通过**。 |
| 回声瞬态增强（2026-12-14） | 候选扫描全部 ≤4 个近期拍点（近 2.5 s、拍点后 ≥120 ms、跳过峰值 <0.004）：强拍（峰值 ≥0.25）中按 120 ms 片段 RMS 最大选取（严格 >，平手保留较新；无强拍保留最近弱拍；无可用拍回退 ≤100 ms 近期历史且不带 beatMs）。正常 120 ms 包络改为 1 ms 线性起音 → 保持到 8 ms → 30 ms 指数降至 0.30×峰值 → 指数降至 1%（duration−8 ms）→ 8 ms 线性收尾；`release = min(8 ms, 0.25 × duration)`，短片段前三个时间点按 `preScale = min(1, 0.8 × (duration − release) / 30 ms)` 压缩保持单调；峰值归一化/增益/限流不变。双端 tsc、边界检查通过，tests 39 文件 444 项通过。隔离 Edge UI 实测主音量/命中音量 0–100% 滑块与保存：基线 .8/.6/hit 1 回声增益 .48，hit .5=.24，master .5→.3，master .5/hit .5→.15；回退音效包保持 −9 dB；命中音量 100% 相对音乐 ≤0 dB 且可被削波余量进一步压低。生产浏览器模块 OfflineAudioContext 验证（基线增益 .48，命中 2.392 s 合成 M1/M3）：选中强拍 1749 ms（非最新 2251），meta `{audio:echo,gain:.48,offsetMs:1745,beatMs:1749,durationMs:120}`；M1 残差峰值 .3671，RMS 0–20/20–60/60–120 ms −16.05/−28.94/−52.51 dBFS，起音 20 ms 较同时音乐 +11.86 dB，合成峰值命中窗 .3934，clip/nearClip 0；M3 峰值 .3744，RMS −15.92/−28.80/−54.69，起音 +17.56 dB，合成峰值 .3923，clip/nearClip 0；较此前 0 dB + 最新候选 + 旧包络的起音 M1/M3 6.89/12.70 → 11.86/17.56 dB。旧 A/B/C 方案实验产物仅在临时目录，C 并行 punch 被否决。最终听感件：`%TEMP%/aim-echo-distinct-20261214/listening-final-a-b/`。仅合成/离线验证，非真实歌曲或物理听感，未做扬声器/真人听感验收。 |
| M6/M11 需求缺口 | 2026-12-13：按需求审计补齐三处。训练/暂停路由禁止右键菜单与文本选择，其它页面不受影响（Chromium 实测设置页 `user-select: auto`、右键 `defaultPrevented=false`、准星输入框可全选/删除/粘贴）；原始输入与普通锁定双失败自动进入 Paused 并显示「指针锁定失败：点击继续后点击画面重试」，继续后可重试，重复失败不叠加文案；退出本局改为二次确认，取消保持暂停。新增/更新 input、paused 屏与 flow 单测；`tsc` 双端 0、边界检查通过、全量 45 文件 442 项通过。Chromium 5261 隔离任务空间实跑：右键 `defaultPrevented=true`、拖选为空、暂停卡片提示与四按钮完整、390×844 无横向溢出；截图 `%TEMP%/aim-req-fixes/paused-lock-failure.png`、`playing-no-context-menu.png`。真实系统锁定拒绝仍待真人验收。 |
| 真人跟拍手感（用户确认） | 2026-12-13：用户在自己导入的曲目上手测一局，反馈「生成很合节拍」。这是 M18 二期的核心验收项，此前只有自动化证据；仍未验证的是旧 IndexedDB 曲目主动迁入，以及分段实曲抽听。 |
| M18 阶段 5 · 结算与历史 | 2026-12-13：`Round.rhythm`（`trackId/displayName/analyzerVersion/targetsShown/windowMs`）随局快照写入，普通局不写；合拍率 = 落在 ±80 ms 的命中 ÷ 实际出靶数，与空间准确率分开；偏差中位数与绝对偏差 P90 由命中派生，不落库。Chromium 隔离实跑（临时库、合成 120 BPM、中心出靶、一直存活）：密集点击 26 命中 / 283 点击，合拍率 **96.2%（25/26）**，中位数 7 ms、P90 62 ms；结果页、统计表（新增「合拍率」列与「跟拍」标签）一致。随后切回普通模式移除并删除曲目，统计页仍显示 4 局与各自合拍率。普通局跑完结果为「命中 0 · 点击 0」，落库无 `rhythm`。另修两处：背景保存后立即切分区的异步竞态会误报「没有可用鼓点」（改为保存前等待恢复），以及**长曲周期量化漂移**——旧实现把 120 BPM 估成 47.468 帧（506 ms），60 s 以上累计漂移让半数拍落到搜索窗外，长曲被判「未检测到可靠鼓点」；改为细网格周期拟合后 120 s/600 s 均得 120.0 BPM、239/1200 拍。10 分钟 48 kHz WAV 分析 2.3 s，JS 堆 4.9→115.1 MiB（含整曲解码缓冲）。`tsc` 双端 0；`vitest` 38 文件 390 项通过。 |
| M18 阶段 4 · 存活策略（用户反馈） | 2026-12-13：用户实测反馈「靶点出现一会儿就消失」。把到期从固定的「拍后 120 ms」改为设置里的存活策略，三选一并可调：固定时长（默认 1200 ms，200–10000）、保持数量（同屏 N 个，出靶时 FIFO 淘汰最老未命中靶，1–20）、一直存活（到命中为止）。`Preferences.aliveMode/aliveMs/aliveLimit` 随第 4 分区保存，引擎侧写入 `spawner.timing.lifetime` 快照，历史可还原。单测新增 3 项（时长到期、FIFO 淘汰、跨拍存活）。Chromium 实跑同一 120 BPM 局：保持数量 3 时同屏 3 个靶；固定时长 1200 时同屏 1 个；一直存活 7 s 后累积 4 个。未配置策略时引擎仍退回旧单靶行为，兼容既有测试与历史回放。 |
| M17 十字线 | 用户外线原码加入 `tests/model/valorant-code.test.ts`。类型检查及 85 项相关测试通过；Chromium 5221 导入后仅显示黑色外线（长 4、宽 3、间隙 2、不透明度 1），启用内线、改外线长 8，保存刷新后仍保留。截图 `ego-browser-shot-782164.png`。 |
| 准星预览对比度 | Chromium 5193 实测粘贴即更新：亮青色大间隙准星为黑底 1×；用户的 1 px 黑点为白底 12×，中心 RGB(0,0,0)，DPR 1.5 下覆盖 18×18 物理像素。完全隐藏的准星提示并禁用保存。截图 `%TEMP%/ego-browser-shot-185004.png`。 |
| 输入回退 | `tests/game/input.test.ts`：原始输入拒绝→普通锁定成功触发重新校准，保存 manual 后跳过原始输入请求以避免校准循环；双失败提示；真实鼠标回退仍待验收 |
| 真人手感 | 用户实测反馈：检查清单 1–3 通过——真实鼠标锁定并命中/空枪、Esc 暂停恢复与失焦暂停、完成局结算及历史新增/中途退出作废；未提供设备、浏览器、逐项计数，原始输入拒绝回退及 4K 未验。 |
| 渲染增量 | `tests/render` 覆盖扩散、轨迹与缩放；Chromium 1707×943、DPR 1.5 显示目标和准星；离屏 3840×2160 CSS 画布、DPR 1.5 得到 5760×3240 PNG；1080p 离屏合成 300 帧中位数 0 ms（计时量化，非真机性能门禁） |
| 音频解锁提示 | 浏览器设置页首次点击前「音频未解锁：点击页面启用声音」，点击后提示清空 |
| 筛选与趋势 | 浏览器脚本：7 天筛选 `aria-pressed=true`、SVG namespace 正确、跨局聚合显示；截图 `%TEMP%/aim-demo-stats-e2e.png` |
| 数据清除 | `tests/store/local.test.ts` 只删应用键且保留同源其它键，拒绝写入会报错；`tests/store/idb.test.ts` 同事务清空 assets/logs；浏览器先取消/后确认分别验收统计页历史清空和设置页全数据重置，最终 `appKeys=[]`。日志库不可用时统计页拒绝假清空并提示。 |
| 可重跑 E2E | `./node_modules/.bin/vite --port 5176 --strictPort --bypass-lock`（与 5175 真人验收服务并存）+ `ego-browser nodejs < scripts/e2e/run.mjs`：暂停计时冻结、退出不落库、10 s 完局新增 1 条、返回首页/筛选、取消/确认清空与日志清理通过；不含真实指针命中 |
| M18 阶段 3 · STFT 修正（stft-2） | 2026-12-14：FFT 位反转表由 Uint8 改为 Uint16，1024/2048 点均为完整置换，不再截断索引；非末段 `endMs` 对齐下一段 `startMs`，段内缺拍时末拍仍 `< endMs`，`isBeatMap` 可通过；`ANALYZER_VERSION` 升为 `stft-2`。`tests/audio/beats.test.ts` 新增缺拍分段与位反转表完整性，`tests/store/music-library.test.ts` 钉住 stft-1 缓存判未命中；相关区域 39 文件 388 项通过。未做真实歌曲复听，旧缓存下次选曲重算后仍需用户抽听。 |
| M18 阶段 1 · 拍谱恢复与互斥 | 2026-12-14：服务保存拍谱前按需回收本曲 `beats-v1.tmp`（精确文件名、普通文件、单链接、≤4 MiB；启动不扫全库，删除时同样回收）；写入/同步/改名失败都清理本次临时文件；`saving`/`deleting` 同步登记，同曲并发保存与保存/删除冲突返回 409 busy；超大或硬链接残片拒绝删除。`tests/server/library.test.ts` 新增临时残片回收、并发保存、超大/硬链接、保存/删除互斥 4 类用例，服务区域随最终回归通过。 |
| 配置与成绩写入失败提示 | 2026-12-14：`validateTraining` 对 `areaW/areaH` 先做有限数字校验，导入 `"0.5"`/`true` 被拒；`writeJson` 失败改为抛出，`rounds.add` 与预设写入可被上层捕获；`persistRound` 新增 `outcome`（saved/user-disabled/validation-failed/write-failed），成绩写失败不打断结算并在结果页显示「本局成绩未能写入历史…」，主动关闭保存不提示。配置导入从非设置页进入时提示不再被 `beginSection` 清空。`tsc` 双端 0、边界通过、相关 17 文件 142 项通过；隔离临时来源浏览器实点：非法配置导入提示、成绩写失败提示且历史未写、准星预设写失败提示、正常局无提示并落库 1 条。 |
| P2 收口（2026-12-14） | P2 共 35 条：#329 与 #314 同源，本轮合并修复；仅 #319 随 P1 修复，其余合计本轮 33 个独立问题。最终前后端 `tsc --noEmit` 均 0、边界脚本与 `node --check scripts/e2e/run.mjs` 通过；9 个受影响区域（未跑 perf）46 文件 509 项通过。提交前隔离暂存树含 perf 全量 47 文件 504 项通过（原工作区 509 项为历史口径）。 |
| 按条存储与旧数组兼容 | 2026-12-14：所有逐条记录统一为 `{ order: number, value: T }`，键为旧集合键 + `:` + id；旧数组只读合并，同 id 新值覆盖，旧数组同 id 删除/淘汰写 JSON `null` 墓碑；清历史删除旧 `aim:v0:rounds` 及所有 `rounds:` 前缀。Edge 5193 双标签：IDB 20 条日志、新成绩/预设各 40+、旧数组 2 局/1 预设，重载后均保留；写入 210 局后逻辑封顶 200。 |
| 实际流程与故障注入 | 2026-12-14：隔离 Edge + Vite 5187 实点暂停退出不落库、10 s 完局落库、刷新/统计、清历史与清全部取消/确认；对 `aim:v0:rounds:` 注入写失败后结果页显示「本局成绩未能写入历史…」且历史为 0。切歌失败仍可试听原曲；启动时禁止 localStorage 可见初始化失败提示。 |
| UI 5192 | Chromium 5192 实测：半径与生成区域支持鼠标、键盘调整；重置被拒时提示可见；1440/390 宽下图表比例保留，准确率差值以百分点显示。 |
| STFT 分块 5191 | Chromium 5191：45 s 合成 WAV 分块分析进度为 0 / 0.444 / 0.889 / 1，中途取消可中止；不代表真实歌曲听感。 |
| spike 与服务门禁 | spike 复核：指针锁定未确认时不写入成功；音频关闭后结果不被覆盖。服务超时与诊断、`--test-library` 临时库启动/退出隔离测试通过；边界门禁覆盖多行跨层与 `fetch` 调用。 |
| 盖亚原声恢复（2026-12-14） | 五段原录音 1.735–4.833 s；仓库文件和 localhost:5173 五个 WAV 响应（均 200）逐一与原件 SHA-256 相同，双端 tsc 通过，tests/audio 6 文件 56 项通过。未做真人复听。 |
| M18 首页恢复（2026-12-14） | 修复未打开设置时恢复选曲误报 preferences 错误、导致严格跟拍无法保存背景设置。隔离 Edge + --test-library 实点导入合成曲、跟拍、两项静音；首页刷新音频 200、拍谱 404→回写 204，分区分别取消静音并保存，二次刷新拍谱 200，无恢复错误。点击开始 3016 ms 后倒计时结束，Web Audio 运行且新音源连接；非扬声器实听。双端 tsc、边界检查、tests/{app,audio,integration,store} 26 文件 230 项通过。 |
| 靶点最小半径 2px（2026-12-14） | 校验/迁移/配置为 2–40（`TargetSpec` 2–200、`sizeCurve.fromPx` 2–400、`toPx` 1–400），UI 两个半径滑杆 min=2，默认/预设不变；双端 tsc、边界检查、全量 48 文件 553 项通过。隔离 Edge + `server/launch.ts --port 5206 --test-library` 实点：#/setup 滑杆 min=2，键盘 Home/ArrowRight 得 `2 px` 且 localStorage `radiusPx=2`；#/settings 点「靶点」min=2、提示「直径 4 px，圆内均可命中。」，键盘回 2 后点「保存设置」显示已保存且持久值 2。截图与 JSON：`%TEMP%/aim-radius-min-2-accept-20261214/`。 |

| 靶点位置策略（2026-12-14） | `Preferences.position` 扩展 uniform（默认）/center/circle/x/y/distance，新增 `positionRadiusPx` 默认 120、`positionThresholdPx` 默认 200（均 0–10000 整数）；`SpawnerConfig.placement.strategy` 与快照字段 `circleRadiusPx`/`maxDeltaXPx`/`maxDeltaYPx`/`maxDistancePx` 已接；circle 以生成区域中心为圆心，有效半径按区域半宽/半高收窄且始终在区域与画布内；x/y 在可行区间直接采样 `|Δ| ≤ 阈值`，distance 约束欧氏距离 ≤ 阈值、不可行时回退区域内最近点；相邻=按生成顺序的上一生成点（不因命中/过期/淘汰清除），每局开始/重开后首靶不受限，阈值 0 固定坐标/位置；确定 seeded RNG。全量 48 文件 573 项通过（最终标签改动后双端 tsc 与相关 3 文件 50 项亦通过）。隔离 Edge（独立 profile）+ `node server/launch.ts --port 5207 --test-library` 真实点击/键盘实点：#/settings 点「生成策略」→ 分区 4 下拉标签「位置策略」，六选项顺序与标签为 默认随机（区域内）/范围随机（中心圆内）/限制 X 坐标变化/限制 Y 坐标变化/限制与上一靶距离/画布中心（固定）；选 circle 出现「中心圆半径 (px)」默认 120（min 0/max 10000），键盘输入 160 保存后提示「设置已保存，当前分区已生效」且 localStorage `position=circle, positionRadiusPx=160, positionThresholdPx=200`；选 x 出现「相邻 X 坐标最大变化 (px)」默认 200，输入 50 保存后 `position=x, positionRadiusPx=160, positionThresholdPx=50`；y 显示「相邻 Y 坐标最大变化 (px)」、distance 显示「相邻靶最大距离 (px)」（均值 50）；center 隐藏区域字段仅保留延迟滑杆；点「恢复默认」草稿回 uniform/区域 60×60、提示「已恢复当前分区默认值，保存后生效」，保存后 `uniform/120/200`。截图与 JSON：`%TEMP%/aim-position-strategies-accept-20261214/`（evidence.json + 01–10 PNG）。未做真实训练局内各策略手感/分布体感验收。 |

| 进行策略与连续训练（2026-12-14） | 双端 tsc、边界检查退出 0；vitest 40 文件 452 项通过（`%TEMP%/aim-continuous-review-tests-20261214.log`；功能期日志 `.../aim-continuous-tests-20261214.log`）。隔离 Edge + `node server/launch.ts --test-library --port 5203`（两首合成 120 BPM WAV rhythm-B/rhythm-A，库序 B,A，真实 UI 点击/键盘，无用户数据）：Settings「进行」控件、`playRounds` 条件显示、保存 duration 10 与偏好回读；fixed 10 s → 结果 13.685 s、历史 +1 局 10000 ms rhythm A、IDB +1；rounds x=2 首轮约 12.941 s 已落库仍继续进行、计时重置 00:01→00:10，结果 23.569 s、历史 +2 均 10 s rhythm A、IDB +2；endless-single 首轮约 12.930 s 落库并进入第 2 轮，真实画布锁定 + Esc 暂停 → 退出本局确认 → 回首页，仅 1 个已完成轮入库、进行中轮丢弃，保存背景仍 A；endless-list 完成 2 轮 rhythm A→B（各 10 s）并继续第 3 轮约 23 s，网络加载 A/B 音频，退出后历史不增，配置/背景仍 A 且 A 显示当前使用；失败列表 []。未跑非固定无音乐保存错误、空库 endless-list 保存错误（单测覆盖策略/边界/缺音乐校验）及真实曲目加载失败注入，未做真人长时试玩。 |
| 音乐策略按整曲时长（2026-12-14） | `fixed` 仍用 `training.durationSec * 1000`；非 `fixed` 隐藏并忽略已保存的 `training.durationSec`（浏览器用 10 s decoy），`prepareRound` 要求当前曲目已加载，按 `roundDurationMs(policy, fixedMs, music.durationMs) = max(1, round(music.durationMs))` 取整曲精确 ms；`Round.durationMs` 为精确曲目 ms，`params.durationSec = ceil(ms / 1000)`（1–900），`validateRound` 放宽到 1–900 整数，训练设置校验/默认仍 10–300，`migrateParams` 保留。同曲连续轮次 `baseMs` 按精确轮长推进，严格跟拍用 `timelineWindow(baseMs, durationMs)`，无尽列表每首用自身时长；纯辅助函数在 `play-policy.ts`。双端 tsc、边界检查退出 0；vitest 40 文件 457 项通过（`%TEMP%/aim-fulltrack-tests-20261214.log`；model/UI 切片日志 `.../aim-music-round-logs/`）。隔离 Edge + `--test-library --port 5204`（合成 A=4000 ms、B=6000 ms，训练 durationSec=10 decoy，真实 UI）：fixed 显示 durationSec，rounds/endless 隐藏并显示整曲时长文案；fixed + A 仍 round durationMs=10000/sec10、结果 12968 ms；rounds x=2 + A 首轮约 6.89 s 已落库仍继续，结果 10.88 s，两轮 durationMs=4000/sec4 rhythm A；endless-list 保存 A 4000/sec4 → B 6000/sec6 后进入第三轮，网络加载 A/B，退出保留背景 A；endless-single A 4000/sec4 落库后进入下一轮，退出保留 A；failures=[]。证据 `%TEMP%/aim-music-duration-accept-20261214/acceptance-evidence.json`。进行分区摘要已缩短为单行（如「同曲 2 局 · 每局整曲时长」），曲名单独显示；tsc 退出 0、tests/ui 3 文件 40 项通过；隔离 Edge 截图 `%TEMP%/aim-preview-fix-20261214/settings-playing-rounds-fixed.png` 确认无重叠/溢出。未跑可选保存错误/真实曲目加载失败注入及真人长时试玩。 |

| 命中短时增强策略（2026-12-15） | `Preferences.echoStrategy=boost` + `echoBoostDb`（0–12，默认 6）+ `echoBoostMs`（50–400，默认 150，始终校验）；`settings-draft` 音效分区独立拥有默认/保存/恢复默认；`hitBoostFactor`（hitVolume 线性缩放、静音/0 dB→1）、`capMusicBoost`（上限 0.98、不压低已有增益）、`musicBoostGain`/`boostClipped`；`TrainingMusic.playHitBoost` 在音乐增益节点做 5 ms 起音/25 ms 保持/指数回落包络，重触发从当前保持值连续衔接并重新计时，`stopEcho`/`setVolume`/`sync` 重启/`clear` 取消并落回基准；路由 `channelGain>0` 时 boost→playHitBoost（倍数≤1 记 silent/gain），slice 保持回声切片，`channelGain=0` 回退音效包；meta `audio:"boost"`、`gain`、`boost`、`boostDb`、`durationMs`、`boostClipped` + 全路由诊断。双端 tsc、边界检查、全量 vitest 48 文件 595 项通过（一次无关 perf 计时抖动重跑通过）。隔离 Edge（CDP 9339）+ 独立 `node server/launch.ts --port 5209 --test-library` 实点 #/settings→音效：默认 slice 隐藏 boost 字段；切 boost 出现「短时增强增益 (dB)」默认 6（0–12）与「短时增强时长 (ms)」默认 150（50–400）；输入 8/200 点「保存设置」提示「设置已保存，当前分区已生效」，localStorage `aim:v0:settings` 的 preferences 为 `echoStrategy=boost, echoBoostDb=8, echoBoostMs=200`；刷新后 select 与字段保持 8/200；切回 slice 隐藏字段并保存为 `echoStrategy=slice`；「恢复默认」草稿回到 slice 且未改已存配置；截图与 evidence 见 `%TEMP%/aim-hit-boost-accept-20261215/`（更新音效副标题后以隔离 Edge CDP 9340 + port 5210 复验，截图 `07-settings-sound-subtitle.png` 追加至 evidence.json）。用户实曲试听确认短时增强效果很好（2026-12-15），默认保持 `slice`，暂不改代码。 |
| 训练录制与保存（2026-12-15） | 实现：`Preferences.recordTraining`（默认 false，分区 7 草稿/保存/恢复默认；`defaultPreferences`/`withFieldDefaults` 补默认，`validateSettings` 布尔校验）；`src/audio/recording.ts`（`createRecordingController`、MIME 回退 vp9/opus→vp8/opus→webm→mp4、5 分钟上限、暂停/恢复/丢弃/Blob URL 清理、失败与无音轨提示）；`main.ts` 首帧启动、结算前停止、restart/quit/路由/`pagehide` 丢弃；`TrainingMusic` 与 `AudioBus` 增加 `createRecordingTrack()`/`stopRecordingCapture()` 输出端抽头，不改播放行为；`result.ts` 训练录像卡片与下载按钮，`settings.ts` 开关与说明。测试：双端 `tsc --noEmit` 0、边界检查通过、全量 vitest 49 文件 613 项通过。浏览器验收：隔离 Edge 159 无头 + `node server/launch.ts --port 5211 --test-library` + 独立 profile（不碰用户目录/5173）；「录制训练」默认关闭→勾选保存（`recordTraining=true`）；合成 WAV 经 UI 导入 test-library 并选用；固定 10 s 局；结算卡片 `aim-recording-20261215-233603.webm · 248.7 KB · 0:10`，真实下载 254671 字节、MIME `video/webm;codecs=vp9,opus`、Blob URL fetch 200；暂停/恢复局冻结计时 00:09 并暂停 1.5 s 后恢复完成，下载 174051 字节，ffprobe VP9 1410×805 + Opus 48 kHz 立体声、9.95 s（暂停不计入）；关闭录制后同局无卡片/下载按钮/提示；应用 console 错误与异常为空（唯一 `ERR_FILE_NOT_FOUND` 来自验收脚本对已 revoke Blob 的探测）。证据：`%TEMP%/aim-recording-accept-20261215/`（`evidence.json`、`shots/settings-recording-toggle.png`、`shots/result-recording.png`、`shots/result-no-recording.png`、`downloads/aim-recording-20261215-233603.webm`、`downloads/aim-recording-20261215-233618.webm`）。限制：录像仅当前结算页内存 Blob，不持久化；仅录画布与启动时单一音源；未做真人长时连续轮次录制与录音内容听感复听。 |

| M4A 音乐导入支持（2026-12-16） | 实现：客户端 `settings.ts` 两处音乐文件入口 `accept` 含 `.m4a`，`music-selection.ts` 接受 `.m4a` 扩展名或音频 MIME（`mp4/x-m4a/m4a`），类型错误提示「请选择 MP3、WAV、OGG 或 M4A 音乐」，限制保持 64 MiB / 15 分钟，背景提示改「MP3、WAV、OGG、M4A · 单曲最多 64 MiB，最长 15 分钟」；服务 `media.ts` ffprobe/ffmpeg `-format_whitelist mp3,wav,ogg,mov,mp4,m4a`，容器名含 `mp4`/`m4a` 归为 `m4a`，M4A 仅接受恰有 1 条 AAC 音频流，拒绝真实视频流、多音轨与非 AAC（封面 `attached_pic` 除外），`library.ts` 允许 `source.m4a`，`service.ts` MIME `audio/mp4`，`model/music-library.ts` 校验 `format` 接受 `m4a`，不支持提示「仅支持 MP3、WAV、OGG 或 M4A 音乐」。测试：`tests/app/music-selection.test.ts`、`tests/server/*`、`tests/model/*`、`tests/store/*` 等更新/新增；双端 `tsc --noEmit` 与边界检查通过；全量 vitest 49 文件 618 项通过（2026-12-16）。浏览器（隔离 Edge headless + `node server/launch.ts --port 5217 --test-library` 临时库，输入 `%USERPROFILE%/Downloads/Growl.m4a` 只读）：背景面板输入 `accept=.mp3,.wav,.ogg,.m4a`，库路径提示「MP3、WAV、OGG、M4A · 单曲最多 64 MiB，最长 15 分钟」；经 CDP `DOM.setFileInputFiles` 上传后卡片显示 `Growl.m4a / 3:27 · 约 180 BPM · 624 个鼓点`，库行 `3:27 / M4A · 已缓存拍谱 · 可跟拍`；点击「保存设置」提示「设置已保存，当前分区已生效」，`localStorage` 的 `musicId=library:a6fdd846…0d9`、`musicName=Growl.m4a`；`GET /api/music/tracks` 返回 `format:"m4a"`、`sizeBytes:4622818`、`durationMs:207934.708…`（约 207935）、`analysis.status:"rhythm"`；临时库含 `source.m4a`、`meta.json`、`beats-v1.json`；刷新后仍显示当前使用 `Growl.m4a`（`3:27 / M4A · 已缓存拍谱`）与 `约 180 BPM · 624 个鼓点`；点击「试听歌曲」后显示「正在试听」且按钮变为「暂停试听」，无错误提示或控制台异常。截图与 JSON 位于 `%TEMP%/aim-m4a-accept-20261216/`（`settings-m4a-selected.png`、`settings-m4a-saved.png`、`evidence.json`）。未验：浏览器中 ALAC 等非 AAC 文件的拒绝（仅服务单测覆盖）；真人扬声器听感（仅确认状态切换无报错）。 |
| M21 减法与结算可靠性（2026-12-16） | 代码：`src/audio/music.ts` 删除回声切片/旧诊断采集，仅保留短时增强包络；`src/audio/hit-gain.ts` 删除回声增益；`src/model/types.ts` 移除 `Preferences.echoStrategy`；`src/app/{config,settings-draft,round-persist}.ts` 与 `src/store/migrations.ts` 迁移旧配置；`src/main.ts` 路由改为 `channelGain>0` 时 `playHitBoost` 否则音效包/click，`handleRoundEnd` 用 `queueRound` 且只保留队尾，缓存更新加 epoch/run 守卫；`ui/screens/settings.ts` 直接展示增益/时长。验证：`tsc --noEmit` 主/服务均 0，`node scripts/check-boundaries.mjs` 通过，`vitest run tests/{audio,app,store,model,ui,integration}` 41 文件 505 项通过；隔离 `node server/launch.ts --port 5267 --test-library` + ego lite 真实点击/按键：音效分区副标题含短时增强、无 `echoStrategy` 控件、键盘 `Home`+70×`ArrowRight` 得 `hitVolume=0.7`、`echoBoostDb=9`/`echoBoostMs=200` 保存持久化、`hitMuted` 二次保存回读、试听按钮可点、进行分区保存 10 s 后开始训练至结算页、历史新增 1 条 `durationMs=10000`，无提示错误。未做真人扬声器听感。下一步：M22 RoundLog V2。 |
| M22 RoundLog V2 与导出（2026-12-16） | 实现：`src/model/types.ts` 新增 `RoundLogV2/V1`、`LogTargetRow`、`LogEventV2`、`RoundLogSettingsSnapshot`、`Round.runId`、`SessionConfig.runId/settings/dpr`；`src/app/log.ts` V2 列连续编解码（准星 `tUs/x/y/flags` 13 B 点、靶点 8 列 27 B 行、事件 UTF-8 JSON）+ 严格校验 + V1 连续 7 列解码 + `snapshotLogSettings` 白名单；`src/app/session.ts` 记录全部靶点生命周期、自然到期/截断分类、真实到期时间、不取模 u32 ID、点击/命中位置、暂停恢复、每帧单采样与 `droppedSamples`；`src/model/behavior.ts` V2 归一化→CSS px/靶点行在场；`migrations.ts` 默认 120 Hz 保留旧 0/60/120、保留 `runId`；`round.ts/persist` 对齐 roundId/runId/有效设置；`log-export.ts` 枚举状态并生成 ZIP；`settings.ts/main.ts` 采样率下拉与导出按钮/状态提示。测试：`tests/app/log.test.ts`（含手写真实 V1 三样本 distinct 列/旧 echo+boost meta fixture 与坏文件）、`tests/app/log-export.test.ts`（状态计数/ZIP 解析/重名清洗）、`tests/app/session.test.ts` M22 六项、`tests/model/behavior.test.ts` V2+V1；双端 `tsc --noEmit` 0、边界检查通过、42 文件 519 项通过。浏览器（隔离 Vite 5270 + ego-lite 新 origin）：默认 120 Hz；10 s 局 IDB 中 V2 1200 样本/1 靶 reason 4/runId；首次导出下载 `aim-logs-20261216T053441.zip` 页面显示已导出 1、缺失 0、损坏 0、范围 1；关闭日志再跑 10 s（logId=null）；第二次导出 `aim-logs-20261216T053455.zip` 显示已导出 1、缺失 1、损坏 0、范围 2；两 ZIP 经 Python `zipfile.testzip()` 均为 null，manifest totals/retention/round status 与 `.aimlog` 的 `AIML`/v2/头字段（18055 B、1200 样本、1 靶）核对通过。未验：海量真实旧 V1 数据批量读（仅单元 fixture）、真人长时间日志；Lua 脚本 ID/hash 仅预留 null。 |
| P1 架构收口与 Lua 重启（2026-12-16） | 模块结构：`src/app/play-controller.ts`（`PlayController` 独占 run/epoch/launchToken/transition/deferRestore、列表轮换与 prepare/launch 排序、round-end 累计、取消清理、最终结果编排；导出 `recreateScriptForRound` 处理重启脚本同一性/过期清理）与 `src/app/round-results.ts`（`RoundResultManager` 独占按 run 串行 `queueRound`、历史缓存前插/上限与 epoch 守卫、最终 `lastResult/lastRunSummary`；`accumulateRunTotals`/`summarizeRunTotals` 总计数口径）；`main.ts` 保留路由/DOM/输入/音频/设置/会话创建与脚本加载接线，2775→2560 行。Lua 重启：`launchRound` 传 `recreateScript` 闭包，使用初始请求脚本名（非运行器裸 id）、原配置参数/种子与 `startRoundScript`（重验本地同意与 SHA-256；bundled 映射裸 id），session 旧/迟到 runner 释放与 `scriptId/hash` 一致性校验由 session 负责；暂停重开经控制器 `restartPaused` 去重重叠、调用异步 `session.restart()`、`presentRestart` 重绑视图并在 route/run 变化后忽略过期结果，失败走既有 `onScriptError` HUD 与回退。测试：新增 `tests/app/play-controller.test.ts` 12 项（单轮、多轮 baseMs/汇总、列表切歌/跳过/空库、准备失败、取消/迟到保存、异步重启去重/过期/拒绝、`recreateScriptForRound`）与 `tests/app/round-results.test.ts` 4 项（串行落库/缓存上限/过期守卫/汇总）；全量 vitest 55 文件 698 项通过；`tsc --noEmit` 主/服务 0、边界检查通过、`node --check scripts/e2e/run.mjs` 通过。浏览器：隔离 Vite 5283 现有 `scripts/e2e/run.mjs` PASS（配置 v2 预览/应用、暂停退出不落库、10 s 完局落库、统计/清空/全重置）；隔离 Vite 5286 真实点击 `center.lua` 开始→Esc 暂停→Esc 恢复→Esc 暂停→重开→结算 PASS：日志 `scriptId=center`、`scriptHash=f8a09593…976e`、`durationMs=10000`、`targets=1`、事件仅 `spawn` 无 `spawnerError`。**未验/待真人**：真实鼠标 Pointer Lock 下暂停/恢复/脚本重开与失败回退听感、真人长会话/连续多轮重启、极端 Worker 初始化延迟下的手动操作；本轮未提交。 |
| Vite dev 冷启动 Lua 依赖修复（2026-12-16） | 根因：Vite 初始依赖扫描只覆盖静态入口，可选 Lua Worker 使用的 `wasmoon` 直到首次选择/启动脚本才被发现并运行期重写 `.vite/deps`（日志 `new dependencies found: wasmoon`）；修复：`vite.config.ts` 增加 `optimizeDeps.include: ["wasmoon"]`，服务冷启动即预打包；新增 `tests/game/lua-dev-deps.test.ts`，用临时 `cacheDir` 断言 dev server 启动后 optimizer metadata 已含 `wasmoon`。验证：定向 vitest 4 文件 65 项、双端 `tsc --noEmit` 0、边界检查通过、`vite build --outDir <临时目录>` 生产构建成功；隔离 `node server/launch.ts --test-library` 真实浏览器验证内置 `uniform.lua` 加载（含 Worker/`glue.wasm`/optimized wasmoon）与失败本地脚本回退可见提示，无动态导入错误或运行期依赖重优化；本机隔离探针中原错误未稳定复现，索引/传递模块与 wasm 均为 HTTP 200（无 403/404/500）。 |
| 最终时序组合验收（2026-12-16，5280） | 隔离 `--test-library` + 两个合成 WAV 通过真实文件控件导入：`track-a-2s.wav`（2s，id `library:2339a7…8c88`）与 `track-b-3s.wav`（3s，id `library:4ee67b…8d54`）。固定 10s×2 列表：2 条 Round 均 `durationMs=10000`、同 `runId=02c53890-…`；V2 日志逐轮 `config.settings.preferences.musicId/musicName` 分别为 track-a/track-b（实际轮换曲目），结果页显示 `本次连续训练汇总 轮数 2 · 总命中 0 · 总点击 0 · 总漏球 0` 按总计数。整曲×2 单曲：2 条 Round 均 `durationMs=3000`、同 `runId=a6a9d96e-…`，两轮日志均记录 track-b；结果页汇总轮数 2。无音乐无限：首轮完成后自动进入下一轮（`playing`），暂停并确认退出后仅保留已完成 1 轮（4→5），当前未完成轮丢弃；日志 `musicId=""`/`musicName=""`。全程无脚本资源请求（`performance` 无 `/src/game/lua`、wasmoon、`/scripts`、`.lua`），验证默认路径不加载 Lua。修复：`session-setup` 按本轮实际 `musicId/musicName` 覆盖冻结 settings 快照并加单测；`launchRound` 脚本异步初始化期间置过渡标记、返回是否真正启动并在 stale 时释放 runner，调用方仅成功且当前 run 才清过渡，避免旧启动清掉新启动状态。截图 `%TEMP%/aim-m23-accept-20261216/{list-result,track-result}.png`。 |
| M23 配置 v2 验收（2026-12-16） | 主程序：`config-v2.ts`/`settings-draft.ts`/`config.ts`/`session-setup.ts`/`play-policy.ts`/`main.ts`/`ui/screens/{settings,playing,result}.ts`/`store/local.ts`/`migrations.ts`；共享草稿按相对创建快照差异提交、v2 严格校验+可选行为字段往返、旧 v0 迁移、正交 duration/rounds/repeat、连续轮次冻结快照与总计数汇总；设置导航 3 主项+更多设置、基础 8 可见高频项+折叠区。测试范围：`tests/app/{config,session-setup,log,log-export}.test.ts`、`tests/model/{validate,behavior}.test.ts`、`tests/store/migrations.test.ts`、`tests/ui/screens.test.ts` 等；双端 `tsc --noEmit` 0、边界检查通过。浏览器：隔离 Vite 5274 实点 v2 非法 rounds 不落库、合法 JSON 应用 feedback(volume .7/boostDb 9/boostMs 200)与 area/refresh、导出回读、旧 v0 预览不立即应用；隔离 Vite 5280 连续训练列表/整曲/无音乐无限验收；截图 `%TEMP%/aim-m23-evidence-20261216/{basic-1440,config-1440,basic-390,config-390,fallback-result-1440}.png` 与 `%TEMP%/aim-m23-accept-20261216/{list-result,track-result}.png`。 |
| M24 可选 Lua 验收（2026-12-16） | 运行时/调度：主线程动态 `import('./game/lua')` 仅在选择脚本时加载；内置六脚本精确名映射小写裸 id；本地 `.lua` 明确同意、源码单独保存在 `aim:v0:local-script`，执行前校验 SHA-256 与同意记录一致，导入/下拉不能绕过同意；每轮新会话/新运行器，初始化/运行错误通过 HUD/脚本区/结果页可见并回退内置生成。测试范围：`tests/game/lua*.test.ts`、`tests/app/script-session.test.ts`、`tests/server/http.test.ts` 等；记录时受影响区域 48 文件 611 项通过（含 `tests/game` 与 `tests/server/http.test.ts`）、双端 `tsc --noEmit` 0、边界检查通过。浏览器/生产：隔离 Vite 5274 默认无脚本、内置 `circle`(scriptId=circle、hash 64 hex、params 快照)、本地脚本(S2 hash 与文件一致、44 targets)、重播新 runId/新 hash、坏本地脚本 HUD 错误+spawnerError+回退 1 target 完成；Lua CLI 119 项测试、真实 Worker 探针、隔离 `--production --test-library` 5312 与 31 HTTP 资产检查、真实内置 `uniform` 执行、250 ms 墙钟限制 264–266 ms、sticky/time 64 上限、许可证文件。截图：`%TEMP%/aim-m23-evidence-20261216/fallback-result-1440.png`。 |
| M25 设置收敛验收（2026-12-16） | 位置策略从 UI 移除并迁移为内置脚本/`spawnParams`（旧 uniform 保持 `spawnScript:null` 无运行时；六策略脚本对照由 Lua 测试覆盖）；设置主导航精简为 基础/配置文件/训练脚本 三项，其余 5 区收在原生「更多设置」`<details>`（进入次要分区自动展开并显示当前分区，键盘可达）；基础收起为 8 个可见高频控件（预设/脚本/轮长/单局时长/半径/灵敏度/准星/音乐选择/命中反馈音量），其余在「更多基础设置」折叠区，boost 控件移出基础/音效并在 JSON 配置；去除重复标签（记录采样率行），`pref-basic` 紧凑行。测试范围：`tests/game/lua*.test.ts`（六策略对照）、`tests/ui/screens.test.ts` 等。浏览器（隔离 Vite 5274 真实浏览器检查）：默认基础 8 个可见控件、主导航 3 项+更多设置折叠、次要分区自动展开 `更多设置 · 音效`、390×844 无横向溢出（scrollWidth 375/390，3 主导航可见）、配置 JSON 往返、真实本地/内置脚本执行与回退；截图 `%TEMP%/aim-m23-evidence-20261216/{basic-1440,config-1440,basic-390,config-390,fallback-result-1440}.png`。 |
| M4A 导入待保存显示修复（2026-12-16） | 用户反馈导入 M4A 后设置页显示「待保存」且曲库看不到结果。修复：`settings.ts` `musicPanel` 对未保存的本地导入草稿在曲库列表补禁用行「待保存 · 保存后入库」并计入 `全部曲目`，不再显示空库提示；`main.ts` `loadSelection` 在重选/重导已保存且当前生效的同一首时不标记草稿脏、不显示待保存、不拦截离开；`tests/ui/screens.test.ts` 增补用例；全量 vitest 49 文件 619 项通过。另查明 5173 运行中的旧 Node 服务（启动早于 m4a 服务端改动，`launch.ts` 不热重载 server TS）会拒绝 m4a 上传，需重启该服务。未改服务端逻辑。 |

## 7. 需求追溯

| 需求/能力 | 模型 | 代码 | 状态 |
|---|---|---|---|
| 点球规则与准确率口径 | requirements §4 | `Round.misses` 写入/迁移；`app/session.ts` 与 `model/metrics.ts` 同用 `clicks + misses` | ✅ 旧局未知显示 — |
| 准星参数化图示 | runtime §1 | `render/crosshair.ts` + `render/canvas.ts`（静态参数、移动/开火扩散） | 🟡 精灵层与真机验收待做 |
| 输入映射 / 灵敏度 | runtime §2 | `model/mapping.ts`、`model/calibration.ts`；原始输入回退进入校准 | 🟡 真人手感未验收 |
| 移动轨迹动效 | runtime §3 | `render/canvas.ts` 有有限衰减轨迹与 reduced-motion 关闭 | 🟡 真机手感待验收 |
| 靶点属性模型 | runtime §4.1 | `types.ts TargetSpec`、`migrations.ts`、`validate.ts` | ✅ 15 测试 |
| 生成策略 + 外置脚本 | runtime §4 | `SpawnerConfig`（含池）+ M24/M25 可选 Lua Worker 调度器、内置六脚本与无脚本默认 JS 生成器已接 | ✅ 默认路径不加载 Lua；脚本失败回退 uniform |
| 背景语音 | runtime §5 | `types.ts` 契约 | ⬜ |
| 命中音效 | runtime §6 | `audio/bus.ts`、`audio/import.ts`、设置页 | ✅ 内置 + 导入 |
| 命中动画 | runtime §7 | `render/fx.ts` | 🟡 marker+ring；burst/freeze 待做 |
| 行为日志 | runtime §8 | `app/log.ts`、`app/session.ts`、`store/idb.ts` | ✅ |
| 日志派生指标 | runtime §8 | `model/behavior.ts`、结算页 | ✅ 过冲量未做 |
| 数据模型/持久化 | data-model | `model/types.ts`、`store/*` | ✅ |
| 配置系统 | tech-stack §9 | `app/config.ts`、`main.ts` | ✅ |
| UI 屏（7 + 校准） | requirements §3 | `ui/screens/*` | ✅ |
| 路由 | — | `ui/router.ts` | ✅ |
| 计时循环 | — | `game/loop.ts` ← `app/session.ts` | ✅ |
| 结算落库 | data-model §2 | `app/round.ts`、`main.ts`、`store.rounds.add` | ✅ |
| 统计与趋势 | requirements §3 | `app/history.ts` + `ui/screens/stats.ts` 筛选/聚合/趋势；统计页清空历史与日志 | ✅ |
| 校准流程 | runtime §2 | `model/calibration.ts`、`app/calibration.ts`、`ui/screens/calibration.ts` | ✅ |
| 训练录制 | runtime §10 | `audio/recording.ts`、`main.ts`、`audio/bus.ts`、`audio/music.ts`、`ui/screens/result.ts`、`ui/screens/settings.ts`、`app/config.ts`、`model/validate.ts`、`store/migrations.ts` | ✅ 单测 + 隔离 Edge 实跑（§6）；真人长时/听感待验 |

## 8. 下一步（按顺序；当前焦点）

**优先级变更（2026-12-16）**：执行[训练核心契约](../architecture/training-core.md)，下表取代旧 M11 切片默认与继续调回声的计划。旧阶段证据保留，不代表新阶段已验收。

| 阶段 | 状态与范围 | 验收门槛 / 下一步 |
|---|---|---|
| M21 减法 | ✅ 2026-12-16：删除 `slice` 回声路径、`echoStrategy` 策略控件与旧回声诊断采集，迁移旧配置/导入移除 `echoStrategy` 并保留合法 `echoBoostDb`/`echoBoostMs`；命中路由改为有音乐只做短时增强、无音乐回退音效包；`queueRound` 串行落库并区分校验失败/写失败/主动关闭提示；连续训练仅保留队尾结果，`main.ts` 以 `playEpoch` + 运行身份阻止取消后迟到保存污染新一局或打乱历史缓存；音效设置页直接调增益与时长 | `audio`/`app`/`store`/`model`/`ui`/`integration` 回归 41 文件 505 项通过，双端 tsc 与边界检查 0；隔离 Vite + `--test-library`（5267）实点音效页：无 `echoStrategy` 控件、键盘调 `hitVolume` 0.7、`echoBoostDb`/`echoBoostMs` 9/200、`hitMuted` 开关与保存/二次保存、试听按钮、保存后 10 s 固定局落库 1 条且结果页显示；证据见 §6。下一步进入 M22（先类型与 V1 兼容解码） |
| M22 数据 | ✅ 2026-12-16：RoundLog V2 全链路已接（`model/types.ts`、`app/log.ts`、`session.ts`、`model/behavior.ts`、`app/round.ts`、`app/round-persist.ts`、`main.ts`、`ui/screens/settings.ts`、`app/log-export.ts`）：`AIML`+`u16=2`+头长，准星/靶点列连续小端，全部靶点行（u32 ID >255、结束原因 1 命中/2 到期/3 替换/4 截断；同刻到期算到期、截断不计漏球），`>4096` 宽画布归一化坐标，事件位置/空点 `targetId:null`/微秒时间，120 Hz 固定步长时钟与每帧最多一采样、`droppedSamples` 不补重复点，严格解码（截断/尾随/未知版本/边界/时间/ID 引用），V1 旧列布局只读兼容且不补造，白名单配置快照（无路径/令牌/源码，预留 `scriptParams`）、`runId` 共享与 `Round.runId`，关闭日志不采集，V2 行为指标还原 CSS px，默认 120 Hz 并保留旧 0/60/120；设置页导出 ZIP（`manifest.json` + 有效 `.aimlog`，V1 原格式；缺失/损坏/50 局留存上限计数） | 双端 `tsc --noEmit` 0、边界检查通过、`tests/{audio,app,store,model,ui,integration}` 42 文件 519 项通过；隔离 `node server/launch.ts --port 5270 --test-library` + ego-lite：默认采样 120、10 s 局落库 1 条 V2（1200 样本、1 靶 reason 4、runId 同 Round）、导出 ZIP 各 1 有效/2 局含 1 缺失且页面明示流转、关闭日志后 logId=null；Python `zipfile.testzip()` 两包均为 null，manifest 与 `.aimlog` AIML v2 头校验通过。下一步等主线指示进入 M23（配置 v2）；未接 Lua 脚本（仅预留字段） |
| M23 配置 | ✅ 2026-12-16：`config-v2.ts`、`config.ts`、`settings-draft.ts`、`session-setup.ts`、`play-policy.ts`、`main.ts` 与 UI 全链路接入。共享草稿（基础表单/JSON/各分区）只提交相对创建时真正改过的字段；v2 必填结构并按需文档化可选字段 `training.preset/areaW/areaH/refreshDelayMs`、`spawn.mode/intervalMs/beatStep/leadMs/aliveMode`，未知键/类型/范围/非法脚本名或参数/跨字段按路径报错；导入预览不落库、旧 v0 策略/位置迁移保留已设值、导出再导入往返。`playPolicy` 正交化为 `durationMode`（fixed 秒/ track 整曲）× `rounds`（1–999/null）× `musicRepeat`（single/list），支持无音乐无限、固定秒数列表逐轮换曲、同曲多局、无限列表；旧 four policies 迁移。连续/多轮运行冻结设置与训练快照，结果页汇总按总命中 ÷（总点击 + 总漏球）从总计数派生，平均反应按总命中样本汇总；M21 反馈经 JSON 应用后字段正确落库、无 `echoStrategy`。 | 证据：`tests/app/config.test.ts` 含共享草稿/预设保留/旧导入/往返/严格字段错误；隔离 Vite 5274 实点 v2 非法 rounds 不落库、合法 JSON 应用 feedback(volume .7/boostDb 9/boostMs 200)与 area/refresh、导出文件回读、旧 v0 预览不立即应用后再应用、`config-390.png` 无横向溢出。下一步：外部分析导出/建议确认（M25）与真实多轮列表音乐实机验收 |
| M24 扩展 | ✅ 2026-12-16：Lua CLI 完成可选运行时（wasmoon Worker + 沙箱）与 `next_spawn(ctx)` 调度，119 项 Lua/Worker 测试与专用真实 Worker 探针通过；主线程动态 `import('./game/lua')` 仅在选择脚本时加载，内置六脚本精确名映射小写裸 id，本地 `.lua` 需明确同意、源码单独保存在 `aim:v0:local-script`，执行前校验 SHA-256 与同意记录一致，导入/下拉不能绕过同意；每轮新会话/新运行器（重开/重播旧会话销毁），初始化/运行错误通过 HUD/脚本区/结果页可见并回退内置生成。生产验证：隔离 `--production --test-library` 5312 服务、31 个 HTTP 资产检查与真实内置 `uniform` 执行通过；Worker 墙钟挂死测试 250 ms 限制在 264–266 ms 停止；许可证文件已包含；sticky/time 上限 64 无驱逐。浏览器 5274 实测默认无脚本、内置 `circle`（scriptId=circle、hash 64 hex、params 快照）、本地脚本（S2 hash 与文件一致、44 targets）、重播新 runId/新 hash、坏本地脚本 HUD 错误+spawnerError+回退 1 target 完成。 | 下一步：真实用户自定义脚本兼容性抽检、生产包脚本资源/许可证复核；其余验收已满足 |
| M25 收敛 | ✅ 2026-12-16：位置策略从 UI 移除并迁移为内置脚本/`spawnParams`（旧 uniform 保持 `spawnScript:null` 无运行时；六策略脚本对照由 Lua 测试覆盖）；设置主导航精简为 基础/配置文件/训练脚本 三项，其余 5 区收在原生「更多设置」`<details>`（进入次要分区自动展开并显示当前分区，键盘可达）；基础收起为 8 个可见高频控件（预设/脚本/轮长/单局时长/半径/灵敏度/准星/音乐选择/命中反馈音量；实测含 8 字段），其余在「更多基础设置」折叠区，boost 控件移出基础/音效并在 JSON 配置；去除重复标签（记录采样率行），`pref-basic` 紧凑行。 | 证据：隔离 Vite 5274 真实浏览器截图与检查：默认基础 8 个可见控件、主导航 3 项+更多设置折叠、次要分区自动展开 `更多设置 · 音效`、390×844 无横向溢出（scrollWidth 375/390，3 主导航可见）、配置 JSON 往返、真实本地/内置脚本执行与回退、重新截图 `%TEMP%/aim-m23-evidence-20261216/{basic-1440,config-1440,basic-390,config-390,fallback-result-1440}.png`。下一步：性能/易用性细调与真实用户长会话观察，不新增内嵌模型 |
| P1 架构收口 · Lua restart（2026-12-16） | ✅：连续训练与轮次结算从 `src/main.ts` 拆到 `src/app/play-controller.ts`（run/token/transition、列表轮换、prepare/launch 排序、累计/清理/最终结果编排）与 `src/app/round-results.ts`（串行保存队列、历史缓存与过期保存守卫、最终结果/汇总）；`main.ts` 2775→2560 行，仅保留路由/DOM/输入/音频/设置/会话与脚本加载接线。`SessionDeps.recreateScript` 由 `recreateScriptForRound` 提供（保留初始脚本文件名、参数与种子、重走 `startRoundScript` 校验同意/哈希、过期释放迟到 runner）；暂停「重开本局」改走异步 `SessionController.restart()`，控制器去重重叠调用并在过期 route/run 后不恢复过渡态；失败由会话 `onScriptError` 走既有 HUD/回退路径。 | 测试：新增 `tests/app/play-controller.test.ts`（12 项）与 `tests/app/round-results.test.ts`（4 项）；双端 `tsc --noEmit` 0、`scripts/check-boundaries.mjs` 通过、`node --check scripts/e2e/run.mjs` 通过、全量 vitest **55 文件 698 项**通过（含 Lua 77 项 session/script）。浏览器：隔离 Vite 5283 跑 `scripts/e2e/run.mjs` PASS（配置预览/应用、暂停作废、10 s 结算落库、统计/清空/全重置）；隔离 Vite 5286 实点 `center.lua` 开始→暂停→Esc 恢复→暂停→重开→结算 PASS（日志 `scriptId=center`、64 位 `scriptHash`、`durationMs=10000`、无 `spawnerError`）。**待真人手动复验**：真实指针锁定下的暂停恢复/重开（内置与本地脚本）、长连续轮次与脚本失败提示听感；自动化/无头覆盖不等同真人验收 |

- 2026-12-16 训练脚本文本卡排版（证据）：Settings→训练脚本右上文本卡改为复用 `.pref-note` 并加 `.pref-note--dark`（`settings.css` 仅覆盖 `margin-top:0`、深色底 `--preview` 与正文/标题文字色 `--preview-ink`），不再复制字体/内边距/响应式规则，`.pref-preview` 视觉预览未改。隔离 Vite 5285 + ego fresh task space 真实点击（1440×900）与键盘 Enter（390×844），滚动到两卡同屏且均在 sticky footer 之上：上/下卡片左内边距 24/16 px、标题顶距 21/16 px、正文顶距 59.4/54.4 px，字号/行高 16/28.8、14/25.2 完全一致；无裁切（scrollH=clientH）、无横向溢出（scrollWidth 1425/390）。截图 `%TEMP%/aim-script-card-20261216/{script-dark-1440,script-dark-390}.png`。双端 `tsc --noEmit` 0、`tests/ui` 3 文件 49 项通过。下一步：无（视觉预览与响应式回归沿用既有浏览器验收）。

- 2026-12-16 用户确认：训练脚本 UI 修复后训练成功（仅确认可正常进入训练并出靶，不推断完整歌曲播放或手动音频听感验收）；训练脚本/配置说明卡排版、内置 Lua 拍点策略与开局无可用拍点预检已同步原型与架构文档。

### 既有里程碑的验收记录与遗留项

本节保留执行顺序与验收条件；已完成项以 §6 的实测/测试为证，未做的真人输入步骤不得被自动化结果替代。

| 顺序 | 本轮状态 | 余下验收 / 下一步 |
|---|---|---|
| 1 · 准确率 | ✅ 实时与历史统一用 `点击+到期漏球`；新局存数值，旧局不明时显示 `—` | 已覆盖 0 点击、空枪、到期漏球、旧局未知，见 §6；v0 默认无超时仍等于命中÷点击。 |
| 2 · 真实输入 | 🟡 失败路径已收敛：双失败进入暂停并提示；Esc/失锁仍暂停 | 用户确认清单 1–3 达到；原始输入回退（普通锁定→校准→复训）与真实系统双失败仍无真人证据，条件具备后验收，不据此标完整。 |
| 3 · M10 | 🟡 扩散/三种轨迹存活策略/缩放、步枪代码实时放大预览、4K 离屏出图完成，帧路径已按实测减半（§6） | 4K 真机暂不具备测试条件；条件具备后做 1080p/4K 截图、像素测量及真实负载帧耗时。burst/freeze/shake 待确定是否值得投入。 |
| 4 · M11 | 🟡 历史（M21 已取代 `echoStrategy`/`slice` 默认与旧回声诊断）；当前仅保留短时增强与音效包/合成回退。历史记录：命中音量 0–100% 线性；无配乐或音乐静音时内置盖亚恢复五段原录音，回退音效包上限保持音乐通道 −9 dB；有可听配乐按 `echoStrategy` 走 `slice` 回声或 `boost` 短时增强（回声：强拍按 120 ms RMS 选最强、平手取较新；1 ms 起音/保持 8 ms/30 ms 降至 30%/末尾 8 ms 收尾，最长 120 ms，无可用拍点近期 100 ms 回退，弱片段有界增强；短时增强：5 ms 起音/25 ms 保持/指数回落，默认 6 dB/150 ms），以音乐通道为 0 dB 基准并受削波余量约束，静音实时同步含跨标签与暂停恢复；命中音量控制两者；命中日志已含回声/混音/同步诊断字段。 | 历史默认 `slice` 已由 M21 删除；用户实曲确认短时增强效果很好（2026-12-15）；原录音尾音/听感复听与包络微调保留为后续观察项，不盲调包络；`public/audio/gaia/1.wav` 至 `5.wav` 恢复自 `%USERPROFILE%/AudioWork/aim-demo-gaia-hit-2026-12-13/source` 的用户原始完整录音，单声 12 ms 淡出保留且音乐回声不受影响；发布前确认再分发授权；语音包未做，ducking 不再计划。 |
| 5 · M14/M15 | 🟡 M14 全部完成；M15 按条存储/旧数组/清空与写失败注入完成 | 统计页清空历史和设置页全数据重置均经取消/确认验收；真实指针命中与锁定失败仍需实机可重跑证据。 |
| M18 二期（历史；回声诊断已由 M21 删除） | 🟡 阶段 5 完成，用户已确认跟拍手感；stft-2 与服务拍谱恢复/互斥已回归；首页恢复不依赖设置草稿，冷缓存回写已验；待实曲复听 | 合拍率、历史快照与回归已实跑，用户实曲手测「很合节拍」；stft-2 上线后旧拍谱缓存下次自动重算，真实歌曲复听待用户；切歌失败保留原曲提示已实点；服务临时拍谱按需回收与保存/删除互斥已测；历史回声诊断插桩已由 M21 删除，当前仅保留全路由混音/上下文与短时增强诊断，见数据模型 §3.2、运行时 §6。 |
| M19 进行策略（历史；已由 M23 正交模型与 M25 导航取代） | 🟡 历史：旧「进行」分区（索引 6，共 8 项）与四策略已接；音乐驱动策略按整曲时长（fixed 仍用 durationSec；非 fixed 隐藏并忽略，Round 精确 ms/params 1–900 秒）；隔离 Edge port 5204 实跑 fixed+曲目 10 s 与 rounds/endless 整曲 A 4 s/B 6 s、退出保留背景；进行分区摘要已缩短为单行（曲名单独），tsc 0、tests/ui 3 文件 40 项通过，隔离 Edge 截图确认无重叠/溢出。当前机制见 M23（`durationMode`×`rounds`×`musicRepeat`）与 M25 | 历史可选补跑保留作记录；当前验收见 M23/M25 |
| 靶点位置策略（历史；已由 M24/M25 迁为内置 Lua 脚本） | ✅ 历史：设置页与引擎曾接 `position` 六策略、`positionRadiusPx` 默认 120、`positionThresholdPx` 默认 200；隔离 Edge 实点六选项、circle/x/y/distance 参数保存与 localStorage 校验，证据见 §6。当前位置由 `spawnScript`/`spawnParams` 与内置六脚本承载，旧字段仅迁移读取 | 历史体感验收记录保留；当前约束对照由 `tests/game/lua-position.test.ts` 覆盖 |
| 命中短时增强策略（历史；M21 已删除 `slice`/`echoStrategy`） | ✅ 短时增强实现与参数持久化已接并完成浏览器验收；音乐包络/取消/重触发由单测覆盖；用户实曲试听确认短时增强效果很好（2026-12-15）。当前为有音乐时的唯一自动路由，无 `echoStrategy` 策略选择 | 历史默认 `slice` 已由 M21 删除；参数范围（6 dB/150 ms 默认、0–12 dB、50–400 ms）保持不变，如需调整再按用户反馈处理。 |
| 当前 · M20 训练录制与保存 | ✅ 实现与隔离 Edge 浏览器验收完成（§6）；失败/空数据/无音轨/5 分钟上限由单测覆盖 | 真人实际使用与连续轮次（rounds/endless）长时录制待试玩；用真实配乐录一段复听音轨内容与音画同步（本次仅合成正弦 WAV 与程序声学检查）；无 `MediaRecorder`/无音轨等降级路径未在真实设备触发。 |
| 当前 · M4A 音乐导入 | ✅ 实现与隔离 Edge 真曲（`Growl.m4a`，AAC）验收完成（§6）：格式 `m4a`、MIME `audio/mp4`、`source.m4a`、约 180 BPM / 624 鼓点；未保存导入显示禁用待保存行、不误报空库，重选已保存同曲不标脏/不拦截离开（2026-12-16 修复）；全量 49 文件 619 项通过 | 浏览器补验非 AAC（ALAC）与含真实视频流/多音轨 M4A 的可见错误提示；真人试听确认 M4A 播放与跟拍听感；如后续要支持 ALAC，需转码或解码扩展。运行中的 5173 旧服务需重启以加载新 server/media.ts。 |
| 6 · P2 收口 | 🟡 #329 与 #314 同源，本轮合并修复；仅 #319 随 P1；其余 33 个独立问题本轮处理 | 最终双 `tsc`、边界、`node --check scripts/e2e/run.mjs` 通过；9 个受影响区域（未跑 perf）46 文件 509 项通过。 |
| M6 / M17 视觉 | ✅ 样式分层与桌面、窄屏验收完成 | 后续改界面以当前功能为准，沿用原型视觉；5192 半径/区域鼠标键盘与图表比例已验；2026-12-14 靶点最小半径 2 px 的 Setup/Settings 键盘保存已验；校准独立视觉稿待补。 |

原始输入回退、真机指针、实曲复听与 4K 真机暂不具备完整测试条件，保持未验而非失败；元数据预检不能保证解码峰值，不作为解码成功证据。条件具备后分别验收普通锁定→校准→再次训练、实曲听感与真机缩放/帧耗时。当前继续推进不依赖这些项的工作；清单 1–3 已由用户确认通过。

执行门禁：每次行为改动按 `./node_modules/.bin/tsc --noEmit`、受影响区域的 `./node_modules/.bin/vitest run tests/<area>` 验证；UI 改动须浏览器实跑并写证据；提交前按仓库 DoD 跑全量。未执行的检查不得写作通过。

### 8.1 分区设置与音乐训练（原型已确认，2026-12-13 已接入）

1. **设置页分区与保存（M17）**：替换当前整页纵向堆叠的矩形框。左侧导航项纵向等分（如输入、准星、背景、靶点、音效），右侧只显示选中分区，无需滚过其他分区。每区底部固定「恢复默认」「保存设置」。原型中恢复默认仅重置当前分区草稿，保存设置才写入本地配置并热更新。沿用浏览器本地持久化，JSON 文件按需导入导出，不包含媒体字节。
2. **背景与准星（M17）**：新增背景分区，可设置背景色、背景图和背景音乐，默认背景偏暗。实际训练中准星要与纯色、图片不同明暗区域有明显对比，不能只看设置页预览。准星实际大小可调，与预览放大倍率分开。
3. **生成策略与音乐联动（M18）**：
   - 现状：支持命中补靶、固定间隔、跟随音乐；位置策略可选默认随机（区域内）、范围随机（中心圆内）、限制 X/Y 坐标变化、限制与上一靶距离、画布中心（固定），参数 0–10000 px 整数，条件字段随策略显示；训练准备页与设置共用区域和刷新延迟。
   - 需求：至少能指定生成频率、生成时刻和生成位置。节奏模式下，用户导入喜欢的音乐作为背景音乐，后台分析鼓点时间，按音乐播放进度提前出靶。目标是**命中时刻**与鼓点重合，而非鼓点响起才出靶。
   - 提前量：已确认根据个人平均命中耗时动态调整。原型的 280 ms 仅为示例，不是固定参数；用「命中时间 − 对应鼓点时间」判断偏早或偏晚。暂停、恢复后仍应对齐音乐。
4. **靶点外观（M17）**：在设置页直接调节靶点颜色和大小。训练准备页已有半径调节，两个入口应共用同一数值，避免显示大小与实际命中范围不一致。

原型证据：`%USERPROFILE%/designs/out/fps-training-prototype.figcraft` 的 `Prototype` 页，入口 `07.1 Settings · 输入`（353）。通过 FigCraft MCP 检视七个分区截图；保存后重新打开，核对 42 条跨分区导航、返回首页及两种按钮反馈的连接配置。仅为交互示意，未做应用验收。

**M18 二期 · 先设计后实现**：用户确认采用本机后端，默认 `%LOCALAPPDATA%\AimDemo\music`，可配置目录。现有运行版仍使用 IndexedDB。见 [导入交互](../design/prototype.md)、[本机库边界](../architecture/tech-stack.md)、[选拍、延迟与验收](../architecture/runtime-model.md)。FigCraft 独立页「M18 · 节奏训练评审」三帧已保存重开，核对导入、恢复、保存、更换四条连接。未上传音乐、未运行新服务。

基线：`Die For Free.mp3`（SHA-256 `86f2509aee3ba8ae567ffca2925fefe7764daa4c5b502eabb7707e497c9e0a6d`），FFmpeg 44.1 kHz 左声道 PCM、222.076 s。现有 `analyzeMusic` 检出 352 个候选；低高频起音强度相关峰约 630/1260 ms，90–100 BPM 范围相位集中度最优 95.03 BPM。按现有每两个候选选一个，176 个目标拍之间的 175 个间隔为 480–3760 ms，其中 93 个与约 1263 ms 相差超过 100 ms。这是间距波动，不等于 93 次误检。示例只作本机评审，音乐不入库。

用户确认 A · 严格跟拍：无可靠鼓点时音乐继续，不生成虚拟靶，不计漏球。重新锁定后从提前量充足的下一目标拍恢复。

**130–145 秒听标实验（仅离线探索，非上线算法）**：从全曲开头按一期 `analyzeMusic` 计数，44.1 / 48 kHz 左声道均在此区间检出 34 个起音，隔一取一选 17 个目标拍。目标拍不是出靶时刻，固定提前 280 ms 时首个出靶在片段前。仅靠起音计数会在 135.8–143.3 秒把 24 个起音选成 12 个目标拍。

- 双声道 STFT：22.05 kHz，80 ms Hann 窗，步长 110 样本，左右声道功率合并。取起音前 20 至后 80 ms 的频带峰值，比较中位数。135.8–143.3 秒相对 71–91 秒，35–150 Hz 弱约 21 dB，2–8 kHz 弱约 31 dB。前者 24 次起音后 80 ms 的低频主峰都在 75 Hz 频格；周期性强但不足以证明是鼓，不能当成 12 次已确认误报。
- 保守试案：按本曲估计 95.03 BPM、相位 −8 ms，奇数拍附近 ±50 ms 选候选；低频峰不低于四段候选总体 P90 −12 dB，且高频峰不低于相应 P90 −18 dB 或有低频下滑衰减。仅保留 130.710、131.970 秒。不将阈值或相位硬编码；四段参与定阈值，不是独立验证集。170–190 秒也从 15 个减少到 8 个，需排查漏拍。
- 本机 `%USERPROFILE%/Downloads/M18-Die-For-Free-130-145.html` 含原曲片段、A（一期）、B（严格试案）和频谱；标记声对应目标拍。浏览器确认三轨各 15 秒，PCM 差分核对 19 个标记相对计划偏差均小于 0.1 ms，非设备延迟实测。试听稿 A/B 名称与之前的策略选项无关。

**STFT 与 STFT + HPSS 配对实验（2026-12-13）**：固定同一拍网、搜索窗、评分和阈值 0.25，只改变是否对幅度谱施加打击分量掩码。两组都不是一期能量检测器。参数及准入条件见 [运行时模型](../architecture/runtime-model.md) §4.1。

| 合成样本（每组 192 个候选位） | 分支 | 真阳性 | 误报 | 漏拍 | 精确率 | 召回率 |
|---|---|---:|---:|---:|---:|---:|
| 固定型，80/100/140 BPM | STFT | 120 | 72 | 0 | 62.5% | 100% |
| 同上 | STFT + HPSS | 96 | 54 | 24 | 64.0% | 80.0% |
| 扰动型，87/113/151 BPM，音量、音高、起音、±20 ms 时移 | STFT | 105 | 59 | 2 | 64.0% | 98.1% |
| 同上 | STFT + HPSS | 103 | 25 | 4 | 80.5% | 96.3% |

- 固定型漏掉的 24 拍均为弱底鼓。扰动型在样本内取满召回时，误报 59 → 31。阈值变化会显著改变结果，不把合成数据上的最佳阈值当作实曲验证。HPSS 对部分干扰有效，但不批准单独据此停靶。
- 《Die For Free》约 95.03 BPM、每两拍一个候选。5–25、71–91、130–145、170–190 秒共有 16/16/12/15 个候选位。STFT 选中 10/16/2/15，HPSS 分支 7/16/2/15。两组在过渡段均只选 130.688、131.928 秒，不能将停靶归功于 HPSS。未做真人真值标注，以上不是实曲准确率。
- FigCraft「M18 · 节奏训练评审」新增帧 1677，保存重开核对 4 帧、7 条跳转。离线 `%USERPROFILE%/Downloads/M18-STFT-HPSS-review.html` 已核验 8 条 WAV 的格式与长度，浏览器实点四段播放、片段标注、组别揭示和分量试听控件。提取内嵌 Python 脚本重跑，计数与分歧一致。未修改运行版。
- 试听结论：用户反馈效果不错，不要求每个节拍精准。主歌第 8、12、15 个位置留作可选诊断，不再要求导出标注。二期先采用 STFT 多频带正谱通量加节拍跟踪，HPSS 保留为离线对照；严格跟拍规则不变。

### 8.2 M18 二期 · 主程序接入顺序

按 [工程规范](../工程规范.md) 分层，接口、异常和验收见 [接入设计](../architecture/music-integration.md)。下表按依赖排序，不能把试听页或 FigCraft 的结果作为实现通过的依据。

| 顺序 | 对应工程阶段 | 切片与完成条件 |
|---|---|---|
| 0 · ✅ 决策与契约 | 1、2、4、10 | [曲库流程 01–08](../design/prototype.md)已通过；[本机库例外](../architecture/tech-stack.md)、服务启停、验音与分发、隔离测试库、资源预算和 `model/types.ts` 共享契约已确定，见 §6。 |
| 1 · ✅ 音乐库 | 4、5、7、8 | 导入、去重、库中选曲、取消、保存、刷新、分离移除与删除已实跑；服务离线时普通训练不受阻。旧歌主动迁入只有单测，缺真实旧数据；证据见 §6。 |
| 2 · ✅ 独立背景播放 | 3、5、6、8 | 倒计时后开播、循环、暂停/恢复/重开/退出、试听互斥与局内配置隔离已实跑；证据见 §6。后台节流重对齐未处理。 |
| 3 · ✅ 分析与预览 | 4、5、6、7、8 | STFT 分块分析、`stft-2` 版本与解码基准缓存（旧 stft-1 拍谱下次重算）、仅背景判定、取消均已接通；证据见 §6。真实歌曲听感待用户试听。 |
| 4 · ✅ 严格跟拍 | 3、5、6 | 拍前出靶、偏差记录、卡顿整拍跳过已实跑；到期改为可配置存活策略（固定时长 / 保持数量 / 一直存活），三种策略均已实跑。真人实曲手测确认「很合节拍」；失锁与低帧率的极端路径仍未实机复验。 |
| 5 · ✅ 结算与回归 | 7、8、9、10 | 合拍率与空间准确率分开、`Round.rhythm` 快照、删歌后历史仍可读、普通局无快照、10 分钟曲目耗时与内存均已实跑；真人跟拍手感已由用户确认「很合节拍」，见 §6。 |

阶段 0 已确认：仅允许本机音乐库作为无服务端规则的例外；服务随应用启动和关闭，不注册常驻服务；曲库内嵌在设置页「背景」，不新增顶层管理页面。

下一步：M16 已收口（状态机、用例下沉、`Logger`、导入提示），M18 二期设计与真人手感验收也已落地；stft-2 旧缓存重算与服务拍谱恢复/互斥已回归。余下只有：旧 IndexedDB 曲目主动迁入（缺真实旧数据）、分段实曲抽听（含 stft-2 重算后复听）、准星尺寸对照，以及**状态机改动后的真人输入复验**（指针锁定/Esc/失焦/重开/结算，无头环境覆盖不到）。之后建议转向 §8 清单里剩余的两项——原始输入回退的实机复验与 4K 渲染验收，或另立新里程碑。桌面外壳选型待用户决策；动手前先跑指针一致性门禁（见 [`architecture/desktop-app.md`](../architecture/desktop-app.md) §6）。Rust 组合的动手路径见 [`architecture/rust-app-plan.md`](../architecture/rust-app-plan.md)：12 关学习型路线与版本/API 漂移清单，仅作学习计划，不改变既有选型与里程碑。

## 9. 风险与阻塞

| 风险 | 状态 | 处理 |
|---|---|---|
| `unadjustedMovement` 在非 Chromium 被拒 | 自动路径已接，真人未验 | 普通锁定成功后转校准页，保存 manual 后直用普通锁定；用真实鼠标验收跨浏览器回退 |
| 60 Hz 日志不足以刻画快速微操 | 已处理（M22） | 新默认 120 Hz，旧显式 0/60/120 保留；0 关闭日志且不采集 |
| 无真实指针输入时浏览器验证受限 | 已知 | 单测注入 + 人工手感验收 |
| `tests/server/http.test.ts` 偶发失败 | 偶发 1 次（全量并行时） | 单跑与重跑均通过；日志为临时库启动超时，未改动服务代码，未定位根因 |
| 旧局到期漏球数缺失 | 已处理显示语义 | 可疑旧局保留 null、准确率显示 —；新局存数值，勿伪造历史结果 |
| 训练参数与历史局参数不一致 | 未处理 | M9 落库时以 `Round.params` 为准 |

## 10. 工程规范落地（M16）

依据 [`../工程规范.md`](../工程规范.md) §12。文档结构重构已完成；其余按优先级推进，不与功能里程碑抢跑。

| 项 | 状态 | 完成标准 |
|---|---|---|
| 文档按 requirements/design/architecture/development 重组 | ✅ | 本提交；相对链接全部可解析 |
| 应用服务层（`app/` 用例） | ✅（会话与结算） | `app/session-setup.ts`（配置组装）、`app/round-persist.ts`（结算落库）、`app/flow.ts`（阶段机）、`app/config-file.ts`（配置导入）各有独立测试；设置表单（`editField`/准星预览）与曲库生命周期仍在 `main.ts`，仍是后续可拆项 |
| 会话状态机 | ✅ | `app/flow.ts`：`idle → training ⇄ paused → result`，事件 `start/restart/pause/resume/finish/quit`，非法事件拒绝并记账；`main` 用 `PHASE_OF`/`SCREEN_OF` 双向映射，暂停/恢复判定不再读 `router.current()` |
| lint + import 边界 | ✅ | `scripts/check-boundaries.mjs`：拒绝 `ui→store/app`、`store→ui/app`、`model→平台 API`；typescript-eslint 尚不支持 TS 7，支持后迁 ESLint |
| CI | ✅ | `.github/workflows/ci.yml`：lint → typecheck（含服务）→ test → build |
| 集成测试 | ✅ | `tests/integration/training.test.ts`：固定 seed 命中/空枪 → 结算 → 落库 |
| E2E 脚本 | 🟡 | `scripts/e2e/run.mjs` 可重跑无指针闭环；真实鼠标命中与回退仍须人工验收 |
| 错误与日志规范 | ✅ | `Logger`（`app/logger.ts`）在 `main` 创建并注入 `createConfigStore` 与各用例；`alert` 已移除，配置导入失败走设置页提示区；边界脚本禁止 `alert(` 与 `logger` 之外的直接 `console.*` |
| 性能基线 | ✅ | `tests/perf/baseline.test.ts`：60 s 分析 ≤ 4 s（实测 175 ms）、200 局求和 ≤ 50 ms（7 ms）、20 次迁移 ≤ 20 ms（1 ms） |
| 版本单一来源 | ✅ | `package.json` 加 `version`，vite/vitest 注入 `__APP_VERSION__`，设置页读它 |
| Agent 协作流程 | ✅ | [`agent-workflow.md`](agent-workflow.md) + [`agent-registry.md`](agent-registry.md)：按切片派角色，绑定内置 Agent 与真实通信原语 |

## 11. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-16 | 确认 M21–M25：训练核心、可选 Lua、配置 v2、RoundLog V2 与外部分析边界。M21 先做自动增强与结算可靠性，范围和验收见 §8。 |
| 2026-12-16 | M21 完成：删除 slice/echoStrategy/旧回声诊断，迁移旧配置，自动路由短时增强或命中音；`queueRound` 串行结算并以 epoch/run 守卫迟到保存；修复文档中残留 echo 声部与旧舍入口径；双端 tsc、边界、41 文件 505 项回归与隔离 Vite 5267 实点音效/10 s 训练/历史落库通过，未提交。 |
| 2026-12-16 | 架构收口与 Lua 重启接线：`PlayController`/`RoundResultManager` 拆出连续训练与轮次结果；暂停重开改走异步 `SessionController.restart()` + `recreateScriptForRound`（同脚本/参数/种子、同意/哈希重验、迟到 runner 释放、重叠/过期守卫）；新增 16 项应用单测；全量 vitest 55 文件 698 项、双端 tsc/边界/`node --check` 通过；隔离 Vite 5283 e2e PASS 与 5286 脚本暂停/恢复/重开/结算浏览器 PASS；真人手动复验与长会话待用户确认；未提交。 |
| 2026-12-16 | 修复 Vite dev 冷启动 Lua 依赖：`wasmoon` 仅位于按需 Lua Worker，初始依赖扫描未发现，首次启动脚本时才运行期发现并重写 `.vite/deps`；`vite.config.ts` 增加 `optimizeDeps.include: ["wasmoon"]`，新增 `tests/game/lua-dev-deps.test.ts` 冷启动回归检查；定向 4 文件 65 项、双端 tsc、边界与临时 outDir 生产构建通过；隔离 dev 真实浏览器内置 `uniform.lua` 与失败本地脚本回退流程通过；未提交。 |
| 2026-12-16 | 时段组合最终验收：synthetic 2s/3s WAV 真实导入后验证固定 10s×2 列表、整曲×2 单曲、无音乐无限暂停退出；逐轮 V2 日志 settings snapshot 记录实际 musicId/musicName；无脚本路径无 Lua 资源请求；修复 session-setup 曲目快照与 launchRound 异步 stale 竞态；测试按 48 文件 611 项通过；证据写入 §6 与 `%TEMP%/aim-m23-accept-20261216/`。 |
| 2026-12-16 | M23–M25 完成：配置 v2/共享草稿/正交 duration-rounds-repeat/旧迁移/整轮汇总；可选 Lua 脚本动态加载、本地同意与执行前哈希校验、失败回退与每轮新 runner；设置主导航 3 项+更多设置、基础 8 可见高频项+折叠区、位置策略迁移脚本；同步 README、requirements、data-model、runtime、prototype；双端 tsc/边界、受影响 vitest（含 tests/game 与 server/http）及隔离 Vite 5274 真实浏览器/截图通过；Lua CLI production/Worker 风险与许可证验证通过；未提交。 |
| 2026-12-16 | M22 完成：RoundLog V2 列连续编解码 + 严格校验 + V1 只读兼容；全部靶点生命周期/到期与截断/宽坐标/>255 ID/微秒与丢样槽/事件位置/关闭不采集/白名单有效快照/runId/默认 120 Hz；行为指标 V2 还原；设置页 ZIP 批量导出（manifest + 有效 .aimlog，明示留存/缺失/损坏）；双端 tsc、边界、42 文件 519 项与隔离 Vite 5270 浏览器+Python zipfile 实测通过；同步数据模型 §3.3、运行时 §8、需求与原型；未接 Lua，未提交。 |
| 2026-12-11 | 建立本文件；汇总 M0–M15 状态与证据；标记 M9 为当前焦点 |
| 2026-12-11 | M9 拆为 M9a（靶点属性模型，完成）与 M9b（会话核心）；Hit 增加 targetId/targetSpecId/tMs |
| 2026-12-12 | 新增 `docs/工程规范.md`；文档重组为 requirements/design/architecture/development；新增 M16 与设计文档；根 README |
| 2026-12-12 | 新增 `docs/development/agent-workflow.md`：按切片配角色，定义通信拓扑与门禁 |
| 2026-12-12 | 新增 `docs/development/agent-registry.md`：持久化 oh-my-pi 内置 Agent 定义、角色映射与通信原语；工作流改绑真实 Agent |
| 2026-12-12 | 按 agent-workflow 派 S1/S2：合并会话核心与最小渲染器；复核 PASS 并修复 3 处缺陷；159 测试 |
| 2026-12-12 | S3 接线完成：会话驱动 playing 屏、结算落库、失焦 3 s 暂停、锁失败提示；M9b 完成；170 测试 |
| 2026-12-12 | M12 完成：会话 60 Hz SoA 采样 + 事件，二进制编码写入 IndexedDB，`Round.logId` 落库；177 测试 |
| 2026-12-12 | 日志补全：峰值 inputHz、flags（失焦/按下）、轨迹派生指标与结算展示；修复 IDB 事务失效；184 测试 |
| 2026-12-12 | 命中反馈闭环：RenderFrame impacts + ring/marker、内置合成命中音与 8 声部总线；200 测试 |
| 2026-12-12 | M13 完成：360° 校准页 + 3 次划动状态机 + 保存校验；下一局快照携带；208 测试 |
| 2026-12-12 | M11 导入完成：3 MB 上限、格式嗅探、SHA-256 去重、归一化、IDB 素材、设置页选择；218 测试 |
| 2026-12-12 | 仅修订下一步计划：先统一准确率口径并真人验收输入，再推进 M10/M11/M14/M15；校正 M5/M14/M16 的过时状态，无代码或新验证证据。 |
| 2026-12-12 | 执行 §8 可自动化部分：统一 `misses` 口径/旧局未知，原始锁定回退引导校准、准星扩散/轨迹/缩放、音频解锁提示、历史筛选/聚合/SVG 趋势、确认清空历史与全数据重置、固定 seed 集成与可重跑 E2E；复核修正不可用存储下误报清空、校准重复跳转及筛选空态；247 测试通过，真人鼠标与 4K 真机验收留在下一步。 |
| 2026-12-12 | 补 M10 离屏 4K 输出证据：3840×2160 CSS @DPR 1.5 生成 5760×3240 PNG；仍不宣称真机 4K 帧耗时达标。 |
| 2026-12-12 | 用户真人实测确认清单 1–3 达到：锁定/命中、暂停/失焦、结算/历史；回退、音画手感与 4K 未报告，保留未验状态。 |
| 2026-12-12 | 用户说明原始输入回退与 4K 真机暂不具备测试条件；两项保留未验，不记为通过或失败。 |
| 2026-12-12 | 新增 VALORANT 步枪主准星代码导入与预览，保存选择后用于训练；不支持的主准星配置明确拒绝，ADS/狙击镜不参与；解析测试与浏览器证据见 §6。 |
| 2026-12-12 | M11 五段可选命中音样板：用户自备 Kill 1–5 文件导入、按本局成功命中次数轮播、空枪不推进、六次循环；用合成 WAV 实测导入/持久化，不包含盖亚游戏资产，真人听感待验。 |
| 2026-12-12 | 修复用户提供的黑色中心点准星代码无法导入：自定义颜色可省略 `c;8`，`s;0` 可忽略，线宽 0 视作不可见线，隐藏线允许横纵长度不同；深色准星使用中灰画布背景。 |
| 2026-12-12 | 设置页准星预览改为粘贴即更新，按亮度自动选黑白底、按范围放大至最多 12×；不改变训练尺寸和底色。 |
| 2026-12-12 | 用户反馈盖亚命中音使用成功；登记 M17 分区设置与外观、M18 生成策略与音乐节奏训练，详见 §8.1。 |
| 2026-12-13 | 同步通过审阅的设置原型，接入外观与音乐节奏训练，验证范围见 §6。 |
| 2026-12-13 | M18 二期：实歌曲目基线、FigCraft 独立评审页、本机保存和节拍调度设计，未改应用代码。 |
| 2026-12-13 | M18：确认试听取舍，补主程序接入设计、数据契约和验收矩阵；未开发服务或修改应用。 |
| 2026-12-13 | M18 二期阶段 1：落地本机曲库服务（启停、同源 API、验音、去重、安全存储、隔离测试）与设置页选曲、试听、移除、删除和离线降级；修正背景图片与音乐共用媒体生命周期的问题。 |
| 2026-12-13 | M18 二期阶段 2：验收普通训练背景播放与试听互斥，确认局内配置隔离；补播放器同步单测。 |
| 2026-12-13 | M18 二期阶段 3：STFT 拍谱 + 本机缓存与「可跟拍/仅背景」派生，补分析器、缓存协议、取消与噪声判定测试。 |
| 2026-12-13 | M18 二期阶段 4：跟拍排程改为独立到期与整拍跳过，命中偏差按靶自带鼓点计算；补 4 项会话测试与 30 s 实跑。 |
| 2026-12-13 | M18 阶段 4 反馈：靶点存活改为可配置策略（固定时长 / 保持数量 FIFO / 一直存活），默认固定时长 1200 ms，随第 4 分区保存。 |
| 2026-12-13 | 音频静音拆分：命中音与背景音乐各自独立静音（`audio.hitMuted` / `audio.musicMuted`），保留「全部静音」作总开关。 |
| 2026-12-13 | M18 二期阶段 5：`Round.rhythm` 快照与合拍率（±80 ms ÷ 出靶数），结算页与统计表展示，删歌后历史不变；修长曲周期漂移导致长曲丢拍，以及背景保存后切分区的竞态误报。 |
| 2026-12-13 | 用户实曲手测跟拍一局，反馈「生成很合节拍」，M18 核心手感验收通过。 |
| 2026-12-13 | M16 三件落地：分层边界脚本门禁（`model` 不碰平台、`ui` 不直接读写存储）、GitHub Actions CI（lint/typecheck/test/build）、版本单一来源（`package.json` → `__APP_VERSION__`）。typescript-eslint 暂不支持仓库的 TypeScript 7，边界以脚本实现并在规范中记账。 |
| 2026-12-13 | 结算页补齐命中位置分布（此前只有占位文字）：读 `Round.hits` 的归一化坐标渲染 SVG 散点，画布比例取自 `Round.canvas`；旧局无坐标显示说明文字。Chromium 实跑：真实一局 13 命中→13 个圆点；隔离配置内注入 48 命中样本局，圆点按坐标铺开、`aria-label` 与计数一致。无头环境指针锁定后鼠标位移不生效，分散命中只靠样本局与单测坐标映射覆盖。 |
| 2026-12-13 | M16 性能基线：`tests/perf/baseline.test.ts` 固定输入 + 阈值，随全量测试运行。 |
| 2026-12-13 | M16 错误与日志规范：新增 `app/logger.ts`（注入式 `Logger`，sink 抛错不打断流程）与 `app/config-file.ts`（配置导入失败返回页面文案）；移除最后一处 `window.alert`；边界脚本新增「禁止 `alert(`」「禁止 `logger` 之外的 `console.*`」。 |
| 2026-12-13 | M16 用例下沉与状态机解耦：`app/session-setup.ts`（会话配置组装）、`app/round-persist.ts`（结算落库）、`app/flow.ts`（`idle → training ⇄ paused → result`）；`main` 用 `SCREEN_OF`/`PHASE_OF` 映射路由，暂停/恢复不再读 `router.current()`。浏览器实跑开始/暂停/恢复/重开/退出/调整参数/结算六条路径。 |
| 2026-12-14 | STFT 修正：FFT 位反转表改 Uint16、段尾对齐下一段起点，`ANALYZER_VERSION` 升至 `stft-2`；旧拍谱缓存下次自动重算，实曲复听待用户。 |
| 2026-12-14 | 本机曲库拍谱恢复：保存/删除按需回收本曲 `beats-v1.tmp`（严格普通文件、≤4 MiB），失败清理本次残片；同曲保存与保存/删除互斥返回 409。 |
| 2026-12-14 | 写入失败提示：非数字 `areaW/areaH` 拒绝；`writeJson` 失败上抛；成绩写失败不打断结算并在结果页提示，预设保存失败显示设置页提示；配置导入提示不再被分区重置清空。 |
| 2026-12-14 | P2 收口：#329 与 #314 同源，本轮合并修复；仅 #319 随 P1 修复，其余合计本轮 33 个独立问题。双 `tsc`、边界、`node --check scripts/e2e/run.mjs` 通过；9 个受影响区域（未跑 perf）46 文件 509 项通过。按条键 `{order,value}` + 旧数组只读合并/JSON `null` 墓碑、清历史删 `rounds:` 前缀、逻辑封顶 200；Edge 5193 双标签重载后 IDB 20 条日志、新成绩/预设各 40+、旧数组 2 局/1 预设均在，210 局封顶 200。 |
| 2026-12-14 | 浏览器与服务回归：Vite 5187 实际流程（暂停退出、完局、刷新、清历史/全部取消确认）与写失败注入；切歌失败仍可试听、启动存储被禁可见提示；5192 半径/区域鼠标键盘、重置被拒提示、1440/390 图表比例；5191 45 s WAV 分块进度 0/0.444/0.889/1 与中止；spike 锁定未确认不报成功、音频关闭结果不被覆盖；服务超时/诊断、临时库启停隔离、门禁多行跨层与 fetch 通过。 |
| 2026-12-14 | 桌面独立 app 调研完成：结论为 Electron 45.x 首选（代码迁移小、整壳估算 2–4 人周 `[INFERENCE]`、曲库服务可由主进程原样承载），Tauri v2 仅在体积硬约束时备选，原生重写 11–18 人周且须先过指针门禁；文档 [`architecture/desktop-app.md`](../architecture/desktop-app.md)；未改代码。 |
| 2026-12-14 | 非 WebView 组合路线调研完成：GPUI 不作基础（无 raw input/`ClipCursor`、无纹理直传、`publish = false`）、MyGo 有条件可用（缺 Raw Input，需自建约 200 行）、推荐 Rust 最小组合（winit + wgpu + egui）10–15 人周或 C# Avalonia 9–13；先跑 3 个 spike；见 [`architecture/desktop-app.md` §5](../architecture/desktop-app.md)。 |
| 2026-12-14 | Rust 学习型实施路线成文：12 关 37 人日（36 + M0 0.5 + G1 0.5；含学习/试错系数 1.4–1.6 约 52–60），本机全量依赖冷编译 1m56s 实测，wgpu 30 / egui 0.38 / cpal 0.18 / symphonia 0.6 / rubato 5.1 关键 API 漂移清单；文档 [`architecture/rust-app-plan.md`](../architecture/rust-app-plan.md)；未开发未提交。 |
| 2026-12-14 | Rust 路线补外部方案对照（`rust-app-plan.md` §3.5）：采纳 winit+egui+wgpu 与 Painter 先行、目录/抽象保留、输入与呈现解耦；eframe 不作主线（0.38 `App` 无 `DeviceEvent` 钩子，`MouseMotion` 在 `wgpu_integration.rs:506` 被 egui 消费，仅留 0.5 日 M0 热身）；rodio 驳回；测试口径改按本节实测（隔离树 504 项 / 工作区 509 项）；新增 G1 输入门禁（0.5 日，不改 12 关编号）。未改代码。 |
| 2026-12-14 | 内置盖亚五段恢复为用户原始完整未处理录音（仓库外 `%USERPROFILE%/AudioWork/aim-demo-gaia-hit-2026-12-13/source`），不改代码与混音，单声 12 ms 淡出保留，有配乐仍用节拍回声；同步运行时模型 §6 与相关当前文档，验证证据待补。 |
| 2026-12-14 | 历史拍点起音回声 + 实时静音同步（含跨标签与暂停恢复）+ 命中日志 `hit.meta` 诊断（音源/实际增益/取样/拍点）；同步运行时模型 §6/§8、需求与原型文档；双端 tsc、边界检查、tests/{audio,app,integration,ui,model,store} 39 文件 438 项通过，隔离 Edge + 临时曲库真实 UI/指针锁定实测回声与静音切换；未做物理扬声器/真人听感验收，未提交。 |
| 2026-12-14 | 回声增益改为可听音乐 0 dB 基准 + 削波余量上限（回退包/click 保持 −9 dB），新增 `echoHitGain`，候选/包络/弱片段归一化不变；同步运行时模型 §6、需求、原型与数据模型注释；双端 tsc、边界检查退出 0，tests 39 文件 443 项通过；受控 OfflineAudioContext 对照与 0 dB 听感件路径见 §6，未做扬声器/主观听感，未提交。 |
| 2026-12-14 | 回声瞬态增强：强拍按 120 ms RMS 选最强（平手取较新），包络改为 1 ms 起音/保持 8 ms/30 ms 指数降至 30%/末尾 8 ms 收尾（短片段等比压缩）；同步运行时模型 §6、需求与原型文档；双端 tsc、边界检查、tests 39 文件 444 项通过；隔离 Edge UI 音量与 OfflineAudioContext 实测见 §6，未做真实歌曲/物理听感验收，未提交。 |
| 2026-12-14 | 新增 M19 进行策略与连续训练：Settings「进行」分区（索引 6，共 8 项，数据与关于顺延 7）、`playPolicy` / `durationSec` 10–300 / `playRounds` 1–50、固定/同曲多轮/无尽单曲/无尽列表、连续音乐 `baseMs` 与 `timelineWindow`、逐轮落库与退出语义；同步需求、运行时、数据模型与原型；双端 tsc、边界、tests 40 文件 452 项通过，隔离 Edge 四策略实跑见 §6，未做真实曲目加载失败与真人长时试玩，未提交。 |
| 2026-12-14 | 音乐驱动进行策略改为整曲时长：非 `fixed` 隐藏并忽略 `durationSec`，每轮取当前曲目精确 ms（无尽列表各曲自身时长）；`Round.durationMs` 精确、`params.durationSec` 向上取整 1–900，训练设置校验仍 10–300；同步需求、运行时、数据模型与原型；双端 tsc、边界、tests 40 文件 457 项通过，隔离 Edge port 5204 四策略验收见 §6，未做真人长时试玩，未提交。 |
| 2026-12-14 | 靶点最小半径 8→2 px（直径最小 4 px，上限/默认/预设不变）：`validateTargetSpec` 2–200、`sizeCurve.fromPx` 2–400（`toPx` 仍 1）、`validateRound` 参数 2–40、`migrateTraining` 夹取 2–40、配置校验 2–40、Setup/Settings 滑杆 min=2；同步需求、数据模型、运行时与原型文档；双端 tsc、边界检查、全量 48 文件 553 项通过，隔离 Edge 实点 Setup/Settings 键盘到 2 并保存，证据见 §6；未提交。 |
| 2026-12-15 | 命中回声诊断插桩：全路由混音/上下文快照 + 回声选择/峰值/时间/同步漂移/拍谱摘要字段，`sync` 漂移与重启计数，`contextDiagnostics`，命中日志 `meta` 字段随 JSON 头往返；同步数据模型 §3.2、运行时 §6/§8、音乐接入 §4.2 与 roadmap；双端 `tsc --noEmit` 0、边界检查通过、全量 vitest 48 文件 579 项通过；未改播放行为，未提交。 |
| 2026-12-14 | 新增靶点位置策略：`Preferences.position` 扩为 uniform/center/circle/x/y/distance，新增 `positionRadiusPx`（默认 120）与 `positionThresholdPx`（默认 200），0–10000 整数；`SpawnerConfig.placement.strategy` 与可选 `circleRadiusPx`/`maxDeltaXPx`/`maxDeltaYPx`/`maxDistancePx` 快照字段；设置分区 4 标签改「位置策略」并按策略显示条件字段；同步需求、数据模型、运行时与原型文档；全量 48 文件 573 项通过；隔离 Edge 设置页实点保存/持久化/恢复默认证据见 §6；未提交。 |
| 2026-12-15 | 新增命中短时增强策略：`Preferences.echoStrategy`（slice/boost，默认 slice）、`echoBoostDb`（0–12，默认 6）、`echoBoostMs`（50–400，默认 150，slice 下也校验）；`hit-gain.ts` 新增 `hitBoostFactor`/`capMusicBoost`/`musicBoostGain`/`BOOST_GAIN_CEILING`；`TrainingMusic.playHitBoost` 音乐增益节点包络与取消/重触发；设置页「音效」分区条件字段与保存/恢复默认；命中日志 `audio:"boost"` 字段；同步数据模型、运行时 §6/§8、音乐接入、原型 §3.2、需求与 roadmap；双端 tsc、边界检查、全量 vitest 48 文件 595 项通过；隔离 Edge 设置页验收（port 5209，见 §6；副标题更新后 port 5210 复验）；用户实曲试听确认短时增强效果很好（2026-12-15），默认保持 `slice`，未改代码。 |
| 2026-12-15 | 新增训练录制与保存（M20）：`Preferences.recordTraining`（默认 false，数据与关于分区 7）、`src/audio/recording.ts`、`main.ts` 首帧起录/暂停同步/结算前停止/丢弃、`TrainingMusic`/`AudioBus` 输出端录制抽头、结算页训练录像卡片与手动下载（Blob 不落库）；同步运行时 §10、数据模型 §3/§3.1、技术选型、音乐接入 §4.1、原型 §2/§3.3/组件表、需求 §3/§4、roadmap；双端 tsc、边界检查、全量 vitest 49 文件 613 项通过；隔离 Edge 159（port 5211 + test-library，见 §6）验收通过；未做真人长时/实曲听感复听，未提交。 |
| 2026-12-16 | M4A 导入后设置页显示待保存但曲库看不到：未保存草稿在曲库补禁用行「待保存 · 保存后入库」并计入总数、不误报空库；重选/重导已保存且当前生效同曲不标脏、不显示待保存、不拦截离开；同步原型 §3.4、接入设计 §2.2、运行时模型；查明本地 5173 旧服务启动早于 server/media.ts 改动（`launch.ts` 不热重载 server TS）导致上传被旧代码拒绝，重启 5173 服务加载新代码（`%TEMP%/aim-demo-service-5173.log`）；未提交。 |
| 2026-12-16 | 新增 M4A 音乐导入支持：`MusicTrack.format` 增加 `m4a`、客户端 `.m4a` 扩展名/音频 MIME 校验与提示、服务端 ffprobe/ffmpeg `-format_whitelist mp3,wav,ogg,mov,mp4,m4a`、容器 mp4/m4a 归为 `m4a`、仅单一 AAC 音轨（拒绝真实视频流/多音轨/非 AAC，封面 `attached_pic` 除外）、`source.m4a` 与 `audio/mp4` MIME；同步需求、技术选型、数据模型、运行时、音乐接入、原型、README 与 roadmap；双端 tsc、边界检查、全量 vitest 49 文件 618 项通过；隔离 Edge 真曲（`%USERPROFILE%/Downloads/Growl.m4a`，临时库）验收：3:27 / 约 180 BPM / 624 鼓点、保存与刷新持久化、试听状态切换、无控制台错误，证据见 §6 与 `%TEMP%/aim-m4a-accept-20261216/`；未提交。 |
| 2026-12-16 | 初次修复音乐模式内置 Lua 位置脚本 leadMs 大于拍间距时整局 0 靶：`next_beat_ms` 仅给立即下一拍且游标只在拍消耗时推进，`beat-lead < now+32` 使脚本持续返回 `nil`；加入宿主整拍跳过与合成拍点回归（**注：该 624 拍/首靶约 77ms 夹具是合成拍点，不是真实 Growl，且未覆盖真实 App 的 scriptId 改写，当时实际未生效**）；整段无可排拍点保持无靶等待至结算。 |
| 2026-12-16 | Growl 0 靶真实根因修复 + 配置编辑器验收：`main.ts launchRound` 把 `session.scriptId` 从请求名 `center.lua` 改写为运行器裸 ID `center`，而会话此前按 `isBundledSpawnScript(scriptIdForLog)`（期望 `center.lua`）判断跳过策略，真实 App 从未启用；匿名用户保存局 RoundLog V2 实测 `scriptId:"center"`、`targetCount:0`、`scriptParams.leadMs=1000`。修复：`buildSessionSetup` 以请求脚本/模式/最终参数显式计算 `SessionConfig.scriptBeatPolicy={skipLeadMs}`，会话只读显式策略、不再猜脚本名且 V2 日志 ID 保持 `center` 不变；`input.beats` 成为唯一音乐拍点来源；开局前校验内置音乐脚本在 `beatStep` 抽样后至少有一拍满足 `leadMs+32`，否则走既有准备失败路径显示可操作文案（dev 实测设置页页脚可见，截图 `%TEMP%/aim-growl-e2e-20261216/dev-setup-validation-error.png`），运行中曲尾拍点耗尽仍正常等待不报错；回归覆盖真实 setup+裸 runner ID、重启、自定义脚本名、非音乐脚本与两条校验分支。真实浏览器证据：隔离 `--test-library` 5341 导入真实 Growl.m4a 与 624 拍原拍谱（未触碰生产库），生产包与 Vite dev 均用自动提前量 1000ms（种子历史 RT 1279）看到中心靶并真实指针点击命中（隔离 headed Edge `命中 2 / 点击 2`，ego 截图可见中心靶；自动化 ego/headless 环境不授予 Pointer Lock；原曲 Growl 仅验证开局可见靶与真实点击，未跑完整 3:27 整曲，整曲完局证据来自下方真实 Growl 12s 片段）；真实 Growl 12s 片段整曲模式精确配置（`radiusPx 10`、custom、区域 0.6×0.6、refresh 0、`center.lua`、threshold 200、music、interval 1000、beatStep 1、leadMs 0 auto→1000、count 5）dev 实测完局：RoundLog V2 `scriptId:"center"`、`scriptParams.leadMs=1000`、`targetCount:33`、`hits:2`、`clicks:2`、`beatOffsetMs -732/-795`、`durationUs 11985000`、`sampleHz 60`；对照显式短提前量 `leadMs=280`：`targetCount:35`、命中 `beatOffsetMs +63`。截图：`%TEMP%/aim-growl-e2e-20261216/{full-growl-playing-target,edge-full-growl-hit-visible,dev-full-growl-target,dev-clip-growl-target,dev-clip-growl-hits}.png`。同轮 UI 证据：配置文件改全宽编辑器、上置标签、工具条与折叠说明；隔离 Vite 5342 实点/键盘验证格式化、应用、字段报错与恢复、长 ID 换行；1440×900 编辑器宽 978px、四按钮单行，390×844 四按钮 2×2 首屏可见、无横向溢出；`tests/ui` 3 文件 49 项通过。门禁：双端 `tsc --noEmit` 0、边界检查通过、`tests/{ui,app,game,integration}` 29 文件 317 项通过；未提交。下一步：用户在自身真实浏览器用保存的 Growl 设置做一次人工确认（可见靶、命中、合拍偏差与 Pointer Lock）。 |
| 2026-12-16 | 发布收口（用户确认）：训练脚本 UI 修复后训练成功（仅确认可正常进入训练/出靶，不推断完整歌曲或手动音频听感验收）；训练脚本/配置说明卡复用 `.pref-note`（深色 `--dark`）、配置文件 JSON 布局、内置 Lua 音乐拍点 `scriptBeatPolicy` 整拍跳过与 `beatStep` 抽样后无可排拍点开局预检、`PlayController`/`RoundResultManager` 拆分与异步 `restart` 重接、Vite `optimizeDeps.include:["wasmoon"]` 冷启动修复均同步文档；双端 `tsc --noEmit`、边界检查与全量 vitest 707 项/56 文件通过。 |
