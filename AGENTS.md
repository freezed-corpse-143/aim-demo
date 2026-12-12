# aim-demo 仓库规则

## 唯一进度来源

- [`docs/development/roadmap.md`](docs/development/roadmap.md) 是目标、状态与证据的**唯一事实来源**。开工前先读它的「当前焦点」和「下一步」。
- 流程、分层、测试与门禁规则见 [`docs/工程规范.md`](docs/工程规范.md)；文档目录见 [`docs/README.md`](docs/README.md)。
- 多 Agent 协作按 [`docs/development/agent-workflow.md`](docs/development/agent-workflow.md)：按切片配角色，不常驻开发/测试/审计三班人；只有 Orchestrator 合并与写 roadmap。
- 每次改动完成、每次提交前，更新 roadmap 的：里程碑状态、证据、下一步。
- 不要新建 `TODO.md`、`progress.md`、`plan.md`；需要记录就改 roadmap 的变更记录。

## 完成定义（DoD）

1. `./node_modules/.bin/tsc --noEmit` 退出 0。
2. 受影响区域的 `./node_modules/.bin/vitest run tests/<area>` 全通过；提交前跑一次全量。
3. UI 改动必须有浏览器实跑证据（Vite dev + 真实点击/按键），写进 roadmap 的证据表。
4. 代码与文档冲突时，同步改另一边；不允许两套口径并存。
5. `bunx` 不在 PATH，统一用 `./node_modules/.bin/*`。

## 模块边界

- 模块间只通过 `src/model/types.ts` 耦合；新增共享类型先改 `types.ts`。
- `model/**` 纯函数；`store/**` 注入 `StorageLike` / `IDBFactory`；`game/**` 注入 `Clock`；`ui/screens/**` 返回 `VNode`，不碰 DOM。
- 运行时零第三方依赖；测试依赖仅 `vitest` 与 `fake-indexeddb`。

## 命令

```bash
bun install
./node_modules/.bin/vite --port 5174        # 开发服务器
./node_modules/.bin/vitest run              # 全量测试
./node_modules/.bin/vitest run tests/model  # 单区域
./node_modules/.bin/tsc --noEmit            # 类型检查
codegraph init                              # 更新代码索引
```

## 已锁定的技术决策

见 [`docs/architecture/tech-stack.md`](docs/architecture/tech-stack.md)：Vite + TypeScript + Canvas 2D + 原生 DOM + Web Audio + IndexedDB + Worker；不引入 UI 框架、引擎或服务端。
