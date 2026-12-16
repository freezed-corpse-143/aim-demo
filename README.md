# Aim Demo

浏览器内的 FPS 点球瞄准训练器（原型阶段）。单模式：点击随机靶点，记录命中率、反应时间、轨迹与多靶过程，本地保存历史。

## 状态

- 已完成：文档与选型、风险 spike、八屏 UI（含校准）、路由、配置热更新、靶点属性模型、训练会话与结算落库、Canvas 准星/目标渲染、命中动效与音效总线、360° 校准、命中音导入、M18 本机音乐库（入库、去重、读取、删除与离线降级）。
- 2026-12 核心收敛：M21 命中音频自动路由（有音乐短时增强、无音乐命中音）与结算可靠性；M22 RoundLog V2 编解码/全靶点生命周期/微秒采样与行为日志 ZIP 导出；M23 配置 v2 与共享草稿、正交时长/轮数/音乐循环；M24 可选 Lua 出靶脚本（内置六脚本 + 用户明确同意的本地 `.lua`，默认路径不加载运行时，失败回退并显示错误）；M25 设置导航精简与位置策略迁移为内置脚本。
- 进行中：M24/M25 细节验收、统计与历史聚合、外部数据分析工具留在仓库外。
- 未开始：语音包、内嵌脚本 IDE、内嵌模型训练、多设备同步。

目标与证据见 [`docs/development/roadmap.md`](docs/development/roadmap.md)。

## 设置导航（当前实现）

设置页左侧主导航只有三项：**基础 / 配置文件 / 训练脚本**；其余 **外观 / 背景与音乐 / 出靶与靶点 / 音效 / 数据与关于** 收在「更多设置」展开区（进入次要分区时自动展开并在标题显示当前分区）。基础区只放高频项：训练预设、出靶脚本、轮长/单局时长、靶点半径、灵敏度、准星预设、背景音乐选择、命中反馈音量；轮数/无限轮、音乐循环、原始输入与校准收在「更多基础设置」。命中增强参数 `feedback.boostDb`/`feedback.boostMs` 在「配置文件」JSON 中调整。

配置文件使用 v2 JSON（`training/spawn/target/input/crosshair/music/feedback/logging`，含可选的模式/区域/时序字段），基础表单与 JSON 编辑器共用同一草稿。导入先在配置区预览，点击「应用配置」才校验并写入；失败按字段路径报错且不覆盖已保存设置；旧 v0 `settings/training` 配置仍可导入预览并自动迁移。本地 Lua 源码仅在用户选择文件并明确同意后单独保存在本机，不进入导出配置或日志；导入配置不会自动运行本地脚本。

## 快速开始

运行要求：Node.js ≥ 22.18（`package.json` 的 `engines`）；`node server/launch.ts` 直接执行 TypeScript，依赖 Node 原生类型剥离，无需先构建。

```bash
bun install
node server/launch.ts                  # http://localhost:5173/（页面 + 本机曲库）
node server/launch.ts --port 5174      # 换端口；被占用时报错，不自动改端口
node server/launch.ts --production     # 供已构建的 dist
./node_modules/.bin/vite --port 5199   # 只开页面，曲库显示离线
./node_modules/.bin/vitest run          # 全量测试
./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/tsc --noEmit -p server/tsconfig.json
```

`bunx` 不在 PATH，命令统一走 `./node_modules/.bin/*`。曲库默认目录为 `%LOCALAPPDATA%\AimDemo\music`；验音工具用 `node server/trust-media.ts <ffmpeg> <ffprobe>` 显式信任本机绝对路径（写入被忽略的 `server/.tmp-media/tools.json`），发行包则使用同目录固定二进制与清单。

本机音乐库支持 MP3、WAV、OGG、M4A（单曲最多 64 MiB、最长 15 分钟；M4A 仅接受单一 AAC 音轨，真实视频流、多音轨与非 AAC 编码被拒绝）。

## 目录

```text
docs/           需求、设计、架构、计划与工程规范
src/model/      领域模型与纯计算
src/store/      localStorage / IndexedDB 持久化
src/game/       固定步长循环、Pointer Lock 输入、采样；lua/ 为可选脚本沙箱与 Worker 桥
src/render/     Canvas 2D 渲染、准星与命中特效
src/audio/      音频总线、限流、导入管线
src/app/        用例编排（会话/结算/配置 v2/日志导出/校准/脚本参数）
src/ui/         八屏 VNode 工厂与路由
public/scripts/ 六个内置位置脚本
server/         本机曲库：启停、同源 API、验音与安全存储
tests/          按区域可独立运行的单元测试（含 audio、server）
spikes/         一次性验证脚本（指针/音频/日志）
```

普通训练路径不加载 Lua 运行时；仅在用户显式选择脚本时动态加载可选脚本 Worker（wasmoon）。其余运行时无第三方依赖；测试依赖仅 `vitest`、`fake-indexeddb`。

## 文档

从 [`docs/README.md`](docs/README.md) 进入；流程与门禁见 [`docs/工程规范.md`](docs/工程规范.md)。
