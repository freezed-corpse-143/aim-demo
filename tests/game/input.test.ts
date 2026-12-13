import { describe, expect, it, vi } from "vitest";
import { createPointerInput } from "../../src/game/input";

/** 最小 DOM 替身：只实现 input.ts 用到的事件与指针锁定接口。 */
function fakeEnvironment(lockBehaviour: "grant" | "reject" | "deny" = "grant") {
  const surfaceListeners = new Map<string, Array<(event: unknown) => void>>();
  const docListeners = new Map<string, Array<(event?: unknown) => void>>();
  const lockCalls: Array<{ unadjustedMovement?: boolean } | undefined> = [];

  const surface = {
    requestPointerLock(options?: { unadjustedMovement?: boolean }): Promise<void> {
      lockCalls.push(options);
      if (lockBehaviour === "deny") return Promise.reject(new Error("lock denied"));
      if (lockBehaviour === "grant" || options === undefined) return Promise.resolve();
      return Promise.reject(new Error("unadjusted rejected"));
    },
    addEventListener(type: string, fn: (event: unknown) => void): void {
      const list = surfaceListeners.get(type) ?? [];
      list.push(fn);
      surfaceListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (event: unknown) => void): void {
      surfaceListeners.set(type, (surfaceListeners.get(type) ?? []).filter((x) => x !== fn));
    },
  };

  const doc = {
    pointerLockElement: null as unknown,
    addEventListener(type: string, fn: (event?: unknown) => void): void {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (event?: unknown) => void): void {
      docListeners.set(type, (docListeners.get(type) ?? []).filter((x) => x !== fn));
    },
    exitPointerLock(): void {
      doc.pointerLockElement = null;
    },
  };

  const fireSurface = (type: string, event: unknown): void => {
    for (const fn of surfaceListeners.get(type) ?? []) fn(event);
  };
  const fireDoc = (type: string, event?: unknown): void => {
    for (const fn of docListeners.get(type) ?? []) fn(event);
  };

  return {
    surface,
    doc,
    lockCalls,
    fireSurface,
    fireDoc,
    listenerCount: () =>
      [...surfaceListeners.values()].reduce((n, l) => n + l.length, 0) +
      [...docListeners.values()].reduce((n, l) => n + l.length, 0),
  };
}

function makeInput(behaviour: "grant" | "reject" | "deny" = "grant", preferRaw = true) {
  const env = fakeEnvironment(behaviour);
  const targets = {
    moveBy: vi.fn(),
    click: vi.fn(),
    pause: vi.fn(),
    lockFailed: vi.fn(),
    lockOk: vi.fn(),
    rawUnavailable: vi.fn(),
    rawMove: vi.fn(),
    preferRaw,
  };
  const input = createPointerInput(
    env.surface as unknown as HTMLElement,
    targets,
    env.doc as unknown as Document,
  );
  return { env, targets, input };
}

const mouse = (over: Partial<MouseEvent>): MouseEvent => over as MouseEvent;

describe("createPointerInput", () => {
  it("先请求原始增量，被拒后回退普通锁定", async () => {
    const { env, input } = makeInput("reject");
    input.lock();
    await Promise.resolve();
    await Promise.resolve();
    expect(env.lockCalls[0]).toEqual({ unadjustedMovement: true });
    expect(env.lockCalls[1]).toBeUndefined();
  });

  it("普通锁定回退成功时要求重新校准，原始输入成功时不要求", async () => {
    const rejected = makeInput("reject");
    rejected.input.lock();
    await Promise.resolve();
    await Promise.resolve();
    expect(rejected.targets.rawUnavailable).toHaveBeenCalledTimes(1);
    expect(rejected.targets.lockFailed).not.toHaveBeenCalled();

    const granted = makeInput("grant");
    granted.input.lock();
    await Promise.resolve();
    expect(granted.targets.rawUnavailable).not.toHaveBeenCalled();
  });

  it("回退校准后直接请求普通锁定，避免重新进入校准循环", async () => {
    const { env, targets, input } = makeInput("reject", false);
    input.lock();
    await Promise.resolve();
    expect(env.lockCalls).toEqual([undefined]);
    expect(targets.rawUnavailable).not.toHaveBeenCalled();
    expect(targets.lockFailed).not.toHaveBeenCalled();
  });

  it("原始输入与普通锁定都失败时只通知一次", async () => {
    const { targets, input } = makeInput("deny");
    input.lock();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(targets.lockFailed).toHaveBeenCalledTimes(1);
    expect(targets.rawUnavailable).not.toHaveBeenCalled();
  });

  it("未锁定时移动不生效，锁定时按 movementX/Y 转发", () => {
    const { env, targets } = makeInput();
    env.fireSurface("mousemove", mouse({ movementX: 5, movementY: -3 }));
    expect(targets.moveBy).not.toHaveBeenCalled();
    // 校准用的原始位移不受锁定影响。
    expect(targets.rawMove).toHaveBeenCalledWith(5, -3);

    env.doc.pointerLockElement = env.surface;
    env.fireSurface("mousemove", mouse({ movementX: 5, movementY: -3 }));
    expect(targets.moveBy).toHaveBeenCalledWith(5, -3);
  });

  it("统计输入频率并在按下/释放间切换 pressed", () => {
    const { env, input } = makeInput();
    env.fireSurface("mousemove", mouse({ movementX: 1, movementY: 0 }));
    env.fireSurface("mousemove", mouse({ movementX: 2, movementY: 0 }));
    expect(input.peakHz()).toBe(2);

    env.fireSurface("mousedown", mouse({ button: 0 }));
    expect(input.pressed).toBe(true);
    env.fireDoc("mouseup", mouse({ button: 0 }));
    expect(input.pressed).toBe(false);
  });

  it("未锁定时左键请求锁定不计点击；锁定后左键计点击", () => {
    const { env, targets } = makeInput();
    env.fireSurface("mousedown", mouse({ button: 0 }));
    expect(targets.click).not.toHaveBeenCalled();
    expect(env.lockCalls.length).toBe(1);

    env.doc.pointerLockElement = env.surface;
    env.fireSurface("mousedown", mouse({ button: 0 }));
    expect(targets.click).toHaveBeenCalledTimes(1);
  });

  it("右键不触发点击", () => {
    const { env, targets } = makeInput();
    env.doc.pointerLockElement = env.surface;
    env.fireSurface("mousedown", mouse({ button: 2 }));
    expect(targets.click).not.toHaveBeenCalled();
  });

  it("指针锁丢失时触发暂停", () => {
    const { env, targets } = makeInput();
    env.doc.pointerLockElement = env.surface;
    env.doc.pointerLockElement = null;
    env.fireDoc("pointerlockchange");
    expect(targets.pause).toHaveBeenCalledTimes(1);
  });

  it("失败后转为锁定触发 lockOk，解锁仍暂停，两者不互相触发", () => {
    const { env, targets } = makeInput("deny");
    env.doc.pointerLockElement = null;
    env.fireDoc("pointerlockchange");
    expect(targets.pause).toHaveBeenCalledTimes(1);
    expect(targets.lockOk).not.toHaveBeenCalled();

    env.doc.pointerLockElement = env.surface;
    env.fireDoc("pointerlockchange");
    expect(targets.lockOk).toHaveBeenCalledTimes(1);
    expect(targets.pause).toHaveBeenCalledTimes(1);

    env.doc.pointerLockElement = null;
    env.fireDoc("pointerlockchange");
    expect(targets.pause).toHaveBeenCalledTimes(2);
    expect(targets.lockOk).toHaveBeenCalledTimes(1);
  });

  it("dispose 移除全部监听", () => {
    const { env, targets, input } = makeInput();
    input.dispose();
    expect(env.listenerCount()).toBe(0);
    env.doc.pointerLockElement = env.surface;
    env.fireSurface("mousedown", mouse({ button: 0 }));
    expect(targets.click).not.toHaveBeenCalled();
  });
});
