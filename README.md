# Aim Demo

浏览器内的 FPS 点球瞄准训练器（原型阶段）。单模式：60 秒内点击随机靶点，记录命中率与反应时间，本地保存历史。

## 状态

- 已完成：文档与选型、风险 spike、八屏 UI（含校准）、路由、配置热更新、靶点属性模型、训练会话与结算落库、Canvas 准星/目标渲染、命中动效与音效总线、行为日志、360° 校准、命中音导入。
- 进行中：M10 剩余动效（误差张开、轨迹、burst）、统计聚合与筛选。
- 未开始：语音包、准星编辑器、CI/E2E 脚本。

目标与证据见 [`docs/development/roadmap.md`](docs/development/roadmap.md)。

## 快速开始

```bash
bun install
./node_modules/.bin/vite --port 5174   # http://127.0.0.1:5174
./node_modules/.bin/vitest run          # 全量测试
./node_modules/.bin/tsc --noEmit        # 类型检查
```

`bunx` 不在 PATH，命令统一走 `./node_modules/.bin/*`。

## 目录

```text
docs/           需求、设计、架构、计划与工程规范
src/model/      领域模型与纯计算
src/store/      localStorage / IndexedDB 持久化
src/game/       固定步长循环、Pointer Lock 输入、采样
src/render/     Canvas 2D 渲染、准星与命中特效
src/audio/      音频总线、限流、导入管线
src/app/        用例编排（会话/结算/配置/日志/校准）
src/ui/         八屏 VNode 工厂与路由
tests/          按区域可独立运行的单元测试（含 audio）
spikes/         一次性验证脚本（指针/音频/日志）
```

运行时零第三方依赖；测试依赖仅 `vitest`、`fake-indexeddb`。

## 文档

从 [`docs/README.md`](docs/README.md) 进入；流程与门禁见 [`docs/工程规范.md`](docs/工程规范.md)。
