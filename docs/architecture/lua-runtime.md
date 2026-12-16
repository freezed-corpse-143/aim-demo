# 可选 Lua 出靶运行时（M24 / M25）

本文件记录 M24/M25 可选 Lua 出靶运行时、会话调度、内置位置脚本与生产分发契约；进度与验收证据见 [roadmap §8](../development/roadmap.md)。
关联：[`training-core.md`](training-core.md) §3、[`data-model.md`](data-model.md)、[`runtime-model.md`](runtime-model.md)、[`tech-stack.md`](tech-stack.md)。

## 1. 运行时候选与决定

| 候选 | 许可证 | 评估 | 结论 |
|---|---|---|---|
| **wasmoon 1.16.0** | MIT | 真实 Lua 5.4 编译为 WebAssembly（`glue.wasm` 271 581 B + JS 152 KB）；内置自定义分配器追踪（`traceAllocations` + `setMemoryMax`）、count hook、可选择性打开标准库；可指定本地 `glue.wasm` 路径 | **采用** |
| fengari 0.1.5 | MIT | 纯 JS Lua 5.3，包体约 1.64 MB（unpacked）；没有可注入的内存分配器上限，内存约束只能依赖 Worker/宿主，难以满足“解释器必须有内存上限” | 不采用 |
| lua-wasm-bindings 0.5.3 | MIT | 低层 Lua 5.0–5.5 WASM 绑定，C API 直接暴露；仍需自行封装分配器上限、hook、库裁剪与元表清理，维护面更大 | 不采用 |

补充：

- 依赖仅增加 `wasmoon@1.16.0`（`package.json` / `bun.lock`），默认训练路径零第三方运行时依赖、不导入/不创建 Worker；只有显式调用 `startLuaScriptRunner` / `startBundledPositionScriptRunner` 才实例化专用 Worker。
- `glue.wasm` 通过 Vite `?url` 引入。生产构建产物结构（当前参考值）：`assets/lua-*.js`（按需动态分包，约 17 kB）、自包含 `assets/worker-*.js`（约 124 kB，无 ESM `import`/代码分割）、独立同源 `assets/glue-*.wasm`（271 581 B，未内联为 data URL）、主 `assets/index-*.js` 与 `index.html`；`public/scripts/*.lua` 与 `public/licenses/*.txt` 原样进入发行目录。Lua 分包引用 `/assets/worker-*.js`，Worker 引用 `/assets/glue-*.wasm`。**不请求 CDN/远程地址**。wasmoon 源码内部保留 Node 环境的 `module`/`url` 条件分支与未使用的 unpkg 备用字符串，但本模块始终传入本地 wasm 位置。
- Vite 构建对 wasmoon 的 `module`/`url` 给出“browser compatibility externalized”提示；该分支在浏览器/Worker 不执行。

### 1.1 生产发行、静态服务与许可声明

- 主程序 `main.ts` 仅在用户显式选择脚本时动态 `import("./game/lua")`；`vite build` 产出独立 `assets/lua-*.js`、自包含 `assets/worker-*.js`（无 ESM import / 动态拆包）与独立 `assets/glue-*.wasm`；`public/scripts/*.lua` 固定复制为 `/scripts/*.lua`。
- `server/launch.ts` 静态 MIME 允许表最小新增：`.lua` → `text/plain; charset=utf-8`、`.wasm` → `application/wasm`、`.txt` → `text/plain; charset=utf-8`（许可声明）。仅 GET/HEAD；原有路径正则、`realpath` 与实际路径逐字相等校验、dist 必须是真实目录（拒绝 dist 内/外链接与 junction）、Host/Origin/令牌守卫全部保持不变。未知扩展（如 `.bin`）、缺失路径、链接路径与路径穿越仍返回 404。
- 许可声明随发行目录提供（`vite build` 复制到 `dist/licenses/`，经 `.txt` 白名单同源可读）：
  - `public/licenses/wasmoon.txt`：wasmoon 1.16.0 MIT，Copyright (c) 2023 Gabriel Francisco。
  - `public/licenses/lua.txt`：Lua 5.4 MIT，Copyright © 1994–2026 Lua.org, PUC-Rio（文本取自 lua.org/license.html）。
- 测试门禁：`tests/server/http.test.ts` 在仓库外隔离副本以 `--production --test-library` 覆盖 `.lua`/`.wasm`/`.txt` 放行、精确 MIME、HEAD、字节一致，以及未知扩展、缺失资源、路径穿越与 junction 链接拒绝；真实生产构建应确认 `assets/lua-*.js` 能动态加载内置脚本并经由本地 `worker-*.js` + `glue-*.wasm` 执行，且无外部资源请求。

## 2. 安全边界

### 2.1 沙箱内核（`src/game/lua/sandbox.ts` + `prelude.ts`）

- 只打开 `base`、`string`、`table`、`math`、`utf8`；不打开 `io`、`os`、`debug`、`package`、`coroutine`。
- 受信前导代码执行后移除全局：`load`、`loadfile`、`dofile`、`collectgarbage`、`print`、`warn`、`rawset`、`pcall`、`xpcall`、`setmetatable`；并移除 `string.dump`、`math.random`、`math.randomseed`。
  - 移除 `pcall`/`xpcall` 使指令/内存等 Lua 错误不能被脚本吞掉（否则脚本可 `while true do pcall(...) end` 绕过预算）。
  - 移除 `setmetatable` 使脚本无法注册 `__gc` 终结器（否则 `lua_close` 会被终结器死循环阻塞）；只读上下文代理的元表由前导代码用捕获的局部函数创建，对脚本受保护。
- **不使用 wasmoon 的 JS 互操作**：`LuaEngine` 以 `openStandardLibs:false, enableProxy:false, injectObjects:false` 创建；上下文仅通过 Lua C API 写入 number/string/boolean/table，从不把 JS 对象、函数、Proxy 或 userdata 推入 Lua。脚本可见的值只有 Lua 原生表/字符串/数字/函数与只读代理。
- 上述负向行为由 `tests/game/lua.test.ts` 覆盖：危险全局/动态加载/文件/系统/调试库均为 nil；库表递归扫描不含 userdata/thread；`getmetatable(ctx)` 只返回受保护字符串；改写/追加/排序上下文与嵌套字段全部报只读错误；旧 ctx 保留不泄漏宿主状态。
- 只读上下文：每次调用用宿主新构造的原始表生成全新代理（空表 + `__index`/`__newindex`/`__len`/`__pairs` + `__metatable`），`rawset` 已移除；脚本无法写入、删除或跨调用篡改宿主快照。

### 2.2 资源上限（`src/game/lua/protocol.ts`）

| 项 | 默认 | 范围/说明 |
|---|---|---|
| 源码 UTF-8 字节 | 64 KiB | 结构上限，不可放宽 |
| 合并参数 JSON | 16 KiB、深度 8、节点 4096 | 只允许有限数字/字符串/布尔/null/数组/纯对象 |
| 上下文靶点数 | ≤ 64 | 单次 `next_spawn` 快照 |
| `at_ms` | [0, 900000] | 单轮最长 900 s |
| Lua 分配器内存上限 | 8 MiB | 可覆盖夹取到 256 KiB–16 MiB；超出由 Lua 抛 `memory` |
| 指令预算 | 单次 100 000、整局 2 000 000 | hook 粒度 1 000 指令（向下取整）；可覆盖夹取 |
| 单次调用墙钟 | 500 ms | 可覆盖 10–5 000 ms；超时主线程 `terminate()` Worker |
| Worker 初始化墙钟 | 5 000 ms | 可覆盖 100–20 000 ms |

- 指令预算使用 Lua count hook（`LUA_MASKCOUNT`），在 hook 内 `lua_error`；因无 `pcall/xpcall`，脚本不能捕获。预算逐次/逐局累计，确定性可复现。
- 内存上限使用 wasmoon 的分配器包装（`traceAllocations`），超出返回 NULL，Lua 抛 `not enough memory`；`string.rep`/表增长/拼接等都被拦截，之后错误已展开且不破坏状态（Worker 出错后仍会释放重建）。
- 墙钟超时用于 C 库函数内不触发 count hook 的耗时路径（例如病态 `string.find` 回溯）；主线程超时后终止 Worker，当前 Runner 不可再用，新一局需新建 Runner。

### 2.3 错误与回退

- 错误码：`source-too-large`、`syntax`、`runtime`、`budget`、`memory`、`invalid-output`、`invalid-context`、`invalid-params`、`timeout`、`worker-error`、`busy`、`disposed`。
- 错误信息安全提取：非字符串错误对象不调用 `__tostring`；超长消息截断，不把大字符串整块复制到 JS。
- 会话层把脚本初始化失败、运行错误、超限、非法输出、持续迟到记 `spawnerError` 事件（`meta = {code, message≤300}`），并调用 `SessionDeps.onScriptError(message)`；随后释放 Worker 并退回内置均匀生成。错误回调异常不影响训练。

## 3. 运行时 API 与集成契约

公共入口 `src/game/lua/index.ts`（不导入 wasmoon；调用方应在用户显式选择脚本后再动态导入）：

```ts
startLuaScriptRunner(options): Promise<
  | { ok: true; runner: LuaScriptRunner; scriptHash: string }
  | { ok: false; error: LuaScriptError; scriptHash: string }
>
```

- `options`：`{ source, scriptId, runId?, seed, params?, paramDefaults?, limits?, createWorker? }`。
- `runner`：`{ runId, scriptId, scriptHash, next(ctx): Promise<LuaNextResult>, dispose() }`；`scriptHash` 为 UTF-8 源码 SHA-256（源码过大被拒时返回 `""`）。
- `LuaNextResult`：`spawn {intent:{atMs,x,y}}`、`wait`、`error {code,message}`、`stale`，均带 `runId` 与 `seq`。请求携带局标识与序号，客户端丢弃不匹配/过期的响应。
- 并发：同一 Runner 单次在途；重复调用 `next` 立即返回 `error code:"busy"`。`dispose()` 终止 Worker，挂起请求解析为 `stale`，后续调用为 `stale`。脚本/预算/超时错误后 Runner 失效并终止 Worker。
- 生命周期：调用方每轮创建新 Runner（新 Lua 状态与种子），在 `finish`/`dispose`/出错时释放；`restart()` 释放旧 Runner 并通过 `recreateScript` 为新局创建新 Runner（见 4.1）；默认路径不创建 Worker。
- 上下文映射（TS camelCase → Lua snake_case）：`timeMs→time_ms`、`remainingMs→remaining_ms`、`nextBeatMs→next_beat_ms`、`width/height`、`crosshair{x,y}`、`targets[{id,x,y,radiusPx→radius_px,bornAtMs→born_ms}]`、`lastSpawn{x,y,atMs→at_ms}`、`lastHit{x,y,rtMs→rt_ms}`、`stats{clicks,hits,misses}`；`x/y` 归一化到 [0,1]（左上原点），`width/height/radiusPx` 为 CSS px。内置跟拍位置脚本的 `next_beat_ms` 是宿主跳过已来不及拍点后的最早可排拍点；本地自定义脚本仍是直接下一未消费拍点。Lua 侧另有只读 `ctx.params` 与确定性 `ctx.random()`。
- 确定性随机：前导代码用 Lua 整数位运算实现与 JS `mulberry32(seed)` 逐位一致的序列（[0,1)），状态在整轮内跨调用延续，`seed>>>0`。
- 返回：`nil` 表示等待下一相关事件；否则表仅允许 `at_ms`、`x`、`y` 三个有限数值键（`at_ms` 绝对局内毫秒而非延迟，`x/y`∈[0,1]）；其他类型/键/越界/NaN 均为 `invalid-output`。

## 4. 会话脚本调度（`src/app/session.ts` + `script-spawn.ts`）

### 4.1 输入与日志

- `SessionDeps.script?: LuaScriptRunner`：脚本驱动本轮生成时刻与位置；`SessionConfig.scriptParams` 写入 V2 日志头 `config.scriptParams`（快照由 `createLogRecorder` 统一克隆；不写脚本源码），`SessionConfig.scriptBeats?: readonly number[]` 仅作为相对局内 ms 的拍点表，不写入日志。`SessionConfig.scriptBeatPolicy?: { skipLeadMs: number }` 由 `buildSessionSetup` 按请求脚本、模式与最终参数显式给出（内置跟拍位置脚本设置，本地脚本与其它模式不设置），不依赖运行时/日志中的 `scriptId`（内置运行器裸 ID 如 `center` 与 V2 日志 ID 保持原样）。`scriptId`/`scriptHash` 取 `config` 或 Runner 元信息，写入 V2 头。
- `SessionDeps.scriptError?: string`：初始化失败。会话创建时立即 `onScriptError(message)`；开局（及重开重建失败时）在日志 `tUs=0` 记 `spawnerError {code:"init", message}`，并直接进入内置均匀回退；正常重开不产生该错误。
- 暂停冻结局内时间：暂停期间不推进计划/拍点；允许在途响应到达并保存为待执行计划，恢复后才可能生成；过期/重开/释放后的响应由本地代次 + `runId`/`seq` 丢弃。
- `SessionController.dispose()` 与 `finish()` 释放 Runner（幂等）；`restart()` 释放旧 Runner、作废旧在途请求，并通过 `SessionDeps.recreateScript` 为新局创建全新 Runner（新 Lua 状态、同脚本/参数/种子，并保留会话创建时的 `scriptBeatPolicy` 等调度策略），成功后继续由脚本出靶。仅在未提供重建器、重建抛错或返回错误、重建后的 `scriptId`/`scriptHash` 与原值不一致时回退内置均匀生成（记一次 `spawnerError` 并通知界面）。主程序为任何请求脚本提供 `recreateScript`，重开时按原始请求脚本名重新加载同一脚本。

### 4.2 事件、单计划与边界

- 仅在以下事件请求 `next_spawn`：开局、计划消费（到点生成/迟到丢弃）、命中、目标自然到期、下一拍被消费、以及请求在途时发生的上述事件（合并到一次后续请求）。**不每帧调用 Lua**。场上存在待执行计划时不因新事件推进脚本状态。
- 拍点游标：过滤非法值并排序；每步先消费 `<= elapsedMs` 的拍点，保证请求看到 `next_beat_ms` 严格是未来未消费拍点；无未来拍点为 `nil`。无事件时 `nil` 等待不会忙轮询。存在显式 `config.scriptBeatPolicy` 时，每次请求前额外跳过早于 `elapsedMs + max(0, skipLeadMs) + POSITION_MIN_LEAD_MS` 的未消费拍点（与原生整拍跳过一致），`next_beat_ms` 为最早可排拍点；本地自定义脚本未设置该策略故不跳过。开局前 `buildSessionSetup` 已拒绝内置音乐脚本整轮（按 `beatStep` 抽样后）无可排拍点的配置并给出可操作文案；运行中曲尾拍点耗尽仍只是正常等待至结算，不报错。
- 宿主再次校验意图：有限数值、`at_ms∈[0,900000]`、`x/y∈[0,1]`；目标半径必须有限且 >0；按目标池选择属性（轮换/权重沿用宿主 RNG）。
- 频率与数量：脚本相邻计划至少间隔 `SCRIPT_MIN_SPAWN_GAP_MS = 16 ms`；单轮生成总数上限 `scriptMaxSpawns(durationMs)`（按 120 Hz 步进留余量，封顶 120 000）；配置 `placement.minDistancePx > 0` 时校验与存活靶的最小间距。违反以上约束视为非法输出/超限，触发回退。`sticky`/`time` 存活达到 `SCRIPT_MAX_TARGETS = 64`（与运行时 `LUA_LIMITS.maxTargets` 一致）时明确抑制后续脚本生成，不驱逐既有靶、不记错误、不再请求脚本；命中或到期释放槽位后恢复请求。上下文最多携带 64 个靶点（`buildScriptContext` 截断保护），不会向 Worker 发送超过上限的快照。
- 存活策略（与迁移前的音乐模式对齐）：脚本模式存在 `spawner.timing.lifetime` 时，`sticky` 不按时间到期也不因新靶驱逐（留到命中/结束截断）；`count` 不按时间到期，新靶使存活数达到 `limit`（缺省取钳制后的 `maxAlive`）时 FIFO 替换最旧（endReason 3、计漏球）；`time` 在 `bornAtMs + (lifetime.ms ?? targets[].lifetimeMs)` 到期（endReason 2、计漏球），不因数量驱逐。无 `timing.lifetime`（非音乐脚本）时按 `targets[].lifetimeMs` 到期，并在存活数达到 `maxAlive`（钳制 1–64）时替换最旧（endReason 3）。
- 合拍元数据：仅当 `config.rhythm` 存在且（`config.scriptParams.leadMs` 为有限数值——内置脚本显式跟拍——或 `timing.mode === "music"` 且 `config.scriptBeats` 非空）时，把该次请求的 `ctx.nextBeatMs` 随在途请求与待执行计划携带到目标 `beatMs`；命中时既有逻辑计算 `Hit.beatOffsetMs`，`buildRound`/`beatStats` 得到真实合拍率与偏差中位数。无 `leadMs` 的普通背景音乐位置脚本不写 `beatMs`/`beatOffsetMs`（即使传入 `rhythm`/`scriptBeats`），避免虚假合拍统计。`buildSessionSetup` 以 `input.beats` 为唯一音乐拍点来源：音乐模式下内置脚本按 `beatStep` 抽样写入 `config.scriptBeats`（本地脚本读原始拍点），非音乐可听本地脚本同样读取该数组；会话对普通 BGM 已做防护。
- 迟到策略：响应到达时 `at_ms < elapsed` 不补发。若场上无靶且无未来拍点，没有事件会再唤醒脚本：立即重试最多 `SCRIPT_MAX_LATE_RETRIES = 2` 次（共 3 次调用），仍持续迟到则记 `spawnerError`（含“持续迟到”提示）并回退均匀生成；有其他靶或未来拍点时直接等待下一事件。已排程计划被主线程卡顿拖过 `SCRIPT_PLAN_LATE_MS = 50 ms` 时丢弃不补发并请求下一个意图。
- 回退（初始化错误、运行错误、超限、非法输出、持续迟到、重开重建失败）：统一走“内置均匀生成”——保留 `spawner.placement.region` 与 `minDistancePx`，强制 `uniform` 位置，按 `afterHit` 命中补位（`timing.delayMs/jitterMs`、`maxAlive` 沿用并夹取），目标池与生命周期沿用 `spawner.targets`；记一次 `spawnerError` 并调用 `onScriptError`。脚本模式构造阶段忽略 `timing.mode`/`placement.strategy` 的旧校验（允许 `manual`/`script` 占位）；非脚本路径保持原有严格校验与行为不变。
- 日志：脚本生成/回退生成都走既有 `spawnTarget`/事件记录；到期与截断继续区分 endReason 2/4；脚本目标生命周期按上述存活策略（有 `timing.lifetime` 优先，否则用 `targets[].lifetimeMs`/`countsAsMiss`），保持 V2 编码/解码与截断约束。

## 5. 内置位置脚本（M25）

- DRY：共享定位与定时实现在 `src/game/lua/position-common.ts`；`public/scripts/{uniform,center,circle,x,y,distance}.lua` 只保存各策略正文（`next_spawn` 调用 `position_spawn(id, ctx)`）。必须通过 `composePositionScript` / `loadBundledPositionScript` / `startBundledPositionScriptRunner` 拼接后加载；单独取正文不会运行。`scriptHash` 为拼接后完整源码的 SHA-256。
- 固定同源路径 `/scripts/<id>.lua`，不使用任意 URL；`isPositionScriptId` 严格匹配裸 ID（`uniform` 等），`normalizePositionScriptId` 仅把精确的 `<id>.lua` 归一化，拒绝路径/大写/其它名字；非法 ID 在 fetch 前拒绝。
- 参数（唯一文档化形状，旧别名字段不再支持）：
  - 位置：`region{cx,cy,w,h}`（归一化，默认 {0.5,0.5,1,1}）、`minDistancePx`（默认 0）、`radiusPx`（circle，默认 120）、`thresholdPx`（x/y/distance，默认 200）。`positionScriptParams(placement)` 从 `SpawnerConfig.placement` 生成该形状（x/y/distance 取对应阈值，circle 取 `circleRadiusPx`，其它策略用默认）。
  - 共享默认合并：`POSITION_PARAM_DEFAULTS` 对内置裸 ID 自动作为 `paramDefaults` 与 `params` 在 Worker 内深合并（supplied 覆盖 defaults，`region` 深合并）；其它脚本默认不注入。调用方也可显式传 `paramDefaults`（如 `positionScriptParams` 结果）。
  - 定时（可选，放在 `params`）：`leadMs`、`intervalMs`、`delayMs`。
- 定时规则（修复后明确模式，不再按场上状态或未选定模式误判）：
  1. **跟拍模式**：仅当 `params.leadMs` 存在（含 0）时启用；`next_beat_ms == nil` → 返回 `nil`；否则 `at = next_beat_ms - max(0, leadMs)`，若 `< time_ms + 32` 返回 `nil`（异步 Worker 需要正提前量），不退回间隔/延迟。宿主已为内置跟拍脚本按 `scriptBeatPolicy` 预先跳过已来不及的拍（`leadMs` 大于拍间距时仍推进到最早可排拍点；开局前已拒绝整轮无可排拍点）；自定义脚本若自行按更小提前量取 `next_beat_ms` 判断晚于 `time_ms + 32` 则返回 `nil`。
  2. **固定间隔**：否则若 `params.intervalMs` 存在（含 0），返回 `time_ms + max(intervalMs, 32)`；即使场上有靶也按间隔生成（由宿主限制数量/maxAlive）。
  3. **默认 afterHit**：否则若 `#ctx.targets > 0` 返回 `nil` 等命中/到期；空地时返回 `time_ms + max(max(0, delayMs), 32)`。普通背景音乐存在 `next_beat_ms` 但未显式给 `leadMs` 时不会误入跟拍。
- 位置算法与 `src/app/spawn.ts` 对齐：`region` 转 CSS px 并与画布求交；`uniform` 区域采样；`circle` 以区域中心为圆心，半径受区域半宽/半高收窄；`x/y` 在 `[prev±t]∩region` 可行区间采样；`distance` 欧氏阈值，不可行时回落到区域内离上一靶最近点；`minDistancePx` 最多 32 次尝试后放宽；`center` 固定画布中心；`ctx.random()` 消耗顺序与宿主 `mulberry32` 一致。
- 测试以相同输入与种子逐次对照 `pickSpawnPosition`（含区域裁剪、圆心/半径收窄、轴阈值 0、区域外上一靶、distance 不可行回落、minDistance 32 次回退），并在显式固定间隔参数下验证位置约束。

## 6. 验证入口

- `tests/game/lua.test.ts`：沙箱正常/错误/预算/内存/隔离/只读、Worker 协议/超时/过期/并发/释放。
- `tests/game/lua-position.test.ts`：六个内置位置脚本与 `pickSpawnPosition` 约束对照、参数合并、旧别名拒绝、四种定时语义、固定路径加载与 ID 校验。
- `tests/app/script-session.test.ts`：单计划/事件触发/无轮询、拍点、到期/命中、maxAlive、64 目标上限、暂停、迟到有界重试与回退、过期 runId、初始化/运行/非法输出/超频/最小间距回退、重启释放、日志 `scriptId`/`scriptHash`/`scriptParams` 快照、真实 Lua 运行器正常/失败、合拍元数据、sticky/count/time 存活策略、命中动效仅保留最近 8 个。
- `tests/app/session.test.ts`：普通 afterHit/interval/music 路径与 V2 日志不受脚本模式影响。
- `tests/server/http.test.ts`：隔离 `--production --test-library` 下的 `.lua`/`.wasm`/`.txt` MIME 与 404/链接拒绝，以及既有 Host/Origin/路径守卫。
- 发布前门禁：`tsc`（主/服务）、边界脚本、上述测试、`vite build` 产物包含独立 `assets/glue-*.wasm`、自包含 Worker、`assets/lua-*.js`、`scripts/*.lua` 与 `licenses/*.txt`。历史验收数据与浏览器实测记录只保留在 roadmap。

## 7. 限制与已知事项

- Lua 内存上限约束的是 Lua 分配器堆；Worker/wasm 线性内存仍由浏览器管理（wasmoon 模块初始内存 16 MiB），宿主侧源码/参数/上下文另有字节上限；超时/错误/结束时主线程终止 Worker 释放全部内存。
- 脚本没有 `pcall`/`xpcall`/`setmetatable`/`rawset`/`load`/`collectgarbage` 等；这是为不可吞掉预算/内存错误与无终结器死循环做的有意裁剪。
- 指令 hook 不抢占 C 库函数内部的长时间计算；依赖主线程墙钟超时终止 Worker（该路径返回 `timeout`，Runner 不可复用，需新建）。
- 浏览器需要 WebCrypto（SHA-256）、module Worker 与 WebAssembly；本地 `localhost` 或 HTTPS 环境满足。源码过大被拒时 `scriptHash` 为空串。
- wasmoon 依赖包内含未执行的 Node 分支与未使用的 unpkg 备用字符串，构建会有 externalized 警告；运行时始终传本地 wasm 位置，不得将 wasm 位置覆盖为远程 URL。后续如升级/替换依赖，保留同一沙箱与测试门禁。
- 会话 `restart()` 对脚本轮次释放旧 Runner，经 `recreateScript` 为新局创建同一脚本的新 Runner，保留脚本参数与 `scriptBeatPolicy` 等调度策略并继续脚本出靶；仅重建失败（未提供重建器、抛错/返回错误、`scriptId`/`scriptHash` 不一致）时回退内置均匀生成并记 `spawnerError`。非脚本轮次按原排程正常重开。
- 发行许可声明文件随 `dist/licenses/` 提供；若未来替换/升级 wasmoon 或 Lua 版本，需同步更新 `public/licenses/` 文本与本文记录。
- 脚本参数仅支持文档化键（位置四字段 + 可选 `leadMs`/`intervalMs`/`delayMs`）；配置组装层应把旧设置映射为这些键，不再依赖旧字段别名。
- 渲染帧构建只遍历最近 8 个命中生成动效（不随累计命中数增长）；结算时一次性复制命中数组，不参与逐帧渲染。
