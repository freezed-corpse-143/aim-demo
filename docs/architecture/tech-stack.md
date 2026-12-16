# 技术选型 v0（ADR）

状态：已定 · 2026-12-11
关联：[`../requirements/index.md`](../requirements/index.md)、[`data-model.md`](data-model.md)、[`runtime-model.md`](runtime-model.md)

## 1. 决策

| 项 | 选择 | 理由 |
|---|---|---|
| 构建 | **Vite** | 零配置 TS/Worker 打包，热更新够快 |
| 语言 | **TypeScript（strict）** | 数据模型已写成接口，直接当契约用 |
| 渲染 | **Canvas 2D** | 同屏靶点上限 20（「保持数量」策略）；轨迹上限 1024 点、超限保形简化；命中特效默认 ring + marker，粒子 burst 默认关闭，2D 上下文远未到瓶颈 |
| UI | **原生 DOM + 小模板函数** | 7 个静态屏 + 表单/表格；框架带来的状态复杂度大于收益 |
| 音频 | **Web Audio API** | 低延迟、`decodeAudioData`、命中音与音乐各自独立增益通路（不做 ducking） |
| 训练录制（2026-12-15） | **浏览器原生 `canvas.captureStream` + `MediaRecorder` + `MediaStreamAudioDestinationNode`** | 零第三方依赖；仅录制训练画布，音频经音频图输出端并联抽头（不改变播放图/增益/调度）；MIME 回退 `video/webm;codecs=vp9,opus` → `vp8,opus` → `video/webm` → `video/mp4`；能力与编码支持取决于浏览器，失败降级提示不阻断训练 |
| 存储 | **localStorage（元数据）+ IndexedDB（Blob/ArrayBuffer）** | 见 `data-model.md §3` |
| 生成脚本 | **Dedicated Worker** | 沙箱 + 超时；见 `runtime-model §4` |
| 测试 | **Vitest** | 纯逻辑单测（PRNG、指标、映射、校验） |
| 包管理 | **bun** | 本机已有；`bun install` / `bunx vite` |

默认训练路径保持**零第三方运行时依赖**。唯一批准的浏览器例外是 [M24 可选 Lua 解释器](training-core.md#3-lua-出靶-api-v1)，仅允许随应用分发、按需加载到独立 Worker；引入前验证许可证、包体、能力隔离、内存与超时门禁。不得在主线程执行用户脚本。M18 仍是唯一服务例外。

### 1.1 M18 音乐库例外（本机后端已实现）

当前 v0 仍是纯浏览器应用。用户选定的 M18 方案只将**用户主动保存的背景音乐及其分析结果**交给本机服务，不引入云端账号、远端上传或游戏服务端。下文 v0 的二进制存储规则继续适用于其他素材和日志。

**启动边界**：应用指本机启动器管理的进程组，不是单个浏览器标签。启动器同时管理页面入口与独立 Node.js + TypeScript 曲库进程，使用内置 HTTP、文件和哈希能力，不引入 Web 框架。运行要求 Node.js ≥ 22.18（`package.json` 的 `engines`），入口直接执行 TypeScript，依赖 Node 原生类型剥离。开发由 Vite、发行由启动器的静态入口代理 `/api/music`，保留原页面来源，入口端口被占用时明确报错，不自动换端口。曲库使用系统分配的回环端口，启动握手后才转发；曲库不可用仅禁用曲库功能，普通训练可用。停止应用或父进程通信断开时停止接收请求、取消验音、关闭文件、清理未发布临时项并退出；不注册系统服务，不随单个标签关闭。详见[工程规范](../工程规范.md)和[接入设计](music-integration.md)。

**访问控制**：页面入口与曲库均校验允许的 Host；同源代理拒绝外部来源，写请求还须精确匹配 Origin 和本次启动生成的随机请求令牌。令牌经仅同源可读、禁止缓存的启动响应交给页面，不进 URL、配置或日志。曲库另校验代理的进程间凭据，不信任客户端提供的转发头。真实库根须独占写入，拒绝链接、目录联接和根外路径。

**验音与分发**：服务使用发行包内固定版本、固定校验和的 FFmpeg / ffprobe 独立程序，按绝对路径直接启动，不经 shell、不搜索用户 PATH。仅允许本地临时文件和管道、MP3/WAV/Ogg/M4A 解封装（`-format_whitelist mp3,wav,ogg,mov,mp4,m4a`）；ffprobe 容器名含 `mp4` 或 `m4a` 归为 `m4a`，M4A 仅接受恰有一条 AAC 音频流，非 AAC（含 ALAC）、多音轨及真实视频流被拒绝（封面图 `attached_pic` 除外）；核对实际容器和单音轨，拒绝播放列表、外部引用及视频。探测不替代全曲解码：遇错退出，输出统一为 48 kHz 单声道 16 位 PCM，流式计数后丢弃；仅正常结束且在 9,600–43,200,000 帧内才发布。此计数只验时长，不能代替浏览器播放时基。工具缺失或校验失败时禁止新入库，不破坏已有库。发行门禁：锁定无 GPL/nonfree 组件的 LGPL 构建，核验哈希、许可、对应源码与构建说明；不将本机已有工具或用户音乐直接打包。

- 仅绑定 `127.0.0.1`，由同源入口提供界面和 `/api/music`，开发时走同源代理。校验 Host、来源和写请求凭据，不开放通配跨域。只访问当前系统用户的音乐库。
- 默认根目录 `%LOCALAPPDATA%\AimDemo\music`，由服务启动配置 `AIM_MUSIC_DIR` 覆盖为绝对路径。不得位于站点静态目录。页面只显示保存位置，不能传任意读写路径。更改根目录不自动移动或删除旧文件。
- 每首歌按原始字节的完整 SHA-256 建目录：`<sha256>/source.mp3`（或经校验的 wav、ogg、m4a）、`<sha256>/meta.json`、`<sha256>/beats-v1.json`。原文件名仅供显示，不拼路径。元数据含曲名、大小、时长、格式；缓存独立记录算法版本、时间基准、拍点和置信度，不存个人提前量。换算法只重算缓存。
- 浏览器选曲和分析只产生草稿；点击「保存设置」才提交。服务端按流限额 64 MiB，独立核验格式、可解码性和时长 0.2–900 秒，校验分析结果时间单调且不越界。临时写入后原子发布，按哈希去重；上传成功才切换当前曲目。出错保留原配置和可重试草稿。
- 接口职责：列出本机库及位置、导入、按曲目 ID 获取音频与分析、确认删除。更换/移除背景只解除引用，不删库文件；删除曲目需二次确认。清空浏览器数据不隐式删除本机库。服务不可用时提示，禁止伪报保存成功，不妨碍普通训练。
- 不同浏览器可选同一库中的歌，设置与成绩仍各自独立。旧 IndexedDB 音乐保持可读，用户主动选择迁入音乐库；不自动上传或删旧素材。

## 2. 已被模型钉死的前提

这些不是偏好，换栈也必须满足：

1. **Pointer Lock + 相对位移 + 自绘准星**。系统光标不可用，`movementX/Y` 是唯一输入源。
2. **采样与渲染解耦**。渲染走 `requestAnimationFrame`；行为日志与轨迹采样挂 `pointerrawupdate` + `event.getCoalescedEvents()`，采样率由设备事件率决定，不受屏幕刷新率限制。
3. **音频必须 Web Audio**。`HTMLAudioElement` 无法按需解码、逐次控制增益或与页面时基精确对齐。
4. **二进制必须 IndexedDB**。localStorage 只有 5 MB 且同步写会卡主线程。
5. **生成脚本必须 Worker**。主线程执行用户脚本既有超时风险也有 DOM 访问面。

## 3. 被否决的方案

| 方案 | 否决理由 |
|---|---|
| React / Vue | 7 个屏没有共享状态机；引入框架后 90% 代码仍是 canvas 与 audio |
| PixiJS / WebGL | 当前对象数在 Canvas2D 的舒适区；WebGL 增加上下文丢失、着色器调试成本 |
| Phaser / Godot Web | 自带输入抽象，拿不到原始指针事件与精确时间戳；包体与启动时间对原型过重 |
| 桌面外壳（Electron/Tauri）+ 原生输入 | 能拿真 counts，但 v0 目标是浏览器可跑；留作后续「精确模式」 |
| IndexedDB 封装库 | 用的表结构只有 2 个 store，原生 `openCursor`/`put` 足够 |

## 4. 目录结构

```
index.html
src/
  main.ts                 # 组合根：路由装配、会话/音频/校准接线
  model/                  # 纯领域与计算
    types.ts              # 唯一共享契约
    metrics.ts behavior.ts calibration.ts mapping.ts prng.ts validate.ts
  store/                  # 持久化
    local.ts              # localStorage 键 + 迁移
    idb.ts                # assets / logs
  game/                   # 运行时与输入
    loop.ts pointer.ts sampler.ts input.ts
  render/                 # Canvas 2D
    canvas.ts crosshair.ts fx.ts
  audio/                  # Web Audio
    bus.ts limiter.ts import.ts
  app/                    # 用例
    session.ts round.ts log.ts config.ts calibration.ts spawn.ts
  ui/
    dom.ts router.ts
    screens/{home,setup,playing,paused,result,stats,settings,calibration}.ts
tests/
  model/ store/ game/ render/ audio/ ui/ app/
```

## 5. 性能预算

| 项 | 预算 | 超出时的动作 |
|---|---|---|
| 单帧 CPU（渲染 + 逻辑） | ≤ 8 ms | 先降粒子数，再降轨迹采样点 |
| 输入事件处理 | ≤ 0.2 ms/事件 | 只累积与入环，不做分配 |
| 日志写入 | 1 s 批量一次 | 降低 `sampleHz` 或改为 Worker 里序列化 |
| 一局日志内存 | ≤ 128 KB | 超出说明采样率或时长配置有误 |
| 首帧到可交互 | ≤ 1 s | 音频解码与素材加载延后到开局前 |

M18 增量预算（验收目标，非实测）：

- 服务同时最多 1 个验音任务，探测与解码合计限 60 秒，超时终止并清临时文件；满载提示稍后重试，不将上传排入内存。单曲输入 ≤64 MiB，分析 JSON ≤4 MiB，按实际读取字节限流，不信任声明长度。
- 浏览器只保留一首完整播放 PCM，预算 352 MiB（15 分钟、48 kHz、双声道 Float32 约 330 MiB）；Worker 同时 1 个任务，分块工作缓冲合计 ≤32 MiB，不保留全曲频谱。超预算取消新任务、保留原选择；无可用拍谱仍可作配乐。
- 阶段 1 起以合成短曲及上限输入分别记录耗时、峰值内存、取消后的资源释放。首屏不等曲库或全曲分析，训练帧不发请求、不访问磁盘、不算频谱，仍执行上表预算。

## 6. 开发前必须做的三个 spike

按风险从高到低，各花 ≤1 小时，结论写回本节：

1. **指针原始增量是否被 OS 加速污染**。Pointer Lock 下连续 `movementX` 是否线性（同一物理位移多次重复，增量是否稳定）。若被加速，`pxPer360` 校准必须开机时做，且不能宣称与别的软件可比。
2. **音频延迟与多声部**。一次 8 声部同时触发，测 `AudioContext.baseLatency` 与主观延迟；确认 `decodeAudioData` 对 mp3/ogg 都可用。
3. **高报点率日志开销**。1000 Hz 鼠标下 `pointerrawupdate` 实测频率与单事件耗时，确认 120 Hz 采样不掉帧。

### 6.1 已测结果（2026-12-11）

环境：ego lite 内置 Chromium 158.0.8127.89 / Node 26 / Windows，`spikes/harness.html`（本地 `python -m http.server 8123`）。

**Spike 2 · 音频：通过**

| 指标 | 实测 |
|---|---|
| 采样率 | 48 000 Hz |
| `baseLatency` | 10 ms |
| `outputLatency` | 32 ms（系统默认输出，合计约 42 ms） |
| 8 声部调度耗时 | 0.1 ms，8/8 正常结束 |
| `decodeAudioData` | wav 6.9 ms / mp3 5.8 ms / ogg 7.7 ms（60 ms 单声道） |

结论：Web Audio 满足多声部与导入需求。**自动播放策略命中**：无用户手势时 `AudioContext.state === "suspended"`、`onended` 不触发；必须由点击创建/恢复。

**Spike 3 · 事件与日志开销：通过（真实报点率待 Spike 1）**

| 指标 | 实测 |
|---|---|
| 环形缓冲记账 | 5 ns/事件（合成循环，不含浏览器派发） |
| 7200 样本 SoA 填充 | 0.9 ms |
| `structuredClone` 转移 | 0.2 ms |
| 单样本体积 | 14 B（旧 V1 量化布局） |
| 一局日志 | 100 800 B（≈98 KB） |

结论：主线程 1 秒批量填充与转移开销可忽略；真实 `pointerrawupdate` 频率需 Spike 1 的鼠标实测补齐。

2026-12-16 更新：记录格式升级为 RoundLog V2，单样本 13 B（`tUs:u32 + x/y:f32 + flags:u8`，归一化坐标、微秒）并另有 27 B/靶点行；采样默认目标改为 120 Hz，旧显式 0/60/120 保留。上表 14 B / 7200 样本数字属于旧 V1 布局实测。

**用户机复测（Chrome 158，`devicePixelRatio = 1.5`）**：`baseLatency` 10 ms、`outputLatency` 40 ms、8 声部 0.2 ms 全部结束、解码 5.2–7.8 ms；记账 6 ns/事件、填充 0.7 ms、克隆 0.3 ms。与内置 Chromium 一致，`dpr = 1.5` 说明样式 px 与设备 px 不是 1:1，日志量化按 CSS px 存（1/8 px）仍然安全。

**Spike 1 · 指针：通过**

两轮用户实测（Chrome 158，`dpr = 1.5`，Pointer Lock 下）：

| 指标 | 实测 |
|---|---|
| `pointerrawupdate` | 支持 |
| `unadjustedMovement` | **granted**（Promise 未 reject，即原始增量直通） |
| 事件率 | 平均 **~108 Hz**，持续 **100–115 Hz** |
| 合并事件（`getCoalescedEvents`）额外数 | 0 |
| 240 Hz 采样 | **不可达** |

结论：

- **OS 加速问题关闭**：`unadjustedMovement` 获批意味着浏览器绕过系统指针加速，`movementX` 即原始增量。等幅划动复测不再必要（第二轮的 4 段里有两段是手搭在鼠标上的抖动，9–24 px/s，不是划动）。
- **回报率上限约 120 Hz**，与模型里 240 Hz 的假设冲突：`RoundLog.sampleHz` 改为 `0 | 60 | 120`，新增实测 `inputHz`；2026-12-16 起新默认目标 **120 Hz**（旧显式 0/60/120 保留，0 关闭日志；每次渲染最多采一点，跨过的采样槽计入 `droppedSamples`）。
- 仍需处理 `unadjustedMovement` 不可用的平台：回退路径必须**强制进入校准**，否则 `pxPer360` 失去意义（见 §7 风险表）。
- 每会话 `pxPer360` 校准保留，用于吸收设备与缩放差异。

## 7. 风险清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| `unadjustedMovement` 被拒或平台不支持 | `movementX` 含系统加速，`px/360` 不可比 | 检测 Promise reject，回退后强制进入校准并标记本局 `calibration.method = "manual"` |
| Pointer Lock 被浏览器/系统撤销 | 训练中断 | 立即暂停；恢复需用户手势 |
| 高刷新屏下 rAF 与采样错位 | 轨迹看起来「卡」或抖动 | 渲染用采样插值，不用最后一帧位置 |
| Safari 音频策略与 Worker 差异 | 部分设备无声/脚本失败 | 目标浏览器先锁 Chromium；失败降级并提示 |
| 后台标签节流 | 计时与采样漂移 | `visibilitychange` 暂停并冻结计时 |

## 8. 验证方式

- 单元：`metrics`（0 命中/0 点击边界）、`prng`（同 seed 同序列）、`validate`（每条不变量各有反例）、`mapping`（数值对拍）。
- 集成：伪造 `PointerEvent` 序列驱动 `input.ts`，断言累积量与合并事件顺序。
- 手动清单：指针锁定进入/退出、失焦暂停、音频解锁、准星在 1080p/4K 下尺寸一致。

## 9. 校准（v0 纳入）

浏览器拿不到鼠标 counts，只有 OS 加速后的 CSS px 位移。因此：

- 设置页提供 **360° 横扫校准**：进入校准态，用户水平划一圈，记录累计 `movementX` 得 `pxPer360`。
- `cm/360` 只在用户手填 DPI 时给估算值，标注「估算」。
- 校准结果写入 `Settings.calibration`，并随 `Round` 快照进历史局（见 `data-model.md`）。
