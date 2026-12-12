# Agent 注册表（oh-my-pi 内置定义）

> 事实来源：运行时注入的「Available Agents」清单与本地 `~/.omp/agent/agents/`。
> 用法约束见 [`agent-workflow.md`](agent-workflow.md)；本文件只登记**有哪些 Agent、能做什么、怎么找它**。

## 1. 本仓库使用的 Agent

| 名称 | 类型 | 模型角色 | 工具 | 写权限 | 阻塞 | 用途 |
|---|---|---|---|---|---|---|
| `task` | 通用子 Agent | `default`（未配置时用主模型） | 全部 | ✅ | 否 | 切片实现、独立验收测试、需要写文件的任何工作 |
| `scout` | 侦察 | `@smol` | read, find, grep, glob, ast_grep, web_search | ❌ | 否 | 陌生区域调研、压缩上下文；不读已知文件 |
| `reviewer` | 代码审查 | `@slow` | read, find, grep, glob, bash, lsp, web_search, ast_grep | ❌ | 否 | G2 复核、G4 里程碑审计；可跑测试但不可改代码 |
| `security-reviewer` | 安全审查 | 同主模型 | read, find, grep, glob, lsp, ast_grep | ❌ | 否 | 涉及输入解析、存储、导入文件时追加 |
| `sonic` | 机械执行 | `@smol` | 全部 | ✅ | 否 | 严格机械的批量改动/数据收集；不做设计判断 |

## 2. 本仓库不使用的内置 Agent

| 名称 | 原因 |
|---|---|
| `paper-review`、`methods-reviewer`、`experiments-reviewer`、`novelty-reviewer`、`related-work-reviewer`、`writing-reviewer` | 论文评审专用，与 FPS 训练器无关；其中前三者在清单中标为 BLOCKING，误用会阻塞会话 |

## 3. 角色 → Agent 映射

| 工作流角色 | 用哪个 Agent | 关键约束 |
|---|---|---|
| Orchestrator | 主会话（不是子 Agent） | 唯一能合并、能写 roadmap、能派活 |
| Implementer | `task` | 简报自包含；只改自己拥有的文件 |
| Verifier（写验收测试） | `task`（新上下文） | 只允许写 `tests/acceptance/**`；不得改 `src/**`；只看简报 + commit |
| Verifier（只复核） | `reviewer` | 只读；可执行测试命令；输出 PASS/FAIL + 证据 |
| Auditor | `reviewer`（必要时 + `security-reviewer`） | 只读；里程碑 HEAD；按规范条款逐条核对 |
| Scout | `scout` | 只读；返回压缩事实，不返回整文件 |

## 4. 通信原语（真实可用）

| 原语 | 行为 |
|---|---|
| 派活 | `task` 工具一次 `tasks[]` 批量启动；每个任务给 `name`（CamelCase ≤32）、`agent`、`task`、`solutionSpace` |
| 共享上下文 | 工具参数 `context`：接口契约、公共约束，只写一次 |
| 读结果 | `agent://<name>` 或 `agent://<id>`：状态 + 最新输出；未发布时给进度 |
| 发消息 | 写 `agent://<name>`，内容即为给该 Agent 的消息 |
| 等待 | `wait`：只等自己启动的任务；结果会自动投递，不要轮询 |
| 广播 | `agent://all`：默认禁止，仅在需要全员停手时使用 |
| 长任务 | 后台任务有 `proc://<id>`；查看状态/输出/终止 |
| 历史 | `history://<id>`：需要复盘某个 Agent 的完整轨迹时 |

命名与寻址：

- `name` 用于稳定寻址（跨压缩仍可 `agent://SessionCore`）；自动生成的 id 也可用。
- 嵌套 Agent 的地址为 `agent://<pid>/<id>`；本仓库不嵌套派活。

## 5. 派活模板（可直接复制）

```text
context（共享，一次）：
  契约：src/model/types.ts 中 SessionState / SessionEvents / Renderer（已冻结）
  规范：docs/工程规范.md §2 依赖方向；禁止改 main.ts / types.ts
  完成定义：tsc 0 错；tests/app 通过；回执含 commit 与命令输出

tasks[]：
  - name: SessionCore
    agent: task
    task: |
      # 目标
      实现 app/session.ts：idle→countdown→playing→paused→result
      # 拥有文件
      src/app/session.ts, src/app/training.ts, tests/app/session.test.ts
      # 验收
      ...（可执行断言）
      # 必须覆盖的边界
      ...（≥2）
    solutionSpace: one design: state machine in app/session.ts, contract fixed
```

## 6. 回执与裁决格式

Implementer 最终消息：

```text
commit: <sha>
files: <list>
ran: tsc --noEmit → 0; vitest tests/app → 12 passed
uncovered: <items>
risks: <items>
```

Verifier（`reviewer`）：

```text
verdict: PASS | FAIL
evidence: <命令 + 结果>
failures: <最小复现，不改代码>
```

Both-orchestrator: 裁决、roadmap 更新只在主会话发生。
