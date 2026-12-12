/** Hash 路由：`#/home` … `#/settings`。解析与订阅都通过注入的 deps，node 环境可测。 */

export const ROUTES = [
  "home",
  "setup",
  "playing",
  "paused",
  "result",
  "stats",
  "settings",
  "calibration",
] as const;

export type RouteId = (typeof ROUTES)[number];

export function isRouteId(value: string): value is RouteId {
  return (ROUTES as readonly string[]).includes(value);
}

/** 接受 `#/setup`、`#setup`、`setup`、`/setup`；`#/` 为首页，未知返回 null。 */
export function parseRoute(hash: string): RouteId | null {
  if (hash === "#/") return "home";
  const raw = hash.replace(/^#/, "").replace(/^\/+/, "").replace(/\/+$/, "").trim();
  return isRouteId(raw) ? raw : null;
}

export interface RouterDeps {
  read(): string;
  write(hash: string, replace: boolean): void;
  listen(cb: () => void): () => void;
}

export interface Router {
  start(): void;
  stop(): void;
  current(): RouteId;
  navigate(id: RouteId, replace?: boolean): void;
  /** 返回取消订阅函数。 */
  subscribe(fn: (route: RouteId) => void): () => void;
}

export function createRouter(deps: RouterDeps, fallback: RouteId = "home"): Router {
  let route: RouteId = fallback;
  let started = false;
  let unlisten: (() => void) | null = null;
  const listeners = new Set<(r: RouteId) => void>();

  function emit(): void {
    for (const fn of listeners) fn(route);
  }

  /** 把地址栏状态并入内存；只有变化才通知。 */
  function sync(): void {
    const next = parseRoute(deps.read());
    if (next === null || next === route) return;
    route = next;
    emit();
  }

  return {
    start(): void {
      if (started) return;
      started = true;
      route = parseRoute(deps.read()) ?? fallback;
      unlisten = deps.listen(sync);
      emit();
    },
    stop(): void {
      started = false;
      unlisten?.();
      unlisten = null;
      listeners.clear();
    },
    current(): RouteId {
      return route;
    },
    navigate(id: RouteId, replace = false): void {
      deps.write(`#/${id}`, replace);
      if (route !== id) {
        route = id;
        if (started) emit();
      }
    },
    subscribe(fn: (r: RouteId) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
