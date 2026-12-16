# 文档索引

按「做什么 → 长什么样 → 怎么实现 → 做到哪了」的顺序阅读。

| 目录 | 文档 | 内容 | 何时读 |
|---|---|---|---|
| 根 | [`工程规范.md`](工程规范.md) | 10 阶段流程、分层依赖、编码/测试/文档/门禁规范 | 动手前 |
| `requirements/` | [`index.md`](requirements/index.md) | 范围、屏幕、训练规则、指标口径、边界 | 明确需求与验收 |
| `design/` | [`prototype.md`](design/prototype.md) | 页面/组件清单、设计源文件、设计↔代码映射 | 改 UI 前 |
| `architecture/` | [`data-model.md`](architecture/data-model.md) | 持久化实体、存储布局、不变量 | 改数据/落库 |
| | [`training-core.md`](architecture/training-core.md) | 已批准的核心边界、配置 v2、Lua API、RoundLog V2 二进制契约 | 扩展玩法、设置与分析前 |
| | [`runtime-model.md`](architecture/runtime-model.md) | 准星、输入映射、动效、生成、音频、日志 | 改运行时 |
| | [`music-integration.md`](architecture/music-integration.md) | M18 二期接入设计：现状、上传选曲、播放、分析、出靶、验收 | 音乐库与训练联调前 |
| | [`tech-stack.md`](architecture/tech-stack.md) | 选型决策、目录、性能预算、spike 结果 | 引入依赖/排性能 |
| | [`desktop-app.md`](architecture/desktop-app.md) | 桌面外壳选型：Electron/Tauri/原生对比、技术栈清单、迁移门禁 | 做 Windows 独立 app 前 |
| | [`rust-app-plan.md`](architecture/rust-app-plan.md) | Rust 组合学习路线：12 关里程碑、版本/API 漂移、本机实测环境、外部方案对照（§3.5） | 学写 Rust 桌面版前 |
| `development/` | [`roadmap.md`](development/roadmap.md) | 里程碑、当前焦点、证据、下一步 | **每次开工先读** |
| | [`agent-workflow.md`](development/agent-workflow.md) | 角色、通信拓扑、切片所有权、门禁 | 派活/并行前 |
| | [`agent-registry.md`](development/agent-registry.md) | 内置 Agent 的真实定义、角色映射、通信原语 | 派活/写简报前 |

## 事实来源

- 目标与进度：只有 `development/roadmap.md`。不要新建 `progress.md`、`TODO.md`。
- 需求冲突：以 `requirements/index.md` 为准；实现与文档不一致时同提交修正。
- 设计源：FigCraft 文件 + `design/prototype.md`；代码是实现的唯一真相。

## 更新规则

| 改动类型 | 必须更新 |
|---|---|
| 新功能/行为变化 | roadmap（状态、证据）+ 对应需求/模型文档 |
| UI 或交互变化 | `design/prototype.md` + roadmap 证据 |
| 数据结构/持久化 | `architecture/data-model.md` + 迁移与测试 |
| 流程/门禁变化 | `工程规范.md` + `AGENTS.md` |
| 每次提交前 | roadmap 的「下一步」与变更记录 |
