# Agent 工作流

> 适用：本仓库的功能切片推进。目标、进度仍在 [`roadmap.md`](roadmap.md)；分层与门禁见 [`../工程规范.md`](../工程规范.md)。
> Agent 的真实定义（工具、模型、阻塞性）与通信原语见 [`agent-registry.md`](agent-registry.md)。

## 1. 结论：不要固定「开发 / 测试 / 审计」三班人

按角色常驻三个 Agent，在当前规模（<1k 行、单人维护）会带来三份重复上下文、三次读仓库、以及"测试 Agent 等实现 Agent"的空转。**按切片分配角色**更合适：

| 角色 | Agent | 何时存在 | 写权限 | 核心职责 |
|---|---|---|---|---|
| Orchestrator | 主会话 | 始终 | 只做集成提交 | 拆切片、写简报、合并、更新 roadmap、最终验收 |
| Implementer | `task` | 每个切片一个 | 自有文件可写 | 实现 + 同步单测 + 自检 |
| Verifier（验收测试） | `task`（新上下文） | 每个切片一个 | 只写 `tests/acceptance/**` | 按简报写独立验收用例，不改 `src` |
| Verifier（复核） | `reviewer` | 每个切片一个 | 只读 | 复跑、边界检查、PASS/FAIL + 证据 |
| Auditor | `reviewer`（+`security-reviewer`） | 里程碑边界 | 只读 | 文档/代码/规范/安全一致性 |
| Scout | `scout` | 按需 | 只读 | 陌生区域调研，压缩上下文 |

**测试不是独立 Agent 的默认职责**：实现者写自己模块的单测；Verifier 写的是**独立验收测试**，只依据简报与契约，不看实现者的推理过程。两者都缺，才算真验证。

## 2. 通信拓扑：星型 + DAG，不建网状

```mermaid
flowchart TD
  O["Orchestrator<br/>计划 · 简报 · 合并 · roadmap"]
  IA["Implementer A<br/>独立 checkout"]
  IB["Implementer B<br/>独立 checkout"]
  V["Verifier<br/>只读 + 验收测试"]
  AU["Auditor<br/>里程碑只读审计"]
  M[("master")]

  O -- "brief" --> IA
  O -- "brief" --> IB
  IA -- "commit + evidence" --> O
  IB -- "commit + evidence" --> O
  O -- "commit" --> V
  V -- "verdict + 复现" --> O
  O -- "milestone HEAD" --> AU
  AU -- "findings" --> O
  O -- "land" --> M
```

规则：

- **只有 Orchestrator 能合并**；worker 之间不直接改对方文件。
- Worker 不互相聊天。需要对方信息时，由 Orchestrator 转述或补进简报；确需直连时用一次阻塞 `ask`，并把结论回传 Orchestrator。
- 共享黑板只有三样：`git` 提交、`roadmap.md`、任务简报（`local://brief-<slice>.md`）。不靠聊天记录传递状态。
- 通信走真实原语：`task` 批量派活（`context` 放共享契约、`task` 放切片细节）→ `wait`/自动投递 → `agent://<name>` 读回执或发追问 → `history://<id>` 复盘。广播 `agent://all` 默认禁用。
- 并行上限 2 个 Implementer：本仓库的文件边界足够清楚（`game/`、`render/`、`audio/`、`app/`），再多就会在 `types.ts` 与 `main.ts` 上撞车。

## 3. 切片与文件所有权

先定契约（`model/types.ts`），再并行；每个切片独占文件集：

| 切片 | 拥有文件 | 依赖 |
|---|---|---|
| S1 会话核心 | `app/session.ts`、`app/training.ts`、`tests/app/*` | 契约 + store |
| S2 渲染器 | `render/*`、`tests/render/*` | 契约（只读 types） |
| S3 输入接线 | `game/input.ts`、`tests/game/*` | S1 的状态接口 |
| S4 音频 | `audio/*`、`tests/audio/*` | 契约 |
| S5 日志 | `game/log.ts`、`store/idb` 增量 | S1 |

同一提交只能有一个写者；`main.ts` 与 `types.ts` 由 Orchestrator 独占，切片需要改动时提 issue 而不是直接改。

## 4. 三份产物契约

**简报（Orchestrator → Implementer）**，必须自包含：

```text
# 目标 / 非目标
# 拥有文件（禁止越界）
# 接口与约束（引用 types.ts 的具体类型）
# 验收条件（可执行：命令、输入、期望输出）
# 必须覆盖的边界（>2 个）
# 完成时返回什么（commit、跑了什么、风险）
```

**回执（Implementer → Orchestrator）**：

```text
commit sha · 改动文件 · 实际运行的命令与输出摘要 · 未覆盖项 · 已知风险
```

**裁决（Verifier → Orchestrator）**：`PASS | FAIL` + 证据（命令与结果）+ 失败项的最小复现 + 需要的修正（不改代码）。

Auditor 输出：按严重度排序的发现，每条带 `file:line` 与规范条款；不给"建议重构"这类无验收标准的条目。

## 5. 门禁与流转

| 门 | 谁 | 通过条件 |
|---|---|---|
| G0 | Orchestrator | 简报含验收条件与文件边界；契约已存在 |
| G1 | Implementer | `tsc` 0 错；本区域测试通过；自检清单完成 |
| G2 | Verifier（`task` 写用例 + `reviewer` 复核） | 独立复跑通过；简报中点名的边界逐条执行；无"测试只回声实现" |
| G3 | Orchestrator | 全量 `vitest` + 受影响区域浏览器实跑（UI）+ 合并 |
| G4 | Auditor | 里程碑处：文档↔代码一致、无越界依赖、无未声明的不变量 |

G2 失败 → 回 Implementer 同一切片修正，重新交 G2；连续两次失败 → Orchestrator 收窄范围重写简报，不叠加补丁。

## 6. 角色分配（本仓库）

| 工作 | 分配 | 备注 |
|---|---|---|
| 拆切片、写简报、合并、roadmap | 主会话 | 唯一写 roadmap 的人 |
| 实现 + 单测 | `task` | 每个切片一个新上下文；只改拥有文件 |
| 独立验收测试 | `task`（Verifier） | 只写 `tests/acceptance/**`，不看实现过程 |
| 复核与裁决 | `reviewer` | 只读；可跑 `tsc`/`vitest`；不改代码 |
| 安全抽查 | `security-reviewer` | 存储、导入、脚本沙箱相关切片追加 |
| 陌生区域调研 | `scout` | 已知文件直接读，不派 scout |
| 里程碑审计 | `reviewer`（+`security-reviewer`） | 在 HEAD/tag 上只读 |

不引入「测试 Agent 常驻」。Verifier 与 Implementer 使用**不同上下文**，且 Verifier 只拿到简报 + commit，不拿实现过程。

## 7. 失败模式与对策

| 失败模式 | 对策 |
|---|---|
| 两个 Agent 改同一文件 | 文件所有权表 + Orchestrator 独占 `main.ts`/`types.ts` |
| "完成"但无证据 | 回执必须带命令与输出；G3 复跑全量 |
| 测试只断言实现细节 | Verifier 只按公开契约写；禁止快照与私有状态断言 |
| 文档与代码漂移 | G4 审计；行为变化与文档同提交 |
| 并行过度导致冲突 | 并行上限 2；冲突即回退到串行 |
| 长任务失联 | 超过 10 分钟无进展时 Orchestrator 收简报重派；不空等 |

## 8. 与 roadmap 的关系

- 切片来自 roadmap 的里程碑；每个切片对应一条 roadmap 证据。
- Orchestrator 合并后**立即**更新 roadmap 的状态、证据、下一步；worker 不写 roadmap。
- 里程碑完成才做 G4 审计；审计发现进入下一里程碑的切片，不临时插队。

## 9. 下一批切片的建议分配

以 M9b/M10 为例：

1. Orchestrator：先把 `SessionState`、`SessionEvents`、`Renderer` 接口写进 `types.ts`，冻结契约。
2. 并行：S1 会话核心（Implementer A）与 S2 渲染器（Implementer B）。
3. 串行：G2 各自由 Verifier 独立验收 → G3 合并 → S3 输入接线（依赖 S1 状态接口）。
4. S4 音频可与 S3 并行；S5 日志在 S1 合并后开始。
