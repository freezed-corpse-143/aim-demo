# Rust 桌面版：学习型实施路线

> 调研日期 2026-12-14。本文只定**学习路径**与已验证的 API 事实，**不改变** [`tech-stack.md`](tech-stack.md) 的锁定决策，也不改变 [`desktop-app.md`](desktop-app.md) 的选型结论；冲突时选型以那两份为准，版本/API 事实以本文 §2、§8 为准。
> 来源：docs.rs 逐页 API 核对（design 调研）、12 关学习路线（learn 调研）、本机构建实测（env 调研）、参考实现清单（refs 调研）。仓库基线 `3c2d103`。未建工程、未改代码、未提交。

## §1 定位

这是**学习项目**：用 Rust 重写本仓库的训练闭环，把"会写 TS"练成"能独立写 Windows 桌面应用"，不是发布工程。三个阶段：

| 阶段 | 一句话目标 |
|---|---|
| 能跑 | `cargo run` 出一个不闪、不空转的窗口，帧时间可见（M1–M2）。 |
| 能练 | 一局"倒数→训练→结算"全程可玩，成绩与日志落盘（M3–M9）。 |
| 能发 | 音频/拍谱驱动出靶，安装包可装可更新（M10–M12）。 |

**M0 工具链体检（0.5 人日，非关卡、不进 12 关编号）**：`eframe` 空窗口 + wgpu adapter 名打印，只验工具链与 GPU，不算学习关卡，位置见 §4 表前注。

**先不做**：独占/低延迟音频模式、多语言、主题系统、云同步、代码签名与自动更新托管——都等到最后一关（M12 之后）再评估。桌面外壳本身仍是待决策项（见 desktop-app.md），本路线只覆盖 Rust 组合。

## §2 版本锁与 API 漂移

新手翻车最多的不是逻辑，是**照教程写就编译不过**。下表每行都来自 docs.rs 实测核对：

| crate | 锁定 | 必须知道的一处变化 |
|---|---|---|
| winit | 0.30.13 | `ApplicationHandler` + `EventLoop::run_app(&mut app)`；`DeviceEvent::MouseMotion` 要显式 `listen_device_events(DeviceEvents::Always)` 才发 |
| wgpu | 30.0.2 | `get_current_texture()` 返回 `CurrentSurfaceTexture` **枚举**（不是 `Result`）；`present` 移到 `Queue::present(tex)`；`SurfaceConfiguration::color_space` **非 `Option`**、默认 `SurfaceColorSpace::Auto`（按格式解析为 `Srgb`）；`request_adapter/request_device` 是 async（`pollster`）；`InstanceDescriptor::new_without_display_handle()`（**无 `Default`**）；`request_device` 不再收 trace path |
| egui | 0.38.0 | 根入口是 `run_pass`/`run_ui`，**没有 `Context::run`** |
| egui-winit | 0.38.0 | `State::new(ctx, ViewportId, &dyn HasDisplayHandle, Option<f32>, Option<Theme>, Option<usize>)`；`take_egui_input(&window)` |
| egui-wgpu | 0.38.0 | `Renderer::new(device, format, RendererOptions)`；`render` 要 `RenderPass<'static>`（`forget_lifetime`），且**必须先 `update_buffers`** |
| cpal | 0.18.2 | `build_output_stream` 第 5 参是 `timeout: Option<Duration>`；`SampleRate(u32)` 非裸 `u32` |
| symphonia | 0.6.1 | 探测是 `Probe::probe`（不是 `format`）；解码 trait 是 `AudioDecoder::decode(&Packet)`；`make_audio_decoder(&AudioCodecParameters)` |
| rubato | 5.1.1 | **无 `SincFixedIn`/`FftFixedIn`**：离线 `Fft::new`、实时 `Async::new_sinc`，输入输出走 `audioadapter` 的 `Adapter`/`AdapterMut` |
| rusqlite | 0.44.0 | `bundled` 自带 SQLite 源码；`transaction()` 默认 DEFERRED，批量写要显式提交 |
| egui_plot | 0.39 | 签名未逐页核对；统计折线可先 `Painter` 手绘，不必引 |

> wgpu 31 已发布（2026-12-04），**不要**追新：egui-wgpu 0.38 直接依赖 `wgpu = "30.0"`，升 31 会类型分叉成两个 device。

## §3 分层与迁移映射

```mermaid
flowchart TD
  platform[platform: winit 循环 / WM_INPUT / 路径] --> gfx[gfx: wgpu device + field]
  platform --> audio[audio: cpal 流 + 音频时钟]
  input[input: counts 累积] --> app
  gfx --> ui[ui: egui 8 屏]
  gfx --> app[app: 会话状态机 + 组装]
  audio --> analysis[analysis: symphonia / rubato / FFT]
  analysis --> app
  store[store: rusqlite] <--> app
  ui <--> app
```

依赖方向单向：`model` 不碰平台与 IO；`ui`/`gfx`/`audio` 不互相依赖，只经 `app` 与 `RenderFrame` 通信。TS 侧 9356 行按此压缩（只留会影响写码的模块）：

| TS 模块（行） | Rust 文件 | 性质 | 验收 |
|---|---|---|---|
| `model/prng.ts`(14) | `model/prng.rs` | 机械（逐位一致） | 前 5 值 `to_bits` 相同 |
| `model/{validate,metrics,rhythm,mapping,calibration,behavior}.ts`(~740) | `model/*.rs` 6 个 | 机械 | 同数用例全绿；`misses` 保持三态 |
| `model/types.ts`(768) | `model/types.rs` | 半机械（enum + serde camelCase） | Round JSON 往返 |
| `game/loop.ts`(80) | `time/loop.rs` | 半机械（rAF→WaitUntil） | timing 9 用例 |
| `game/{pointer,sampler}.ts`(75) | `input/accum.rs`、`game/sampler.rs` | 机械 | 缓冲/hz/consume 3 用例 |
| `game/input.ts`(123) | `input/raw.rs` | **重写**（DOM→WM_INPUT） | counts CSV，系统加速开/关差 ≤1% |
| `app/session.ts`(485) | `game/session.rs` | 半机械 | 32 用例 + 黄金出靶序列 |
| `app/{round,log,round-persist,config}.ts`(~540) | `app/*.rs` 3–4 个 | 半机械/机械 | 降级三态 + 事务回滚 |
| `render/canvas.ts`(385)+`fx`+`crosshair` | `gfx/field.rs` + shader | **重写**（Canvas→管线） | 双后端金图 ≤2px |
| `ui/router.ts`(89)+`screens/*`(1086) | `ui/router.rs`+`ui/screens/*` | 重写（VNode→egui） | 8 屏人工 + 表单单测 |
| `audio/{bus,limiter,hit-gain}.ts`(290) | `audio/{engine,limiter,hit}.rs` | 半机械 | 离线混音，8 声部可辨 |
| `audio/beats.ts`(316)+`music.ts`(272) | `dsp/{fft,beats}.rs`+`audio/decode.rs` | 机械（算法同构） | 120 BPM 拍点 p99 <1 帧 |
| `store/{local,migrations,idb}.ts`(857) | `store/{db,migrations}.rs` | 半机械（迁移**必须机械**） | 200 局 <50ms；每 schemaVersion 夹具 |
| `server/library.ts`(423) | `library/mod.rs` | 半机械（删 HTTP） | 路径穿越/硬链接/超限被拒 |
| `main.ts`(1810)、`ui/dom.ts`、`server/{http,launch,service}`、`music.worker.ts` | — | **删除/拆解** | E2E 人工清单 |

### 频率 / 线程 / 时基

| 通道 | 线程/载体 | 频率 | 时基 | 去向 |
|---|---|---|---|---|
| 鼠标原始增量 | WM_INPUT 消息窗（winit 主线程泵） | 设备回报率（浏览器侧实测 ~108 Hz；WM_INPUT 值由 G1 填） | 收包时打 QPC | 环形缓冲 → 逻辑 120 Hz 消费 |
| 游戏逻辑 | 主线程固定步长 | 120 Hz（`STEP_MS = 1000/120`） | QPC 累计器 | 出靶/命中/日志 |
| 画面呈现 | 主线程 `ControlFlow::WaitUntil` | 144 Hz `PresentMode::Fifo` | 同上 | surface present |
| 音频 | cpal 回调线程 | 设备采样率（块大小决定延迟） | 已播帧计数 + 起始 QPC | 混音 → 节拍 |
| 行为日志 | 主线程批量灌入 | 60（默认）/120 可选 | 逻辑步 | SoA 环形缓冲 → 结算落库 |

**约束**：逻辑与渲染**读**输入缓冲，绝不在渲染回调里处理输入；音频线程只记账不锁；三套时基（QPC / 帧计数 / 音频帧计数）的对齐由 M9–M10 的拍点偏差验收兜底（见 §4 M10、§7）。

## §3.5 外部方案（ChatGPT 迁移建议）对照

> 来源：2026-12-14 一份外部方案的摘要，未附 commit、声明未运行本仓任何测试。此处只做对照，§2 的版本表、§3 的映射与 §4 的 12 关**均不改**；选型冲突时仍以 [`tech-stack.md`](tech-stack.md)、[`desktop-app.md`](desktop-app.md) 为准。

| 类别 | 外部主张 | 本仓裁决 | 理由 |
|---|---|---|---|
| 采纳 | winit 持有事件循环、egui 描述 UI、wgpu 统一呈现 | 与 §3 分层、§6① 逐帧顺序一致，无改动 | 事件循环的所有权正是 §6② `WM_INPUT` 消息窗能收到消息的前提 |
| 采纳 | 初期训练场用 `egui::Painter`，不写顶点缓冲与管线 | 就是 §4 M5 前半的 egui 后端（`enum FieldMode { Egui, Gpu }`，见 §10 第 1 条） | 金图门禁到 M5 后半才需要 wgpu 后端 |
| 采纳 | 保留 model/app/game/render/ui/audio/store/music/platform 目录与 Clock/Renderer/RenderFrame/SessionController | 即 §3 映射表本身 | 零新增成本 |
| 采纳 | 输入处理不被 UI 刷新频率限制，点名 `DeviceEvent::MouseMotion` | `MouseMotion` 进环形缓冲（就地打 QPC），`ControlFlow::WaitUntil` 只做呈现与消费 | 延迟账见 §7 表 |
| 采纳 | 先验证原始输入再往上盖 | 提前为 **G1 输入门禁**（§4 表前注，0.5 人日） | M3–M5 建在错误输入假设上要返工 |
| 补遗 | 背景图/纹理只在变化时上传 | `Context::load_texture` 吃 RGBA `ColorImage`；`TextureHandle::set` **每次调用全量重传**（`texture_handle.rs:70`），背景图用 `load_texture_cached`，别每帧 `set` | 每帧 `set` 一张 4K RGBA = 33 MB/帧上传，M5 帧预算直接失效 |
| 修正 | "`egui::Painter` 画训练场就够" | 够画背景/圆靶/准星/线段，**但 `Painter` 没有圆弧/扇形**：命中环、扇区须 `Shape::convex_polygon`（`epaint/src/shapes/shape.rs:266`）采样近似；线段默认 feathering 抗锯齿（`tessellator.rs:683,739`） | 这两点正是 M5「双后端金图 ≤2px」要盯的差异 |
| 修正 | 四套频率：鼠标 1000–8000 Hz、逻辑 120、渲染 144–360、日志 60–120 | 120/144/60 与 §7 一致；**1000–8000 Hz 不写进验收**：浏览器路径实测 ~108 Hz（100–115，`tech-stack.md` Spike 1），WM_INPUT 事件率由 G1 实测后再填 | 外部数字是硬件标称，不是本仓实测 |
| 修正 | "路线图已记录 440 个通过的测试" | 440 是 2026-12-13 旧口径（roadmap **§0 快照**曾如此，§6 有历史）；2026-12-14 实测：隔离提交树 **47 文件 504 项**（含 perf），工作区历史口径 **46 文件 509 项**，§0 快照已同步 | 口径以 roadmap §0/§6 为准，不沿用外部数字 |
| 修正 | "现阶段可直接采用 eframe + egui + wgpu，减少底层工作量" | 不作主线；仅允许 **0.5 人日 M0 热身**（`run_native` 出个空窗口，验工具链与 GPU），已并入 §4 前注 M0 并计入合计 | 核实见下：`App` 拿不到 `DeviceEvent`，`MouseMotion` 在到达业务代码前被 egui 消费；留下来的结局仍是改回 winit |
| 修正 | 对比表给 GPUI "需验证或扩展"、winit 系 "优秀" | GPUI 已在 desktop-app.md §5.2 判为不作基础（无 raw input/`ClipCursor`、无纹理直传） | "需验证"比已有结论更弱，不据此重开评估 |
| 驳回 | rodio 作音频层 | 维持 cpal + symphonia + rubato（desktop-app.md §5.4） | ① rodio 0.23.0（2026-10-11，MIT OR Apache-2.0）虽已把 `OutputStream`→`MixerDeviceSink`、`Sink`→`Player`，但仍**不提供输出流时间戳**，只有 `Player::get_pos() -> Duration`（`player.rs:340`），而我们要用音频时钟对齐帧时钟（§7）；② 自带解码与 symphonia/rubato 重复；③ rodio 仍以 cpal 为后端，等于多一层。只想先出声可作 0.5 日热身，不进主线 |
| 不采纳 | 以"未来 3D 扩展"作加分项 | 2D 训练场，3D 不是本项目目标 | 不据此选型 |

**eframe / egui-winit 0.38.0 核实**（`emilk/egui` tag `0.38.0`，与本地 `egui-winit-0.38.0` 发布源码逐行对照）：

| 文件:行 | 事实 | 结论 |
|---|---|---|
| `crates/eframe/src/epi.rs:294` | `fn raw_input_hook(&mut self, &egui::Context, &mut egui::RawInput)` | 有注入口，但只在 **egui 事件层**，不是 winit `DeviceEvent` |
| `crates/eframe/src/native/run.rs:338-349` | `ApplicationHandler::device_event` 转发给内部 `WinitApp::device_event`（`native/winit_integration.rs:134-140`） | `DeviceEvent` 落在 crate 内部 trait 上，`App` 没有对应方法 |
| `crates/eframe/src/native/wgpu_integration.rs:506-536`（glow 同构 `glow_integration.rs:567`） | 匹配 `DeviceEvent::MouseMotion { delta }` → `viewport.on_mouse_motion(delta)` → `egui_winit.on_mouse_motion` | 原始增量被 eframe **消费**，不回传用户代码 |
| `egui-winit-0.38.0/src/lib.rs:354` | 只实现 `State::on_window_event(WindowEvent)`；`DeviceEvent` 仅出现在日志描述函数（`:2649`） | egui-winit **自己不转发** `DeviceEvent`，注册设备事件是调用方的事 |
| `egui-winit-0.38.0/src/lib.rs:843-861` | 公开 helper `State::on_mouse_motion(delta: (f64, f64)) -> bool`（`:850`）推 `egui::Event::MouseMoved(Vec2 { f32 })`；指针不在窗内且无按键时返回 `false` 丢弃（`:864-870`） | 方法存在，但**由调用方主动调用**：eframe 后端集成或你自己的 winit 循环 |

**更正与结论**：上一版写"egui-winit 0.38 确实转发 `MouseMotion`"**不准确**——egui-winit 只处理 `WindowEvent`，`DeviceEvent` 不进它的入参；原始 delta 通过公开 helper `on_mouse_motion` 由**调用方**喂进去（eframe 的后端集成 `wgpu_integration.rs:506-536` 就是这样一个调用方）。由此对主线反而有利：选 winit + egui-winit 时，我们可以在**自己的** `device_event` 里同时拿到 `MouseMotion` 原始 counts、就地打 QPC，再顺手调 `on_mouse_motion` 喂 egui 做 UI 悬停——这恰是 eframe 做不到的（它的 `ApplicationHandler::device_event` 在 crate 内部，`App` 无对应钩子）。驳回 eframe 的结论不变，理由：转发终点只有 egui 输入流，counts 与时间戳到不了业务代码，`raw_input_hook` 只能回灌 egui 事件。另一处让步：`EframeWinitApplication`（`native/run.rs:618`，`lib.rs:203` 导出）可用 `pump_eframe_app`（`run.rs:688`）自持 `EventLoop`，故"失去所有权"不是绝对——真正代价是还要在 eframe 私有集成之外另挂 §6② 的 `WM_INPUT` 消息窗，等于提前写 winit 版再改回来。

**外部方案漏掉的硬骨头**（本文档已有小节，不展开）：三套时基对齐（QPC / 音频采样计数 / DXGI frame-latency waitable，§7）；拍谱缓存版本 `stft-2` 与重采样一致性（§4 M10 + roadmap）；DPI/resize 的 surface 重配（§4 M1/M5 坑列）；中文 IME 与 `ImmSetCompositionWindow` 光标矩形（desktop-app.md §5.4）；schemaVersion 迁移夹具（§4 M8）；打包/签名/更新与崩溃恢复（§4 M11–M12）。

## §4 12 关里程碑

**M0 工具链体检（0.5 人日；非关卡，不进 12 关编号，计入合计）**：`cargo run` 起一个 `eframe::run_native` 空窗口，并打印 `wgpu` adapter 名称与后端。验收 = 窗口出现、GPU 名称与后端正确（本机应见 Vulkan 与 DX12 两个 DiscreteGpu，见 §8）、退出码 0。**之后不再用 eframe**：原始增量在 `DeviceEvent` 层被 eframe 消费（核实表见 §3.5），自 M1 起就是 winit 手写循环。

**G1 输入门禁（0.5 人日；是门禁不是第 13 关，不改下表编号，不进 12 关合计）**：位置在 M2 之后、M3 之前。`--input-probe` 打印 `(QPC, dx, dy)` 序列；验收 = 系统指针加速开/关两种设置下 `sum|dx|` 差 ≤1%，且事件率与设备回报率同量级（实测值回填 §3.5 与 tech-stack）。不通过则先解决再进 M3。M6 仍是完整版（锁定确认、失焦解除、并入会话），`--input-probe` 与 `input/raw.rs` 直接复用。

| # | 目标 | 交付物 | 验收（可自动化优先） | 人日 | 坑 |
|---|---|---|---|---|---|
| M1 | 窗口 + 清屏 + 帧统计 | `main.rs`、`gfx/mod.rs`、`--frames` | p50/p99 帧间隔；300 次 resize 不 panic | 2 | `Surface<'static>` 需 `Arc<Window>` 持有 |
| M2 | 时基与固定步长 | `time/mod.rs` | 移植 timing 9 用例；60s 7200±1 步 | 2 | 毫秒整数截断 → 60s 漂 100ms+ |
| M3 | 纯模型层 | `model/*.rs` | `cargo test model` 用例数一致 | 3 | `Math.round(-0.5)` 与 `f64::round` 不同 → 左半屏偏 1px |
| M4 | egui 8 屏 | `ui/mod.rs`、`ui/screens/*` | 路由往返 8×2；中文无 tofu | 3 | `FontDefinitions::default()` 不含 CJK |
| M5 | wgpu 自绘训练场（双后端） | `gfx/field.rs`、`gfx/backend.rs` | 同一 `RenderFrame` 两后端金图 ≤2px | 4 | format 与 surface 不一致 → 只在 resize 后炸；`egui::Painter` 无圆弧/扇形，命中环与扇区须 `Shape::convex_polygon`（`epaint/src/shapes/shape.rs:266`）采样近似，且线段默认 feathering 抗锯齿（`tessellator.rs:683,739`）——「金图 ≤2px」的主要差异源；背景图别每帧 `TextureHandle::set`（全量重传，4K RGBA ≈33 MB/帧），走 `Context::load_texture_cached` 或只在变化时上传（见 §3.5） |
| M6 | 原始输入（counts） | `input/raw.rs`、`--input-probe` | 系统加速开/关 `sum|dx|` 差 ≤1%；失焦解除 | 3 | 同时收 `CursorMoved` + `WM_INPUT` = 双倍位移 |
| M7 | 会话状态机 | `game/session.rs`、`app/round*.rs` | 32 用例 + 黄金序列 ≤1e-9 | 3 | `&mut self` 里同时喂 UI 借用不过；帧末产出 owned `RenderFrame` |
| M8 | SQLite + 配置迁移 | `store/{db,migrations}.rs` | 200 局 <50ms；校验失败不落库 | 3 | `transaction()` 默认 DEFERRED，迁移中途失败必须整体回滚；`migrations.ts`(418 行) 必须机械移植、每个 schemaVersion 留夹具 |
| M9 | 音频输出与命中音 | `audio/{engine,hit,clock}.rs` | 8 声部峰值 ≤1.0；回调零分配 | 3 | 回调里 `println!`/`Mutex` → 随机咔声 |
| M10 | 解码/重采样/拍谱 | `audio/decode.rs`、`dsp/*` | 120 BPM，拍点 p99 <6.94ms | 4 | mp3 编码器补白 → 与 wav 首拍差几十 ms |
| M11 | 曲库进程内化 + 打包更新 | `library/mod.rs`、`update.rs` | 导入→列表→删；崩溃恢复 | 3 | 播放占用时删除失败（先 drop 解码器） |
| M12 | 性能与打磨（可砍） | `gfx/batch.rs`、`gfx/profile.rs` | 200 靶 144Hz，draw call 2，每帧 0 分配 | 3 | 图集 fallback 静默掩盖超界 |
| 合计 | — | — | **36 + 0.5(M0) + 0.5(G1) = 37 人日**；含学习/试错系数 **×1.4–1.6** → 约 52–60 人日，按业余节奏摊成 12 周 | 37 | — |

## §5 12 周计划

单人、每周 3 天有效投入（或业余 12–15 h），Rust 新手但有 TS 经验。支 A = 渲染/UI（M1,M2,M4–M7,M12）；支 B = 音频/分析（M9,M10）；M3/M8/M11 作"共用/支 C"填在 A 的空档。单人时"并行"= 交替块；两人时 B 可真正并行（B 全程 headless 可验）。合计 37 人日 > 12 周 × 3 天 = 36 格，差 1 日由可砍的 M12 吸收（整关砍即回 34）。

| 周 | 主线 | 并行支 | 周末产出 |
|---|---|---|---|
| W1 | M0（0.5d）+ M1 | — | M0 空窗口 + GPU 名称/后端正确；`cargo run` 出窗口，`--frames 600` 有 p50/p99 |
| W2 | M2 + G1（0.5d） | B 预研：cpal 打印设备列表（0.5d） | timing 9 用例全绿；G1 加速开/关一致 |
| W3 | M3 | C 预研：`rusqlite` 插 200 行（0.5d） | `cargo test model` 绿，`--print-round` 出 JSON |
| W4 | M4 | — | 8 屏可点、中文正常 |
| W5 | M5 前半（背景/靶/准星） | — | 训练场可见（无动效） |
| W6 | M5 后半（动效/轨迹/金图） | B：离线混音单测（不需设备） | `--field=wgpu` 与 egui 金图过 |
| W7 | M6 | — | `--input-probe` CSV；两种系统设置一致 |
| W8 | M7 | B：M9 起步（设备 + 混音器） | 完整一局可玩 |
| W9 | M8 | B：M9 收尾（8 声部） | 重启后历史在；导入 config.json |
| W10 | M9 接入会话 | C：`library` 文件协议（纯 fs 测） | 命中即响，retrigger 不爆音 |
| W11 | M10 | C：M11 收尾（安装器） | 导入曲子，拍点 <1 帧并驱动出靶 |
| W12 | M11 + M12 + 全量回归 | — | 可运行的 exe |

**超载预警**：W5–W6 与 W11–W12 最紧。裁剪顺序：① M12 整关砍；② M11 的 `self_update` 砍（留手动更新）；③ M4 的 `egui_plot` 换 `Painter` 手绘。

## §6 三个关键骨架

① winit → wgpu surface + egui 每帧顺序（24 行，签名均已核实）：

```rust
let instance = wgpu::Instance::new(InstanceDescriptor::new_without_display_handle()); // 无 Default
let surface: Surface<'static> = instance.create_surface(window.clone()).unwrap();
let adapter = pollster::block_on(instance.request_adapter(&RequestAdapterOptions {
    power_preference: PowerPreference::HighPerformance,
    compatible_surface: Some(&surface), force_fallback_adapter: false })).unwrap();
let (device, queue) = pollster::block_on(adapter.request_device(&DeviceDescriptor::default())).unwrap();
let caps = surface.get_capabilities(&adapter); // formats / alpha_modes 从这里取
let config = SurfaceConfiguration { usage: TextureUsages::RENDER_ATTACHMENT,
    format: caps.formats[0], color_space: SurfaceColorSpace::Auto,        // 非 Option，默认 Auto→Srgb
    width: w.max(1), height: h.max(1), present_mode: PresentMode::Fifo,
    desired_maximum_frame_latency: 1, alpha_mode: caps.alpha_modes[0], view_formats: vec![] };
surface.configure(&device, &config); // —— 以下每帧，顺序固定 ——
let out = ctx.run_pass(state.take_egui_input(&window), |c| { /* 8 屏 */ }); // 无 Context::run
state.handle_platform_output(&window, out.platform_output);
let prims = ctx.tessellate(out.shapes, out.pixels_per_point);
for (id, d) in &out.textures_delta.set { renderer.update_texture(&device, &queue, *id, d); }
let frame = match surface.get_current_texture() {                           // 枚举，非 Result
    CurrentSurfaceTexture::Success(t) | CurrentSurfaceTexture::Suboptimal(t) => t,
    CurrentSurfaceTexture::Outdated => { surface.configure(&device, &config); return; }
    _ => return };
let mut enc = device.create_command_encoder(&Default::default());
let cb = renderer.update_buffers(&device, &queue, &mut enc, &prims, &screen); // 必须早于 render
{ let mut rp = enc.begin_render_pass(&desc).forget_lifetime();
  renderer.render(&mut rp, &prims, &screen); }                              // 要 RenderPass<'static>
queue.submit(cb.into_iter().chain([enc.finish()])); queue.present(frame);    // present 在 Queue
```

② Raw Input 两趟 `GetRawInputData` + message-only 窗（`RIDEV_INPUTSINK` 跨焦点）：

```rust
static TARGET: OnceLock<HWND> = OnceLock::new();            // 别用 static mut
unsafe extern "system" fn wndproc(h: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if msg == WM_INPUT {
        let mut size = 0u32;
        let _ = GetRawInputData(HRAWINPUT(l.0 as _), RID_INPUT, None, &mut size,
                                size_of::<RAWINPUT>() as u32);          // 第一趟：只问大小
        if size > 0 {
            let mut buf = vec![0u8; size as usize];
            let n = GetRawInputData(HRAWINPUT(l.0 as _), RID_INPUT,
                Some(buf.as_mut_ptr().cast()), &mut size, size_of::<RAWINPUT>() as u32); // 第二趟
            if n == size {
                let mu = (*(buf.as_ptr() as *const RAWINPUT)).data.mouse;
                let _ = (mu.lLastX, mu.lLastY);                     // counts，就地打 QPC
            }
        }
    }
    DefWindowProcW(h, msg, w, l)
}
// 必须建在 winit 循环所在线程：winit 的 GetMessage/DispatchMessage 会替我们泵这个窗的消息，
// 不需要第二个 GetMessage 循环；建在别的线程 = 永远收不到 WM_INPUT。
let hwnd = CreateWindowExW(WINDOW_EX_STYLE(0), w!("aim_raw"), PCWSTR::null(), Default::default(),
    0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None)?;            // HWND_MESSAGE = message-only
let dev = RAWINPUTDEVICE { usUsagePage: 0x01, usUsage: 0x02,       // Generic Desktop / Mouse
    dwFlags: RAWINPUTDEVICE_FLAGS(RIDEV_INPUTSINK.0), hwndTarget: hwnd };
RegisterRawInputDevices(&[dev], size_of::<RAWINPUTDEVICE>() as u32)?;
```

③ cpal 回调零分配 + 音频时钟外推（`triple_buffer` 思路）：

```rust
struct Clock { frames: AtomicU64, rate: u32, qpc_at_start: i64 }
// 回调内只做两件事：填预分配缓冲、记账已播帧数。不分配、不加锁、不 println。
let stream = device.build_output_stream::<f32, _, _>(
    cfg, move |out: &mut [f32], _info| {
        mixer.fill(out);                                     // 预先分配的混音缓冲
        frames.fetch_add((out.len() / ch) as u64, Ordering::Relaxed);
    }, move |e| eprintln!("audio: {e}"),
    Some(Duration::from_millis(50)),                         // 第 5 参 timeout（0.18 新增）
)?;
stream.play()?;
// 发布 (已播到哪个曲目位置, 该位置将在何时被听到)，UI 每帧外推；勿用渲染帧时间当初钟
fn track_pos(now: Instant, published: (Duration, Instant)) -> f64 {
    let (pos, will_play_at) = published;
    (pos.as_secs_f64() + now.saturating_duration_since(will_play_at).as_secs_f64()).max(0.0)
}
// 常驻持有 stream（drop 即停），设备切换时重建并重新对齐 qpc_at_start。
```

## §7 时基与延迟预算

- **逻辑时基**：`Instant`（Windows 底层即 QPC）驱动固定步长 `STEP = 1000/120 ms`、`MAX_CATCH_UP = 250 ms`，与 `src/game/loop.ts` 逐行对齐：暂停时清累加器、置空 last、仍出帧（`on_render(0)`）；插值因子取 `acc/STEP` 而非 `dt/STEP`；`acc` 先 clamp 再入累加，防卡顿后连跑数百步。
- **呈现时基**：`Fifo` + `desired_maximum_frame_latency = 1`，`get_current_texture()` 在 acquire 等 vblank，期间主线程不派发 `WM_INPUT`，所以输入时间戳最多迟一个刷新周期：

| 刷新率 | 一帧 | 输入时间戳最坏延迟 | 占 80 ms 合拍容差 |
|---|---|---|---|
| 60 Hz | 16.7 ms | ≤ 16.7 ms | 20.9 % |
| 144 Hz | 6.94 ms | ≤ 6.94 ms | 8.7 % |
| 240 Hz | 4.17 ms | ≤ 4.17 ms | 5.2 % |

- **音频时基**：已播帧计数 / 采样率，是唯一知道"此刻真正在响第几帧"的时钟；与 QPC 在流启动时对齐一次，之后用帧差推，避免 `Duration` 累积漂移。
- **必须并入设备校正**：输入队列 ≤1 帧的延迟与 `OutputCallbackInfo` 的播放偏移，一律算进 `runtime-model.md` 的 `T = B + C` 校正项 `C`，不要一边补偿一边按原容差判定。
- **验收**：合成 120 BPM 鼓点轨（60 s），拍点偏差 **p99 < 1 帧（6.94 ms @144 Hz）**、BPM ∈ [118,122]、拍点 120±1；同 PCM 的 wav/mp3/ogg 首拍差 < 1 帧。

## §8 本机环境（实测）

| 项 | 事实 |
|---|---|
| 工具链 | 默认即 `stable-x86_64-pc-windows-msvc`，**无需 `rustup default` 切换**；`-gnu` 目标也在但不要用（WGUI 需 MSVC ABI） |
| MSVC | portable：`%USERPROFILE%\Applications\msvc-portable\`，VCTools 14.51.36231，WinSDK 10.0.28000.0 |
| 构建前置 | **每个新终端先** `call %USERPROFILE%\Applications\msvc-portable\setup_x64.bat`：它把 MSVC `bin\Hostx64\x64` prepend 到 PATH，否则 Git for Windows 的 GNU `link.exe` 抢占，报 `link: extra operand` |
| rusqlite `bundled` | 本机 setup 之后直接编译通过（`cc` 经 PATH 找到 `cl.exe`），**不需要**手动设 `VCINSTALLDIR`/`INCLUDE`/`LIB` |
| 冷编译 | 全量依赖（winit/wgpu/egui 三件/cpal/symphonia/rubato/rusqlite bundled/windows/self_update/serde/anyhow/tracing）**1 分 56 秒**成功，无版本冲突 |
| GPU | RTX 3080 Laptop；wgpu 可枚举 **Vulkan 与 DX12** 两个 DiscreteGpu 后端，创建 adapter 正常，**无需安装 D3D12/Vulkan SDK** |
| `dxc.exe` | 已有（`Windows Kits\10\bin\10.0.28000.0\x64\`）；RenderDoc、PIX、VS 调试器**未装**，GPU 帧抓取/断点调试需自装 |
| `.cargo/config.toml` | **不需要**：默认 host 已是 msvc |
| 镜像 | crates 源为 `rsproxy-sparse`，`cargo search` 被禁用（不影响 build/fetch） |

## §9 参考实现

| 项目 / 位置 | 读哪几个文件 | 能学什么 | 许可 |
|---|---|---|---|
| winit `v0.30.13` tag | `examples/window.rs`、`control_flow.rs`、`pump_events.rs` | `ApplicationHandler`、`Poll` vs `Wait`、把 winit 塞进自己的循环 | Apache-2.0 |
| wgpu `wgpu-v30.0.2` tag | `examples/standalone/02_hello_window/src/main.rs` | 不带示例框架的 winit+wgpu 最小骨架 | Apache-2.0 |
| Learn wgpu `sotrh/learn-wgpu` | `code/beginner/tutorial1-window` … `tutorial8-depth` | 管线/buffer/实例化一条龙；**须 `git checkout b30de9f0`** 才对齐 wgpu 30 | MIT |
| egui `0.38.0` tag | `crates/egui_demo_app/src/apps/custom3d_wgpu.rs`（+`egui-wgpu/src/renderer.rs`、`egui-winit/src/lib.rs`） | 官方唯一"egui + 自定义 wgpu pass 共存"例子（走 eframe，需自行换 egui-winit） | Apache-2.0/MIT |
| `Foxicution/wgpu-template` | `src/{main,app,graphics}.rs`、`Cargo.toml` | 版本恰为 wgpu 30 + winit 0.30.13 的最小骨架 | MIT |
| `matthewjberger/wgpu-example` | `src/{lib,main,raytracing}.rs` | 不用 eframe 的 egui 0.38 + 多 pass 集成，正是官方缺的例子 | **无 LICENSE：只读不抄** |
| `YaLTeR/plitki` | `plitki-audio/src/lib.rs`（`track_time()` ~116-143、`AudioTimestamp` ~71） | 音频线程发布 `(曲目位置, 将被听到时刻)` + UI 外推、`triple_buffer` 无锁传时间戳 | GPL-3.0 |
| `pdeljanov/Symphonia` | `symphonia/examples/getting-started.rs`（104 行） | 0.6 API 的探测→取轨→解码最小流程 | MPL-2.0 |
| `rusqlite/rusqlite` | `examples/persons/main.rs`（57 行） | 建表→批量插入→`query_map` 映射 struct；够用，不要 r2d2 | MIT |
| `google/walt` + `GameTechDev/PresentMon` | `walt/docs`、PresentMon `README.md` 指标表 | 端到端延迟测量方法论与软件分项指标 | Apache-2.0 / MIT |

## §10 学习取舍与陷阱

现在就定的取舍（不是懒，是学习项目的最优解）：

| 决定 | 理由 | 何时再看 |
|---|---|---|
| 单线程 UI（音频回调是唯一例外） | 无 async runtime，状态机单线程最好推理 | 永不 |
| `ControlFlow::WaitUntil` 轮询，不做平台 vblank 回调 | 足够稳；DXGI waitable 是生产优化 | 输入迟一帧开始影响成绩时 |
| SQLite 单表 + JSON blob，不拆列 | 迁移与回滚是学习项目最想要的性质 | 需要按字段聚合时（本项目不需要） |
| `RenderFrame` 每帧 owned 值 | 绕开 Rust 借用冲突；clone <1µs | M12 若 profile 证明是热点 |
| 零分配/纹理图集/批量 draw | M5 先用 5 条管线跑通再谈优化 | M12 |

**"不要过早抽象"的三个具体例子**：

1. 不要一开始就写 `trait Renderer { fn render(&mut self, frame: &RenderFrame) }` 加泛型后端——M5 只需要 `enum FieldMode { Egui, Gpu }` + 两个具体实现函数，第三个后端出现时再抽 trait。
2. 不要为 8 个屏幕造"路由框架"（注册表、守卫、生命周期 hook）——`enum Screen` + `match` 就是全部，浏览器版 `router.ts` 只有 89 行。
3. 不要把音频做成"引擎 + 插件 + 图"——M9 只需要一个预分配混音器 + `Arc<Clock>`；插件化要等到有第三方音源需求，而那不在路线里。

其他陷阱：`RenderPassColorAttachment` 字段名随版本变（wgpu 24+ 已改，以 30.0.2 为准）；`egui` 的 `pixels_per_point` 与 winit `scale_factor` 必须同源，DPI 只改一处 = 鼠标整体偏移；`ClipCursor` 失焦不自动解除，必须在 `Focused(false)` 与退出 guard 里清；`&hits[len-8..]` 在不足 8 个时 panic，用 `saturating_sub`。

## §11 未验证项

1. `[未验证]` `DeviceEvents` 的 `Default` 具体取值（docs 只写 `impl Default`）——一律显式 `Always`。
2. `[未验证]` `MediaSourceStream::new` 第二参数（`MediaSourceStreamOptions`）类型名与默认值——代码里用 `Default::default()` 占位。
3. `[未验证]` cpal `OutputCallbackInfo::timestamp()` / `StreamInstant` 的字段与方法，以及 shared 模式真实输出延迟——先用帧计数，再用 `--audio-probe` 实测补齐。
4. `[未验证]` `QueryPerformanceFrequency` 签名（按与 `QueryPerformanceCounter(*mut i64)` 同形推断）。
5. `[未验证]` `RenderPassDescriptor` 具体字段与 `begin_render_pass(..).forget_lifetime()` 的链式可用性——`render` 要求 `RenderPass<'static>` 已由文档确认，其余字段以实际 rustdoc 为准。
6. `[未验证]` `egui_plot 0.39` 全部签名——统计折线先用 `Painter` 手绘。
7. `[未验证]` windows-docs-rs 页面标注 0.62.2 而锁定 0.101：Win32 函数为机械生成、签名应未变，但若 0.101 改了 `Result` 包装策略须以实际 crate 为准。
8. `[INFERENCE]` DX12 timestamp query 在目标 GPU/驱动上的可用性——不可用时 M5 的 GPU 时间门禁退化为 CPU present 间隔并标注。
9. `[未验证]` `DeviceDescriptor::default()` 是否实现 `Default` 未逐页确认（wgpu 30 的 `DeviceDescriptor` 是带字段的 type alias，§6 骨架依赖它）；若编译报错改为显式构造，或先用 `Surface::get_default_config`。这是 §6 骨架里唯一的此类风险点。
