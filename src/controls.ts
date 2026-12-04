export interface HorizontalRect {
  left: number;
  right: number;
  width: number;
}

/**
 * Maps a horizontal pointer coordinate across the arrow control pad to [-1, +1].
 * - Left arrow zone (left ~33% of pad): -1
 * - Right arrow zone (right ~33% of pad): +1
 * - Center corridor between arrows: smooth proportional slide from -1 -> 0 -> +1
 */
export function computePadSteer(clientX: number, rect: HorizontalRect): number {
  if (rect.width <= 0) return 0;
  const center = rect.left + rect.width * 0.5;
  const u = (clientX - center) / (rect.width * 0.5); // -1 at left edge, +1 at right edge

  const fullZone = 0.36; // beyond ±0.36 sits squarely inside the left/right arrow buttons
  const deadZone = 0.05;

  if (u <= -fullZone) return -1;
  if (u >= fullZone) return 1;
  if (Math.abs(u) <= deadZone) return 0;

  const sign = Math.sign(u);
  const mag = (Math.abs(u) - deadZone) / (fullZone - deadZone);
  return sign * mag;
}

interface PointerEntry {
  mode: 'pad' | 'canvas';
  steer: number;
  startX: number;
}

export class Controls {
  private readonly canvas: HTMLElement;
  private readonly padEl: HTMLElement | null;
  private readonly pointers = new Map<number, PointerEntry>();
  private pointerOrder: number[] = [];

  private touchSteer = 0;
  private keyLeft = false;
  private keyRight = false;

  private onFirstInteract?: () => void;
  private interacted = false;

  private readonly releaseDecay = 12.0;

  constructor(
    canvas: HTMLElement,
    padEl: HTMLElement | null,
    onFirstInteract?: () => void
  ) {
    this.canvas = canvas;
    this.padEl = padEl;
    this.onFirstInteract = onFirstInteract;

    if (this.padEl) {
      this.padEl.addEventListener('pointerdown', this.handlePadPointerDown);
    }
    this.canvas.addEventListener('pointerdown', this.handleCanvasPointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
  }

  private notifyInteraction(): void {
    if (!this.interacted) {
      this.interacted = true;
      this.onFirstInteract?.();
    }
  }

  private registerPointer(id: number, entry: PointerEntry): void {
    this.pointers.set(id, entry);
    this.pointerOrder = this.pointerOrder.filter((p) => p !== id);
    this.pointerOrder.push(id);
    this.touchSteer = entry.steer;
  }

  private handlePadPointerDown = (e: PointerEvent): void => {
    e.stopPropagation();
    this.notifyInteraction();
    if (!this.padEl) return;
    const rect = this.padEl.getBoundingClientRect();
    const steer = computePadSteer(e.clientX, rect);
    this.registerPointer(e.pointerId, { mode: 'pad', steer, startX: e.clientX });
  };

  private handleCanvasPointerDown = (e: PointerEvent): void => {
    this.notifyInteraction();
    // If touching anywhere on the canvas outside the arrow pad, still allow quick
    // left/right side press + smooth horizontal slide across center
    const width = Math.max(320, window.innerWidth);
    const steer = computePadSteer(e.clientX, { left: 0, right: width, width });
    this.registerPointer(e.pointerId, { mode: 'canvas', steer, startX: e.clientX });
  };

  private handlePointerMove = (e: PointerEvent): void => {
    const entry = this.pointers.get(e.pointerId);
    if (!entry) return;

    if (entry.mode === 'pad' && this.padEl) {
      const rect = this.padEl.getBoundingClientRect();
      entry.steer = computePadSteer(e.clientX, rect);
    } else {
      const width = Math.max(320, window.innerWidth);
      entry.steer = computePadSteer(e.clientX, { left: 0, right: width, width });
    }

    if (this.pointerOrder[this.pointerOrder.length - 1] === e.pointerId) {
      this.touchSteer = entry.steer;
    }
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    this.pointerOrder = this.pointerOrder.filter((p) => p !== e.pointerId);

    // If another thumb is still down, immediately hand control back to it
    if (this.pointerOrder.length > 0) {
      const activeId = this.pointerOrder[this.pointerOrder.length - 1];
      const active = this.pointers.get(activeId);
      if (active) {
        this.touchSteer = active.steer;
      }
    }
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
      this.notifyInteraction();
      this.keyLeft = true;
    } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
      this.notifyInteraction();
      this.keyRight = true;
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
      this.keyLeft = false;
    } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
      this.keyRight = false;
    }
  };

  /**
   * Returns normalized steering command in [-1, +1] (-1 = left wall, +1 = right wall).
   */
  public getSteer(dt: number): number {
    if (this.pointerOrder.length === 0) {
      this.touchSteer *= Math.exp(-this.releaseDecay * dt);
      if (Math.abs(this.touchSteer) < 0.005) this.touchSteer = 0;
    }

    let keySteer = 0;
    if (this.keyLeft) keySteer -= 1;
    if (this.keyRight) keySteer += 1;

    if (keySteer !== 0) {
      return keySteer;
    }
    return this.touchSteer;
  }

  public reset(): void {
    this.touchSteer = 0;
    this.pointers.clear();
    this.pointerOrder = [];
  }

  public dispose(): void {
    if (this.padEl) {
      this.padEl.removeEventListener('pointerdown', this.handlePadPointerDown);
    }
    this.canvas.removeEventListener('pointerdown', this.handleCanvasPointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
  }
}
