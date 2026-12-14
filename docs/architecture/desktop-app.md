# 桌面独立 app 外壳选型（调研决策）

调研日期：**2026-12-14**。本文汇总四份只读调研（外壳对比、原生重写评估、现有依赖审计、事实核验），给出桌面外壳的选型结论。**不改动 [`tech-stack.md`](tech-stack.md) 已锁定的浏览器技术决策**——Vite/TS、Canvas 2D、原生 DOM、Web Audio、IndexedDB/localStorage、Worker 全部沿用；桌面外壳本身仍是待决项。未改代码、未装依赖、未提交。

## 1. 结论

| 层级 | 方案 | 成本 | 触发条件 |
|---|---|---|---|
| **A 首选** | **Electron 45.x**（Chromium 156 / Node 24.23），主进程直接跑现有 `server/launch.ts`，窗口 `loadURL` 固定回环端口 | 代码迁移很小；整壳估算 2–4 人周 `[INFERENCE]`（含打包、签名、更新、数据迁移与门禁）；曲库零迁移 | 无体积硬约束时的默认 |
| **B 备选** | **Tauri v2**（WebView2） | 需改 3 处，并承担 #4084 风险 | 仅当安装包体积是**硬约束** |
| **C 原生组合**（不走 WebView） | C# Avalonia 9–13 人周；Rust 组合 10–15；MyGo 有条件可用（先 spike）；GPUI 不作基础 | 9–15 人周 `[INFERENCE]` | 仅当要竞技级输入/音频；拆法与证据见 §5 |

**B 必须改的 3 处**：① sidecar 握手由 Node IPC 改为 stdio 单行 JSON + 令牌；② `/api/music` 改绝对 `http://127.0.0.1:<port>` 并放开 `Origin` 校验（或整体改进程内调用），需重跑安全评审；③ ffmpeg/ffprobe 走 `externalBin`，`server/media.ts` 的 `basename === "ffmpeg.exe"` 与单硬链接/realpath 检查要改。

**决策顺序**：先跑 §6 的 P0 指针一致性门禁，再决定是否走 C。门禁不过不是「再调调」，而是换层级。

| 不可接受项 | 原因 |
|---|---|
| WinUI3 XAML `WebView2` 控件 | 合成托管路径；#4968 下 pointer lock 与 gamepad 完全不可用 |
| 任何合成托管 / 透明 / 自绘标题栏走合成的 Wails/Tauri 配置 | 同 #4968 |
| `file://` 加载 Vite 产物 | ESM 脚本被 CORS 拒绝、Worker 禁止、IndexedDB origin 为 opaque，应用根本起不来 |
| Neutralinojs 作为首发 | 同一 WebView2 增量缺陷 + 无 Node（曲库要重写且无进程树管理）+ 端口 origin 不稳定、无内置更新 |
| 把 WebView2 Fixed Version 当「修复」 | 锁得住版本锁不住 #4084（118→158 一直在），反背上体积与安全更新责任 |

## 2. 决策关键事实

| 项 | 值 | 证据 |
|---|---|---|
| Electron 稳定版 | **45.7.0**（2026-12-09）· Chromium **156.0.8078.129** · Node **24.23.0** | `releases.electronjs.org` |
| Tauri | Tauri 主线 2.x | crates.io |
| Wails | Wails v3 已稳定 | wails.io / GitHub tags |
| WebView2 Runtime（Evergreen） | **158.0.4370.33**（2026-11-21），系统组件、用户机可能 154–159 任意一版 | learn.microsoft.com |
| Pointer Lock 规范 | Pointer Lock 2.0 WD（2026-02-25），`unadjustedMovement` 属该规范 | w3.org |
| 本项目实测基线 | Chromium **158**、`unadjustedMovement` **granted**、事件率 **~108 Hz**（100–115）、`baseLatency` **10 ms** / `outputLatency` **32–40 ms** | `tech-stack.md §6.1` |

两条 WebView2 缺陷（决定 B/C 的上限）：

| 缺陷 | 状态 | 对本项目的含义 |
|---|---|---|
| [#4084](https://github.com/MicrosoftEdge/WebView2Feedback/issues/4084) 锁定后 `movementX/Y` 大幅跳变 | **open / tracked**，最后回复 2024-03；同版本 Edge 不复现 → 问题在 WebView2 的输入转发 | 受影响机器准星瞬移、`pxPer360` 校准失效、成绩不可比；**按机器分布**，单机通过不能证明安全 |
| [#4968](https://github.com/MicrosoftEdge/WebView2Feedback/issues/4968) 视觉托管下 pointer lock 与 gamepad 不可用 | **open**，2026-10 仍未修 | 直接排除 WinUI3 XAML 控件与任何合成托管配置 |

`[INFERENCE]`：Electron 下 `unadjustedMovement` 必然获批——只在 Chromium 158 浏览器验过，Electron 156 未实测（§7）。

## 3. 方案对比（8 个决策维度）

| 维度 | Electron 45 | Tauri v2 | Wails v3 | C#(WPF+WebView2) | 原生 |
|---|---|---|---|---|---|
| 指针原料 | Chromium 窗口化 HWND，无 Windows 指针锁未决缺陷 | WebView2 窗口化可用 | 同左（默认 HWND 托管） | WPF 窗口化可用；WinUI3 合成路径不可用 | WM_INPUT / winit `PointerMotion` 真 counts |
| `unadjustedMovement` | 有（Chromium 实现，待实测） | 无官方支持表述，须实机验证 Promise | 同左 | 同左 | 不需要（直接 raw） |
| 增量正确性 | 无已知 Windows 缺陷 | **#4084 暴露面无法规避** | 同左 | 同左 | 正确（前提补丁成功） |
| Node 曲库带走 | **零改动**（主进程即 Node 24.23） | 要改握手或重写服务 | 用 Go 重写 | 用 C# 重写 | 进程内重写 |
| origin / 存储稳定 | 固定回环端口或 `protocol.handle` 二选一 | `tauri.localhost` 稳定，但与现有 HTTP 校验冲突 | `wails.localhost` 稳定 | 虚拟主机映射可稳定 | 无 origin 概念，需迁移脚本 |
| 包体 | ≈90–120 MB `[INFERENCE]` | ≈5–12 MB（不含 Node） | ≈15–30 MB | ≈2–5 MB（依赖系统 WebView2） | ≈15–150 MB |
| 自动更新 | `electron-updater`（成熟） | `tauri-plugin-updater`（强制签名） | 内置 `app.Updater` | MSIX / Squirrel | 自建 |
| 调试 / E2E | F12 + `--remote-debugging-port`（Playwright/CDP 可用） | 仅 debug 构建 | dev 模式 | `OpenDevToolsWindow()` | 无统一方案 |

## 4. 技术栈清单

### 4.1 沿用（不改）

Vite + TS(strict)、Canvas 2D、原生 DOM + 小模板函数、Web Audio、localStorage + IndexedDB、Dedicated Worker、Node ≥22.18 启动器与 `server/*.ts`（类型剥离直接跑 `.ts`）、vitest、ego-browser E2E、`scripts/check-boundaries.mjs` 分层门禁。

### 4.2 新增

| 项 | 用途 | 备注 |
|---|---|---|
| Electron 45 | 外壳 | 主进程 Node 24.23，`fork`/IPC 原样可用 |
| electron-builder（NSIS） | 打包 per-user 安装器 | `asarUnpack` 放 ffmpeg/ffprobe 与 `server/media/tools.json` |
| electron-updater | 更新 | 静态 feed；版本号与 `config schemaVersion` 解耦 |
| Authenticode / Azure Trusted Signing | 代码签名 | 云签名月费 `[INFERENCE]` 约 $10/月 |
| 指针一致性门禁 | 选型 + 回归 | 改造 `spikes/harness.html`：增量直方图 + CSV 导出 |

### 4.3 应删 / 应改

| 项 | 改法 |
|---|---|
| origin 不固定 | **二选一**：`loadURL('http://127.0.0.1:<固定端口>')`（改动最小，沿用现有 Host/Origin/令牌校验）或 `protocol.handle('app', …)`（无端口，需 MIME 映射并把 `/api/music` 转发进协议处理器） |
| rAF 遮挡暂停 | `backgroundThrottling:false`；Windows occlusion 另需 `--disable-features=CalculateNativeWinOcclusion`（未在本仓验证） |
| 曲库子进程生命周期 | 主进程 `fork`，`before-quit` → `library.close()` → `clean()`；关窗查 `node.exe` 残留 |
| 无窗口 resize / DPR 监听 | 目前只在挂载时算一次画布尺寸；补 `window.resize` 与显示器 DPR 变化监听（迁移必补缺口，非外壳能力） |
| 数据迁移 | 桌面 origin ≠ 浏览器 origin，localStorage/IDB 不会跟着走；用现有 `config-file.ts` 导出导入 + 素材重导，不做隐式拷贝 |
| `Menu` 快捷键 | `Menu.setApplicationMenu(null)`，否则默认菜单抢 `Escape`/`F11` |

## 5. 非 WebView 路线：按子系统组合

### 5.1 共同事实：先定死输入，再选框架

Windows **没有真正的 pointer lock**。任何 UI 框架的指针事件都只是窗口内绝对坐标（`WM_MOUSEMOVE` 的 lParam），raw 增量只能来自 Raw Input。

| 证据 | 位置 | 事实 |
|---|---|---|
| winit 0.30.13 | `src/platform_impl/windows/event_loop.rs` | `WM_INPUT` → 判定 `MOUSE_MOVE_RELATIVE` → `DeviceEvent::MouseMotion { delta: (lLastX, lLastY) }`，counts 不经系统加速 |
| `ClipCursor` / `CursorGrabMode::Locked` / `CursorGrab::Locked` | winit / egui / gpui 的「锁定」实现 | 只能藏光标 + 限制位置，位移仍走 `WM_MOUSEMOVE`，受「提高指针精确度」影响 |

结论一句话：**输入模块（约 150–300 行）与 UI 框架无关；选框架只看控件/文本/CJK/打包。**

**控件面审计**：本项目实际 8 个屏幕（home / setup / playing / paused / result / stats / settings / calibration），控件只有 **4 个 `range` + 18 个 `button` + 1 张 `table` + 1 个内联 SVG 折线图**，当前**没有文本框**。由此三条：

1. **IME 不是本项目的阻塞项**——没有文本输入，中文只需字体回退；
2. MyGo 完整的 imm32 优势**不构成决定性理由**；
3. 「自绘 widget」是可行选项；真正的成本在业务移植与交互回归，不在控件库。

### 5.2 GPUI：不作基础

| 理由 | 证据 |
|---|---|
| 指针事件只有绝对坐标 | `MouseMoveEvent` 只有 `position`（`crates/gpui/src/interactive.rs:510`）；Windows 侧由 `WM_MOUSEMOVE` 产生（`gpui_platform_windows/src/events.rs`） |
| 无 raw input、无光标锁定 | 全仓 `ClipCursor` / `RegisterRawInputDevices` / `WM_INPUT` **0 处** |
| 无纹理直传 | `RenderImage` 只收 CPU BGRA，逐帧上传图集 |
| 无 additive 混合 | 无 `BlendMode`；轨迹 `lighter` 叠加要自己写管线 |
| 帧节拍与呈现不可控 | `DwmFlush` 驱动节拍、D3D11 固定、`Present(0)`；无 present mode / 独占全屏 |
| 无工程化配套 | 无打包、无更新、无崩溃上报 |
| 发布形态不可依赖 | crates.io 0.3.0 只有 `TestPlatform`（无真实平台后端），HEAD `publish = false`，只能按 git rev 锁 |
| 独占事件循环 | 平台层自持消息循环；外挂 raw input 窗口无法与之组合，只能另开线程再转交 |

### 5.3 MyGo：有条件可用

| 项 | 内容 |
|---|---|
| 身份 | `egoist/mygo`，MIT，**8364★**，创建 2026-09-26，最新 **v1.0.0-beta.13**（2026-12-13） |
| 现成能力 | D3D11 flip + `SetMaximumFrameLatency` + 帧延迟 waitable、按刷新率 paced、`MYGO_UNCAPPED`（仅启动前 env 生效）、`ui.Painter` 原语、DirectWrite + 中文 fallback、imm32 IME、Table/Chart/Toast/Form、WASAPI 共享约 40 ms、`plugins/sqlite`、`mygo build` → exe + NSIS |
| 唯一硬缺口 | 无 Raw Input / `ClipCursor`。补法：`Window.NativeHandle()` 取 HWND，另建 message-only 窗口 `RegisterRawInputDevices(RIDEV_INPUTSINK)` 收 counts，约 **150–250 行**纯 Go，不需 cgo、不需 fork |
| 风险 | 项目 79 天、仍在 beta、189 个 open issues、API 破坏性变动、单人主导；`plugins/sqlite` 的 native module 在构建期从 GitHub release 下载 |

### 5.4 最小组合（Rust，Windows-only `[INFERENCE]`）

| crate | 版本 | 负责什么 |
|---|---|---|
| winit | 0.30.13 | 窗口 / 事件循环 / DPI / 多显示器 / IME 光标矩形 |
| windows | 0.101 | winit 未暴露的 API：`WM_INPUT`、`ClipCursor`、QPC、DWM |
| wgpu | 30.0.2（DX12） | 呈现 + 5 类图元的自绘 2D 批次 |
| egui / egui-winit / egui-wgpu | 0.38.0 | 8 个表单屏 + HUD 文本，同一个 device/surface 开第二个 pass |
| egui_plot | 0.39 | 统计折线（或照 `stats.ts` 用 `Painter` 手绘） |
| cpal | 0.18.2 | WASAPI shared 输出 + 混音回调 |
| symphonia | 0.6.1 | mp3/wav/ogg 解码，兼作验音 |
| rubato | 5.1.1 | 重采样到设备混音率 |
| rusqlite | 0.44（bundled） | SQLite 单文件存储 |
| self_update | 1.4 | 应用内更新 |

| 刻意不引 | 何时才加 |
|---|---|
| glyphon / cosmic-text / parley | 文本全走 egui；HUD 要脱离 egui 单独绘制时再加 |
| lyon / tiny-skia / vello | 图元只有 5 类，SDF + 实例化四边形就够；出现任意路径/渐变/clip 时再加 |
| rustfft | 手写 FFT 与拍谱缓存键绑定，换实现会废掉已缓存拍谱；分析耗时成为瓶颈时再加 |
| wasapi | shared 模式对训练够用；需要独占或设备热插拔通知时再加 |
| SDL3 / slint / iced | SDL3 自带另一套事件模型；slint 许可是 GPL-3 / Royalty-free；iced 停在 2025-12 且抢事件循环 |

呈现模式：`PresentMode::Fifo` + `maximum_frame_latency = 1`，waitable 在 **acquire** 等而不是 Present（wgpu `wgpu-hal/src/dx12/mod.rs:1477/1737/1837-1841`）；DX12 上 `Mailbox` 映射为 `Present(0, 0)`，**不是真 mailbox**。

### 5.5 C# 对照

| 栈 | 版本 | 人周 | 关键差异 |
|---|---|---|---|
| Avalonia + 自定义 D2D/Silk.NET 场 + NAudio | Avalonia 12.2.1 / Silk.NET 2.23.0 / NAudio 3.3.0 | 9–13 | IME 与控件最成熟、NAudio 独占现成；但指针同为绝对坐标、帧节拍不可控 |

### 5.6 工作量

| 路径 | 人日 | 人周 |
|---|---|---|
| Rust 最小组合 | 46–74 | 10–15；Rust 新手 ×1.4 → 13–21 `[INFERENCE]` |
| C# Avalonia | — | 9–13 |
| MyGo | 未估算 | 未估算；先 2–3 个 0.5 天 spike |

旧估算「Rust+egui 13–18 人周、C# 11–16 人周」仅作对照，以本表为准。

### 5.7 Spike 与通过线（各 0.5–1 天）

| # | Spike | 通过线 |
|---|---|---|
| ① | winit / 裸 Win32 抓 `WM_INPUT` counts，接到 144 Hz 准星 | 时间戳 p99 单调、无丢点 |
| ② | MyGo message-only 窗口收 counts | 同一通过线 |
| ③ | egui 表单 + 自绘训练场 + 中文渲染 @144 Hz + 音频 | `Player.Position` 与帧时钟对拍偏差 < 1 帧 |

### 5.8 三个最可能翻车点

1. **三套时基**：QPC / 音频采样计数 / DXGI 帧节拍。任一用错基准，反应时与合拍判定整体偏移，单测与肉眼都发现不了。
2. **acquire 的 waitable 阻塞**：主线程在 acquire 等到 vblank，期间 `WM_INPUT` 排队，输入时间戳最多推迟一帧（6.9 ms @144 Hz）。
3. **`wgpu 30↔31` 版本锁**（egui-wgpu / vello 钉 `^30`）与 surface 重配 + DPI 同源（`ScaleFactorChanged` / `Occluded` / 全屏切换都要 `configure()`，且 `egui::set_pixels_per_point` 必须同一 `scale_factor`）。

WebView 侧的兜底仍是路线 D（WebView2 宿主 + 原生 `WM_INPUT` 注入，1–2 人周，`dist/` 零改动），见 §7 第 8 项；嵌入式 JS（QuickJS/deno_core/Bun，3.5–6 人周绑定）仍是净负收益。

## 6. 迁移步骤与验收门禁

1. **P0 门禁先行**（不改代码）：`spikes/harness.html` 加增量直方图与 CSV；Chrome 158、Electron 45 最小壳、Tauri 2.13 最小壳、WPF+WebView2 各跑一遍，结论表作为选型证据。
2. **定 origin**：按 §4.3 二选一，写进本文或 ADR。
3. **Electron 最小壳**：`main.ts`（窗口 + `backgroundThrottling:false` + pointer lock 权限放行 + 全屏）、`preload` 留空；加载 `vite build` 产物。
4. **曲库接管**：主进程 `import('./server/launch.ts')` 或抽 `startBackend()`；验收关窗无残留、崩溃后子进程自退、端口占用明确报错、令牌校验仍生效。
5. **数据迁移**：首启检测无本地配置 → 提示从浏览器导出配置再导入；素材提供重导入口。
6. **打包**：electron-builder NSIS per-user + 签名；`asarUnpack` ffmpeg/ffprobe；`asar` 排除 `.map`。
7. **更新与回归**：electron-updater + 静态 feed；跑 `工程规范 §9` 三道门禁 + 集成点。

| 门禁 | 通过线 |
|---|---|
| P0 指针协议 | p99 与 Chrome 基线差 ≤ 1 CSS px；无单条 `\|delta\| > 3×` 基线 p99；事件率差 ≤ 10%；`unadjustedMovement` 获批；**≥2 机 × 2 鼠标（125/1000 Hz）× 3 次** |
| 音频时序 | `sampleRate`/`baseLatency`/`outputLatency`、8 声部 8/8、`decodeAudioData` wav/mp3/ogg；进全屏前后、失焦再回来的偏差 |
| 子进程生命周期 | 关窗后任务管理器无 `node.exe` 残留；崩溃后子进程自退；临时库根被清理 |
| 数据迁移 | 导出→导入后设置/历史/素材可用；不隐式拷贝 |

服务契约测试不用新写：现有 `tests/server` 用 `fork` 起真实 `server/launch.ts` 并走真实 HTTP（Host/Origin/令牌/上传/拍谱/删除），只要保留 HTTP 层就是迁移的天然契约测试；若改 IPC/进程内调用，这套测试要重写，且同源 Host/Origin/令牌防护需重新评审。

> #4084 是按机器分布的缺陷，单机通过只能写「本矩阵通过」，不能写「WebView2 没问题」。

## 7. 未验证项（影响决策，全部保留标记）

| # | 项 | 为什么重要 |
|---|---|---|
| 1 | `[INFERENCE]` Electron 156 下 `unadjustedMovement` 是否获批 | 决定 A 是否成立；P0 必须打印 Promise 结果 |
| 2 | `[INFERENCE]` WebView2 上 `unadjustedMovement` 的获批率 | 官方无明确表述；决定 B 是否只是降级 |
| 3 | `[INFERENCE]` 主进程内能否直接运行 `server/*.ts`（发布清单 Node 24.23 满足 ≥22.18，未实跑） | 决定曲库是否真零迁移 |
| 4 | `[INFERENCE]` 各壳安装包体积与空闲内存 | 表里是量级估计；B 的触发条件依赖这个数 |
| 5 | `[INFERENCE]` 各壳音频延迟是否等于浏览器 42 ms | 同一 Chromium 栈的推断；用 spike 脚本复测 |
| 6 | `[INFERENCE]` asar 解包后 ffmpeg 的 `nlink`/`realpath` 是否仍过 `media.ts` 校验 | 不过则所有上传 503 |
| 7 | `[INFERENCE]` Electron 下切换默认音频设备是否重建 `AudioContext` | 影响 `music.sync` 的 65 ms 判据 |
| 8 | `[INFERENCE]` 路线 D 单次 postMessage 跳耗时 | D 的上限；需实测 |

## 8. 证据（关键链接）

- Electron 版本 / 内核：https://releases.electronjs.org/release?channel=stable
- Electron `protocol.handle`：https://www.electronjs.org/docs/latest/api/protocol
- Electron `backgroundThrottling` / `autoplayPolicy`：https://www.electronjs.org/docs/latest/api/structures/web-preferences
- Tauri 配置（`tauri.localhost`、`additionalBrowserArgs`）：https://v2.tauri.app/reference/config/
- Tauri sidecar：https://v2.tauri.app/develop/sidecar/
- Tauri updater 签名：https://v2.tauri.app/plugin/updater/
- Wails v3 更新器：https://pkg.go.dev/github.com/wailsapp/wails/v3/pkg/updater
- WebView2 托管模式：https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/windowed-vs-visual-hosting
- WebView2 Runtime 版本：https://learn.microsoft.com/en-us/microsoft-edge/webview2/release-notes/runtime
- **#4084**：https://github.com/MicrosoftEdge/WebView2Feedback/issues/4084
- **#4968**：https://github.com/MicrosoftEdge/WebView2Feedback/issues/4968
- Node 类型剥离：https://nodejs.org/api/typescript.html
