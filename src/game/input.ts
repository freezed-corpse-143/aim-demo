/**
 * Pointer Lock 输入适配：把鼠标相对位移与点击接到会话上。
 * DOM 细节被隔离在这里，会话只看到 moveBy/click/pause；
 * 同时统计输入事件频率与按键状态，供行为日志使用。
 */

export interface PointerTargets {
  moveBy(dx: number, dy: number): void;
  click(): void;
  pause(): void;
  /**
   * 每次 mousemove 都会调用（无论是否锁定）。
   * 供 360° 校准累计 movementX；普通训练不要用它改准星。
   */
  rawMove?: (dx: number, dy: number) => void;
  /** 原始输入被拒但普通锁定成功，成绩需重新校准。 */
  rawUnavailable?: () => void;
  /** 已按普通锁定校准后跳过原始输入请求，避免反复跳转校准页。 */
  preferRaw?: boolean;
  /** 原始输入与普通锁定都失败时通知 UI，让用户重试。 */
  lockFailed?: () => void;
  /** 指针锁定成功并生效时通知 UI，便于清除失败提示。 */
  lockOk?: () => void;
}

export interface PointerInput {
  /** 请求指针锁定；需在用户手势中调用。 */
  lock(): void;
  readonly locked: boolean;
  /** 本局峰值输入事件率（按 1 秒分桶取最大）。 */
  peakHz(): number;
  readonly pressed: boolean;
  dispose(): void;
}

/** DOM lib 未声明 unadjustedMovement 选项，单独收窄一次。 */
interface PointerLockSurface {
  requestPointerLock(options?: { unadjustedMovement?: boolean }): Promise<void>;
}

export function createPointerInput(
  surface: HTMLElement,
  targets: PointerTargets,
  doc: Document = document,
): PointerInput {
  const lockable = surface as unknown as PointerLockSurface;
  const isLocked = (): boolean => doc.pointerLockElement === surface;
  const buckets = new Map<number, number>();
  let peak = 0;
  let pressed = false;

  const request = (): void => {
    if (targets.preferRaw === false) {
      void lockable.requestPointerLock().catch(() => targets.lockFailed?.());
      return;
    }
    try {
      void lockable.requestPointerLock({ unadjustedMovement: true }).catch(() => {
        // 系统拒绝原始输入时退回普通锁定；失败则保持未锁定，等待下一次手势。
        void lockable.requestPointerLock().then(
          () => targets.rawUnavailable?.(),
          () => targets.lockFailed?.(),
        );
      });
    } catch {
      void lockable.requestPointerLock().then(
        () => targets.rawUnavailable?.(),
        () => targets.lockFailed?.(),
      );
    }
  };

  const onMove = (event: MouseEvent): void => {
    // 频率统计不受锁定影响：未锁定时也记录，日志里的 inputHz 才是真实设备回报率。
    targets.rawMove?.(event.movementX, event.movementY);
    // 用峰值而不是结束瞬间：对局末段通常已停手，瞬时值会归零。
    const bucket = Math.floor(performance.now() / 1000);
    const count = (buckets.get(bucket) ?? 0) + 1;
    buckets.set(bucket, count);
    if (count > peak) peak = count;
    if (isLocked()) targets.moveBy(event.movementX, event.movementY);
  };

  const onClick = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    pressed = true;
    if (isLocked()) targets.click();
    else request();
  };

  const onRelease = (event: MouseEvent): void => {
    if (event.button === 0) pressed = false;
  };

  const onLockChange = (): void => {
    if (isLocked()) targets.lockOk?.();
    else targets.pause();
  };

  surface.addEventListener("mousemove", onMove);
  surface.addEventListener("mousedown", onClick);
  doc.addEventListener("mouseup", onRelease);
  doc.addEventListener("pointerlockchange", onLockChange);

  return {
    lock: request,
    get locked(): boolean {
      return isLocked();
    },
    peakHz(): number {
      return peak;
    },
    get pressed(): boolean {
      return pressed;
    },
    dispose(): void {
      surface.removeEventListener("mousemove", onMove);
      surface.removeEventListener("mousedown", onClick);
      doc.removeEventListener("mouseup", onRelease);
      doc.removeEventListener("pointerlockchange", onLockChange);
    },
  };
}
