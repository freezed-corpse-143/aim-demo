# Roadmap 与进度（唯一事实来源）

> 本项目**只有这一份进度文档**。每次改动完成、每次提交前，更新下表的「状态 / 证据 / 下一步」。
> 不要新建 `progress.md`、`TODO.md` 或类似文件。

最后更新：2026-12-12 · 索引：`codegraph init`（36 文件 / 622 节点 / 1 915 边）

## 0. 快照

| 指标 | 当前值 | 取证命令 |
|---|---|---|
| 类型检查 | 通过（0 错误） | `./node_modules/.bin/tsc --noEmit` |
| 单元/集成测试 | **247 通过 / 27 文件** | `./node_modules/.bin/vitest run`（2026-12-12） |
| 浏览器验收 | 真人确认锁定/命中、暂停/恢复/失焦、结算/历史；回退与 4K 未验 | 见 §6 证据 |
| 运行时依赖 | 0 | `package.json` |

受影响区域可按 `tests/model`、`tests/store`、`tests/game`、`tests/app`、`tests/render`、`tests/ui`、`tests/integration`、`tests/audio` 分别运行；以上全量结果是本次快照，旧阶段的分区域计数仅作历史证据。
## 1. 里程碑

状态：✅ 完成 · 🟡 部分（有代码未接线/未验收） · ⬜ 未开始

| # | 里程碑 | 状态 | 验收标准 |
|---|---|---|---|
| M0 | 需求、数据模型、运行时模型、技术选型 | ✅ | `docs/{requirements,architecture}` 各份互不矛盾，示例 JSON 可解析 |
| M1 | 风险 spike（指针/音频/日志） | ✅ | 三个 spike 有实测数字并写回 [`../architecture/tech-stack.md §6.1`](../architecture/tech-stack.md) |
| M2 | 工程骨架与共享契约 | ✅ | Vite+TS+Vitest 可跑；`src/model/types.ts` 为唯一契约 |
| M3 | 计算层（指标/校验/映射/校准/PRNG） | ✅ | 39 测试；文档数值对拍 |
| M4 | 存储层（localStorage / IndexedDB / 迁移） | ✅ | 21 测试；损坏 JSON 不抛错；200 局上限 |
| M5 | 时序与输入基础件 | ✅ | `app/session.ts` 已接 `game/loop.ts`；`main.ts` 已接 `game/input.ts`；17 个 game 测试 |
| M6 | 七屏 UI（VNode 工厂） | ✅ | 22 测试；每屏单一根节点与 `data-screen` |
| M7 | 路由与应用外壳 | ✅ | 8 单测 + 浏览器 14 次跳转 |
| M8 | 配置系统（文件→UI→编辑→写回→热更新） | ✅ | 10 单测 + 双标签页实测（§6） |
| M9a | 靶点属性模型（TargetSpec / 池 / 校验 / 迁移） | ✅ | 15 测试；`Round.spawner.targets` 快照可校验 |
| M9b | 训练会话核心 | ✅ | 接线完成：真实浏览器跑完一局并落库；见 §2 |
| M10 | Canvas 渲染与准星/命中动效 | 🟡 | 内线移动/开火扩散、有限轨迹和 1080p 比例缩放已接；burst/freeze、4K 真人验收待做 |
| M11 | 音频（命中音导入 / 语音 / 总线） | 🟡 | 总线 + 导入 + 未解锁提示已接；语音/ducking/连击层待做 |
| M12 | 行为日志采样与持久化 | ✅ | 60 Hz SoA + 事件 → IndexedDB；`Round.logId` 已落库；见 §5 |
| M13 | 校准流程（360° 横扫） | ✅ | 三次划动 + 偏差提示 + 保存；下一局快照携带 |
| M14 | 统计聚合与筛选 | ✅ | 7/30 天筛选、跨局聚合、真实 SVG 趋势、确认清空历史与日志已接 |
| M15 | 端到端门禁与异常处理 | 🟡 | 固定 seed 集成 + 可重跑 E2E（暂停作废/完局落库/筛选）；真实指针命中尚无 E2E 证据 |
| M16 | 工程规范落地 | 🟡 | 文档结构、固定 seed 集成及基础 E2E 已建；CI/lint/性能门禁待建，见 §10 |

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
- 未实现模式改为 fail fast（`timing.mode` 仅 afterHit、`placement` 仅 uniform、`motion` 仅 static）。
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
- `AudioBus.decodeAudioData/setSample`：导入样本优先于内置 click，按 `gainDb` 缩放；解码失败自动退回内置。
- 浏览器实测：构造 100 ms WAV 两次导入 → 仅 1 个 pack/asset（去重），`hs_e00254b728ff` 选中，下一局 `Round.hitSoundPackId` 对齐。
- 未做：语音包、连击层；未解锁提示见下方本次补充。

状态 🟡（2026-12-12，最小闭环）：
- `audio/limiter.ts`：retrigger + polyphony 纯逻辑（6 测试）。
- `audio/bus.ts`：懒创建 `AudioContext`、`unlock()`、LCG 确定性 50 ms click、8 声部/30 ms retrigger（`main.ts` 传入）、抢最旧声部、muted/音量阻塞计数。
- `main.ts`：命中（`session.click() === true`）即 `playHit()`；首次 `pointerdown` 解锁。
- 浏览器证据：`unlock → running`；10 次间隔 40 ms 命中 → `played=10 / blocked=0 / active=0`；muted 总线 `blocked=1`。
本次补充（2026-12-12）：Playing/Settings 提示未解锁、静音/不支持状态；浏览器在设置页首次点击前显示「音频未解锁」，点击后提示清空。未做：语音/ducking/连击层（没有真实语音素材与触发交互，不先造空管线）。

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

| 能力 | 证据 |
|---|---|
| 指针原始增量 | [`tech-stack.md §6.1`](../architecture/tech-stack.md)：`unadjustedMovement` granted，~108 Hz |
| 音频 | 同上：`baseLatency` 10 ms + `outputLatency` 40 ms；8 声部 0.2 ms |
| 日志开销 | 同上：7200 样本 0.7 ms，14 B/样本 |
| 路由 | 浏览器实跑 14 次跳转（home→stats→settings→setup→playing→paused→setup→playing→paused→playing→paused→home→result） |
| 配置热更新 | 双标签页：A 写 0.77 → B 读到 0.77；B 写 0.33 → A 无刷新变 0.33 |
| 测试 | `./node_modules/.bin/tsc --noEmit` 退出 0；`./node_modules/.bin/vitest run` 247/247 通过（27 文件）；浏览器脚本 `node --check` 退出 0 |
| 会话核心 | `tests/app` 42 通过：倒数/命中/空枪/armed/多段/到期/暂停/重开/fail-fast/结算组装 |
| 渲染器 | `tests/render` 15 通过 + Chromium 截图（准星与目标位置正确，DPR 1.5） |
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
| 准确率一致性 | 模型测试：0 点击、空枪、到期漏球及旧局未知计数；新局 `Round.misses` 落库，旧局可能有到期漏球时准确率为 `—`；跨模块固定 seed 命中+空枪→组局→落库→历史准确率 50% |
| 输入回退 | `tests/game/input.test.ts`：原始输入拒绝→普通锁定成功触发重新校准，保存 manual 后跳过原始输入请求以避免校准循环；双失败提示；真实鼠标回退仍待验收 |
| 真人手感 | 用户实测反馈：检查清单 1–3 通过——真实鼠标锁定并命中/空枪、Esc 暂停恢复与失焦暂停、完成局结算及历史新增/中途退出作废；未提供设备、浏览器、逐项计数，原始输入拒绝回退及 4K 未验。 |
| 渲染增量 | `tests/render` 覆盖扩散、轨迹与缩放；Chromium 1707×943、DPR 1.5 显示目标和准星；离屏 3840×2160 CSS 画布、DPR 1.5 得到 5760×3240 PNG；1080p 离屏合成 300 帧中位数 0 ms（计时量化，非真机性能门禁） |
| 音频解锁提示 | 浏览器设置页首次点击前「音频未解锁：点击页面启用声音」，点击后提示清空 |
| 筛选与趋势 | 浏览器脚本：7 天筛选 `aria-pressed=true`、SVG namespace 正确、跨局聚合显示；截图 `%TEMP%/aim-demo-stats-e2e.png` |
| 数据清除 | `tests/store/local.test.ts` 只删应用键且保留同源其它键，拒绝写入会报错；`tests/store/idb.test.ts` 同事务清空 assets/logs；浏览器先取消/后确认分别验收统计页历史清空和设置页全数据重置，最终 `appKeys=[]`。日志库不可用时统计页拒绝假清空并提示。 |
| 可重跑 E2E | `./node_modules/.bin/vite --port 5176 --strictPort --bypass-lock`（与 5175 真人验收服务并存）+ `ego-browser nodejs < scripts/e2e/run.mjs`：暂停计时冻结、退出不落库、10 s 完局新增 1 条、返回首页/筛选、取消/确认清空与日志清理通过；不含真实指针命中 |

## 7. 需求追溯

| 需求/能力 | 模型 | 代码 | 状态 |
|---|---|---|---|
| 点球规则与准确率口径 | requirements §4 | `Round.misses` 写入/迁移；`app/session.ts` 与 `model/metrics.ts` 同用 `clicks + misses` | ✅ 旧局未知显示 — |
| 准星参数化图示 | runtime §1 | `render/crosshair.ts` + `render/canvas.ts`（静态参数、移动/开火扩散） | 🟡 精灵层与真机验收待做 |
| 输入映射 / 灵敏度 | runtime §2 | `model/mapping.ts`、`model/calibration.ts`；原始输入回退进入校准 | 🟡 真人手感未验收 |
| 移动轨迹动效 | runtime §3 | `render/canvas.ts` 有有限衰减轨迹与 reduced-motion 关闭 | 🟡 真机手感待验收 |
| 靶点属性模型 | runtime §4.1 | `types.ts TargetSpec`、`migrations.ts`、`validate.ts` | ✅ 15 测试 |
| 生成策略 + 外置脚本 | runtime §4 | `SpawnerConfig`（含池）已建模；无调度器/脚本执行器 | 🟡 |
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

## 8. 下一步（按顺序；当前焦点）

本节保留执行顺序与验收条件；已完成项以 §6 的实测/测试为证，未做的真人输入步骤不得被自动化结果替代。

| 顺序 | 本轮状态 | 余下验收 / 下一步 |
|---|---|---|
| 1 · 准确率 | ✅ 实时与历史统一用 `点击+到期漏球`；新局存数值，旧局不明时显示 `—` | 已覆盖 0 点击、空枪、到期漏球、旧局未知，见 §6；v0 默认无超时仍等于命中÷点击。 |
| 2 · 真实输入 | 🟡 基本路径用户确认通过 | 用户确认清单 1–3 达到；原始输入拒绝后的普通锁定/校准循环、锁定双失败及设备/浏览器/计数细节仍无真人证据，不标完整验收。 |
| 3 · M10 | 🟡 扩散/轨迹/缩放、4K 离屏出图完成 | 真机做 1080p 与 4K 截图/像素测量及真实负载帧耗时；burst/freeze/shake 待确定是否值得投入，精灵素材未提供时不造空管线。 |
| 4 · M11 | 🟡 未解锁提示完成 | 语音包/ducking/连击层需要真实素材、触发规则与验收场景，再按 `runtime-model.md §5–6` 开切片；当前导入、限流与静音能力保留。 |
| 5 · M14/M15 | 🟡 M14 全部完成，M15 基础集成/E2E 完成 | 统计页清空历史和设置页全数据重置均经取消/确认验收；E2E 的真实指针命中与锁定失败仍需实机可重跑证据。 |

下次优先补第 2 项回退/锁定失败的真人证据与设备信息，再处理 M10 真机 4K/帧耗时及 M15 指针 E2E；清单 1–3 已由用户确认通过。

执行门禁：每次行为改动按 `./node_modules/.bin/tsc --noEmit`、受影响区域的 `./node_modules/.bin/vitest run tests/<area>` 验证；UI 改动须浏览器实跑并写证据；提交前按仓库 DoD 跑全量。未执行的检查不得写作通过。

## 9. 风险与阻塞

| 风险 | 状态 | 处理 |
|---|---|---|
| `unadjustedMovement` 在非 Chromium 被拒 | 自动路径已接，真人未验 | 普通锁定成功后转校准页，保存 manual 后直用普通锁定；用真实鼠标验收跨浏览器回退 |
| 60 Hz 日志不足以刻画快速微操 | 待测 | 需要时升 120 Hz（仍受设备上限） |
| 无真实指针输入时浏览器验证受限 | 已知 | 单测注入 + 人工手感验收 |
| 旧局到期漏球数缺失 | 已处理显示语义 | 可疑旧局保留 null、准确率显示 —；新局存数值，勿伪造历史结果 |
| 训练参数与历史局参数不一致 | 未处理 | M9 落库时以 `Round.params` 为准 |

## 10. 工程规范落地（M16）

依据 [`../工程规范.md`](../工程规范.md) §12。文档结构重构已完成；其余按优先级推进，不与功能里程碑抢跑。

| 项 | 状态 | 完成标准 |
|---|---|---|
| 文档按 requirements/design/architecture/development 重组 | ✅ | 本提交；相对链接全部可解析 |
| 应用服务层（`app/` 用例） | ⬜ | `main.ts` 只装配；会话/结算用例有独立测试 |
| 会话状态机 | 🟡 | `app/session.ts` 已管理状态；路由仍表达 playing/paused，后续解耦 |
| lint + import 边界 | ⬜ | ESLint 规则拒绝 `ui→store/app`、`model→平台 API` |
| CI | ⬜ | Actions 跑 `tsc` + `vitest` + `build` |
| 集成测试 | ✅ | `tests/integration/training.test.ts`：固定 seed 命中/空枪 → 结算 → 落库 |
| E2E 脚本 | 🟡 | `scripts/e2e/run.mjs` 可重跑无指针闭环；真实鼠标命中与回退仍须人工验收 |
| 错误与日志规范 | ⬜ | `Logger` 注入；导入失败走 UI 提示，移除 `alert` |
| 性能基线 | ⬜ | `tests/perf` 阈值门禁 |
| 版本单一来源 | ⬜ | 为 `package.json` 建立版本来源并移除 `main.ts` 硬编码的 `0.1.0` |
| Agent 协作流程 | ✅ | [`agent-workflow.md`](agent-workflow.md) + [`agent-registry.md`](agent-registry.md)：按切片派角色，绑定内置 Agent 与真实通信原语 |

## 11. 变更记录

| 日期 | 变更 |
|---|---|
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
