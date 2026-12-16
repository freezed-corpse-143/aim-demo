-- 内置位置脚本 circle（生成区域中心圆内均匀采样；半径受区域半宽/半高收窄）。
-- 共享实现位于 src/game/lua/position-common.ts，由 position.ts 拼接后加载；请勿单独执行本文件。
function next_spawn(ctx)
  return position_spawn("circle", ctx)
end
