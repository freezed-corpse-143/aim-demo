/**
 * 内置位置脚本共享实现（Lua，拼接在各策略脚本正文之前）。
 * 约束与 src/app/spawn.ts 保持一致：区域∩画布、minDistancePx 最多 32 次尝试、
 * circle 以区域中心为圆心且半径受区域半宽/半高限制、x/y 在可行区间直接采样、
 * distance 约束不可行时回落到区域内离上一靶最近点。
 * 只读取文档化参数：region / minDistancePx / radiusPx / thresholdPx /
 * intervalMs / delayMs / leadMs。不提供旧别名。
 */

export const POSITION_COMMON_SOURCE = String.raw`
-- 共享位置脚本实现；由 src/game/lua/position.ts 与策略正文拼接成一个 Lua chunk。
local MIN_LEAD_MS = 32
local MAX_ATTEMPTS = 32

local function clamp(value, lo, hi)
  if value < lo then return lo end
  if value > hi then return hi end
  return value
end

local function number_or(value, fallback)
  if type(value) == "number" then return value end
  return fallback
end

local function rect_of(ctx)
  local params = ctx.params
  local region = params.region
  local cx, cy, w, h = 0.5, 0.5, 1, 1
  if type(region) == "table" then
    cx = number_or(region.cx, cx)
    cy = number_or(region.cy, cy)
    w = number_or(region.w, w)
    h = number_or(region.h, h)
  end
  local W, H = ctx.width, ctx.height
  local left = clamp((cx - w / 2) * W, 0, W)
  local right = clamp((cx + w / 2) * W, 0, W)
  local top = clamp((cy - h / 2) * H, 0, H)
  local bottom = clamp((cy + h / 2) * H, 0, H)
  if right < left then right = left end
  if bottom < top then bottom = top end
  return { left = left, top = top, right = right, bottom = bottom, width = right - left, height = bottom - top }
end

local function clear_of_alive(ctx, x, y, minSq)
  if minSq <= 0 then return true end
  local targets = ctx.targets
  local W, H = ctx.width, ctx.height
  for i = 1, #targets do
    local target = targets[i]
    local dx = target.x * W - x
    local dy = target.y * H - y
    if dx * dx + dy * dy < minSq then return false end
  end
  return true
end

local function plan_at(ctx)
  local params = ctx.params
  local now = ctx.time_ms
  -- 跟拍模式仅在显式给出 leadMs（含 0）时启用；没有下一拍就等待，不退化成按拍/按时循环。
  if params.leadMs ~= nil then
    if type(params.leadMs) ~= "number" then return nil end
    local beat = ctx.next_beat_ms
    if beat == nil then return nil end
    local lead = math.max(0, params.leadMs)
    local at = beat - lead
    if at < now + MIN_LEAD_MS then return nil end
    return at
  end
  -- 固定间隔仅在显式给出 intervalMs 时启用：即使场上有靶也按间隔生成（由宿主限制数量）。
  if params.intervalMs ~= nil then
    if type(params.intervalMs) ~= "number" then return nil end
    return now + math.max(params.intervalMs, MIN_LEAD_MS)
  end
  -- 默认 afterHit：场上有靶就返回 nil 等命中/到期事件；仅在空缺时按 delayMs（至少 MIN_LEAD_MS）生成。
  if #ctx.targets > 0 then return nil end
  local delay = number_or(params.delayMs, 0)
  if delay < 0 then delay = 0 end
  return now + math.max(delay, MIN_LEAD_MS)
end

local function sample_uniform(ctx, rect, minSq)
  local x = rect.left + rect.width / 2
  local y = rect.top + rect.height / 2
  for _ = 1, MAX_ATTEMPTS do
    x = rect.left + ctx.random() * rect.width
    y = rect.top + ctx.random() * rect.height
    if clear_of_alive(ctx, x, y, minSq) then break end
  end
  return x, y
end

local function sample_circle(ctx, rect, radiusPx, minSq)
  local cx = (rect.left + rect.right) / 2
  local cy = (rect.top + rect.bottom) / 2
  local radius = math.min(math.max(0, radiusPx), rect.width / 2, rect.height / 2)
  local x, y = cx, cy
  for _ = 1, MAX_ATTEMPTS do
    local angle = ctx.random() * math.pi * 2
    local r = math.sqrt(ctx.random()) * radius
    x = clamp(cx + math.cos(angle) * r, rect.left, rect.right)
    y = clamp(cy + math.sin(angle) * r, rect.top, rect.bottom)
    if clear_of_alive(ctx, x, y, minSq) then break end
  end
  return x, y
end

local function previous_px(ctx)
  local previous = ctx.last_spawn
  if previous == nil then return nil, nil end
  return previous.x * ctx.width, previous.y * ctx.height
end

local function sample_axis(axis, ctx, rect, threshold, minSq)
  local xLo, xHi = rect.left, rect.right
  local yLo, yHi = rect.top, rect.bottom
  local px, py = previous_px(ctx)
  if px ~= nil then
    local t = math.max(0, threshold)
    if axis == "x" then
      xLo = math.max(rect.left, px - t)
      xHi = math.min(rect.right, px + t)
      if xLo > xHi then
        local fixed = clamp(px, rect.left, rect.right)
        xLo, xHi = fixed, fixed
      end
    else
      yLo = math.max(rect.top, py - t)
      yHi = math.min(rect.bottom, py + t)
      if yLo > yHi then
        local fixed = clamp(py, rect.top, rect.bottom)
        yLo, yHi = fixed, fixed
      end
    end
  end
  local x = (xLo + xHi) / 2
  local y = (yLo + yHi) / 2
  for _ = 1, MAX_ATTEMPTS do
    x = xLo + ctx.random() * (xHi - xLo)
    y = yLo + ctx.random() * (yHi - yLo)
    if clear_of_alive(ctx, x, y, minSq) then break end
  end
  return x, y
end

local function sample_distance(ctx, rect, threshold, minSq)
  local px, py = previous_px(ctx)
  if px == nil then return sample_uniform(ctx, rect, minSq) end
  local t = math.max(0, threshold)
  local tSq = t * t
  local x = rect.left + rect.width / 2
  local y = rect.top + rect.height / 2
  for _ = 1, MAX_ATTEMPTS do
    x = rect.left + ctx.random() * rect.width
    y = rect.top + ctx.random() * rect.height
    local dx, dy = x - px, y - py
    if dx * dx + dy * dy <= tSq and clear_of_alive(ctx, x, y, minSq) then break end
  end
  local dx, dy = x - px, y - py
  if dx * dx + dy * dy > tSq then
    x = clamp(px, rect.left, rect.right)
    y = clamp(py, rect.top, rect.bottom)
  end
  return x, y
end

local function position_spawn(strategy, ctx)
  local at = plan_at(ctx)
  if at == nil then return nil end
  local params = ctx.params
  local rect = rect_of(ctx)
  local minDistance = number_or(params.minDistancePx, 0)
  if minDistance < 0 then minDistance = 0 end
  local minSq = minDistance * minDistance
  local x, y
  if strategy == "center" then
    x, y = ctx.width / 2, ctx.height / 2
  elseif strategy == "uniform" then
    x, y = sample_uniform(ctx, rect, minSq)
  elseif strategy == "circle" then
    local radius = math.max(0, number_or(params.radiusPx, 120))
    x, y = sample_circle(ctx, rect, radius, minSq)
  else
    local threshold = math.max(0, number_or(params.thresholdPx, 200))
    if strategy == "x" or strategy == "y" then
      x, y = sample_axis(strategy, ctx, rect, threshold, minSq)
    elseif strategy == "distance" then
      x, y = sample_distance(ctx, rect, threshold, minSq)
    else
      error("unknown position strategy: " .. tostring(strategy))
    end
  end
  return { at_ms = at, x = clamp(x / ctx.width, 0, 1), y = clamp(y / ctx.height, 0, 1) }
end
`;
