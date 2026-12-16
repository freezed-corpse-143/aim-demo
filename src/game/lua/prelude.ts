/**
 * 受信 Lua 前导代码：在用户脚本之前执行一次，返回内部调用闭包。
 * 它只使用受限内核被清理前的内建函数（rawset/setmetatable 等），并把它们捕获为局部
 * 上值；随后宿主从全局移除这些函数，用户脚本无法再取得它们。
 * 同时预置与 JS mulberry32(seed) 逐位一致的确定性随机数发生器，经只读 ctx.random 暴露。
 */

export const LUA_PRELUDE = String.raw`
local seed = ...

local type = type
local error = error
local setmetatable = setmetatable
local rawget = rawget
local rawset = rawset
local next = next

local M = 0xFFFFFFFF
local a = seed & M

local function random()
  a = (a + 0x6D2B79F5) & M
  local t = a
  t = ((t ~ (t >> 15)) * (t | 1)) & M
  t = (t ~ ((t + (((t ~ (t >> 7)) * (t | 61)) & M)) & M)) & M
  return ((t ~ (t >> 14)) & M) / 4294967296
end

local function readonly(raw)
  local cache = {}
  local make
  local function wrap(v)
    if type(v) == "table" then return make(v) end
    return v
  end
  make = function(tbl)
    local cached = cache[tbl]
    if cached ~= nil then return cached end
    local proxy = {}
    cache[tbl] = proxy
    local function index(_, key)
      return wrap(rawget(tbl, key))
    end
    local function newindex()
      error("context is read-only", 2)
    end
    local function length()
      return #tbl
    end
    local function iter(_, k)
      local nk, nv = next(tbl, k)
      if nk == nil then return nil end
      return nk, wrap(nv)
    end
    setmetatable(proxy, {
      __index = index,
      __newindex = newindex,
      __len = length,
      __pairs = function() return iter, proxy, nil end,
      __metatable = "read-only context",
    })
    return proxy
  end
  return make(raw)
end

return function(fn, raw)
  rawset(raw, "random", random)
  return fn(readonly(raw))
end
`;
