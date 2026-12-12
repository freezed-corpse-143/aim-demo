/**
 * Pointer Lock 输入适配：把鼠标相对位移与点击接到会话上。
 * DOM 细节被隔离在这里，会话只看到 moveBy/click/pause。
 */

export interface PointerTargets {
  moveBy(dx: number, dy: number): void;
  click(): void;
  pause(): void;
  /** 原始输入与普通锁定都失败时通知 UI，让用户重试。 */
  lockFailed?: () => void;
}

export interface PointerInput {
  /** 请求指针锁定；需在用户手势中调用。 */
  lock(): void;
  readonly locked: boolean;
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

  const request = (): void => {
    try {
      void lockable.requestPointerLock({ unadjustedMovement: true }).catch(() => {
        // 系统拒绝原始输入时退回普通锁定；失败则保持未锁定，等待下一次手势。
        void lockable.requestPointerLock().catch(() => {
          targets.lockFailed?.();
        });
      });
    } catch {
      void lockable.requestPointerLock().catch(() => {
        targets.lockFailed?.();
      });
    }
  };

  const onMove = (event: MouseEvent): void => {
    if (isLocked()) targets.moveBy(event.movementX, event.movementY);
  };

  const onClick = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    if (isLocked()) targets.click();
    else request();
  };

  const onLockChange = (): void => {
    if (!isLocked()) targets.pause();
  };

  surface.addEventListener("mousemove", onMove);
  surface.addEventListener("mousedown", onClick);
  doc.addEventListener("pointerlockchange", onLockChange);

  return {
    lock: request,
    get locked(): boolean {
      return isLocked();
    },
    dispose(): void {
      surface.removeEventListener("mousemove", onMove);
      surface.removeEventListener("mousedown", onClick);
      doc.removeEventListener("pointerlockchange", onLockChange);
    },
  };
}
