-- 内置位置脚本 center（画布中心固定）。
-- 共享实现位于 src/game/lua/position-common.ts，由 position.ts 拼接后加载；请勿单独执行本文件。
function next_spawn(ctx)
  return position_spawn("center", ctx)
end
