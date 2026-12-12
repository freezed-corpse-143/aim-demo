# Aim Demo

浏览器内的 FPS 点球瞄准训练器（原型阶段）。单模式：60 秒内点击随机靶点，记录命中率与反应时间，本地保存历史。

## 状态

- 已完成：需求/模型/选型文档、3 个风险 spike、七屏 UI、路由、配置系统（含跨标签页热更新）、靶点属性模型。
- 进行中：训练会话核心（生成器调度、命中判定、结算落库）。
- 未开始：Canvas 渲染、音频、行为日志、校准流程、统计聚合。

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
src/game/       固定步长循环、输入、采样
src/app/        用例编排（配置；会话待建）
src/ui/         七屏 VNode 工厂与路由
tests/          按区域可独立运行的单元测试
spikes/         一次性验证脚本（指针/音频/日志）
```

运行时零第三方依赖；测试依赖仅 `vitest`、`fake-indexeddb`。

## 文档

从 [`docs/README.md`](docs/README.md) 进入；流程与门禁见 [`docs/工程规范.md`](docs/工程规范.md)。
