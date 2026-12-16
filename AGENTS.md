# aim-demo 仓库规则

## 唯一进度来源

- [`docs/development/roadmap.md`](docs/development/roadmap.md) 是目标、状态与证据的**唯一事实来源**。开工前先读它的「当前焦点」和「下一步」。
- 流程、分层、测试与门禁规则见 [`docs/工程规范.md`](docs/工程规范.md)；文档目录见 [`docs/README.md`](docs/README.md)。
- 多 Agent 协作按 [`docs/development/agent-workflow.md`](docs/development/agent-workflow.md)：按切片配角色，不常驻开发/测试/审计三班人；只有 Orchestrator 合并与写 roadmap。
- 每次改动完成、每次提交前，更新 roadmap 的：里程碑状态、证据、下一步。
- 不要新建 `TODO.md`、`progress.md`、`plan.md`；需要记录就改 roadmap 的变更记录。

## 完成定义（DoD）

1. `./node_modules/.bin/tsc --noEmit` 与服务 `./node_modules/.bin/tsc --noEmit -p server/tsconfig.json` 均退出 0。
2. 受影响区域的 `./node_modules/.bin/vitest run tests/<area>` 全通过；提交前跑一次全量。
3. UI 改动必须有浏览器实跑证据（Vite dev + 真实点击/按键），写进 roadmap 的证据表。
4. 代码与文档冲突时，同步改另一边；不允许两套口径并存。
5. `bunx` 不在 PATH，统一用 `./node_modules/.bin/*`。

## 模块边界

- 模块间只通过 `src/model/types.ts` 耦合；新增共享类型先改 `types.ts`。
- `src/store/music-library.ts` 是唯一经 `/api/music` 访问曲库的入口；`server/` 只复用 `src/model/types.ts` 与纯校验，不导入浏览器代码。
- `model/**` 纯函数；`store/**` 注入 `StorageLike` / `IDBFactory`（曲库注入 `fetch`）；`game/**` 注入 `Clock`；`ui/screens/**` 返回 `VNode`，不碰 DOM。`server/**` 只碰 Node 内置模块。
- 默认训练路径零第三方运行时依赖；浏览器唯一可选例外为 M24 按需加载到专用 Worker 的受限 Lua 解释器，须满足 `docs/architecture/training-core.md` §3 和技术选型门禁。测试框架仍仅 `vitest` 与 `fake-indexeddb`。唯一服务例外为 M18 本机音乐库，见下。

## 命令

```bash
bun install
node server/launch.ts                       # 页面 + 本机曲库（默认 5173）
node server/launch.ts --port 5174           # 指定端口；占用即报错
./node_modules/.bin/vite --port 5199        # 只开页面，曲库离线降级
./node_modules/.bin/vitest run              # 全量测试（含 tests/server）
./node_modules/.bin/vitest run tests/model  # 单区域
./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/tsc --noEmit -p server/tsconfig.json
codegraph init                              # 更新代码索引
```

## 已锁定的技术决策

见 [`docs/architecture/tech-stack.md`](docs/architecture/tech-stack.md)：Vite + TypeScript + Canvas 2D + 原生 DOM + Web Audio + IndexedDB + Worker；不引入 UI 框架、引擎或通用服务端。

M18 仅允许 `server/` 按[工程规范](docs/工程规范.md)和[技术选型 §1.1](docs/architecture/tech-stack.md)提供本机曲库。仅监听 `127.0.0.1`，随应用启停，不常驻；只保存主动提交的背景音乐、元数据及拍谱，不接管设置、成绩、其他素材或游戏逻辑。服务变更须独立类型检查、隔离临时库测试；测试禁止访问真实曲库。
