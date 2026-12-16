-- 内置位置脚本 y（限制与上一生成靶的 Y 坐标变化）。
-- 共享实现位于 src/game/lua/position-common.ts，由 position.ts 拼接后加载；请勿单独执行本文件。
function next_spawn(ctx)
  return position_spawn("y", ctx)
end
