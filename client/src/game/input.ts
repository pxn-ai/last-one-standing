/**
 * Keyboard / mouse input with pointer lock. Held keys are polled each frame; one-shot actions
 * (open inventory, switch camera, quick-heal…) are delivered through `onAction`.
 */
export type Action =
  | 'inventory' | 'map' | 'camera' | 'interact' | 'heal' | 'adrenaline' | 'tool' | 'barricade' | 'seat' | 'exitVehicle'
  | 'pause' | 'light' | 'autopilot' | 'slot1' | 'slot2' | 'slot3' | 'slot4' | 'slot5' | 'slotNext' | 'slotPrev'
  | 'specNext' | 'specPrev' | 'specFree' | 'netinfo' | 'crouchToggle';

const ACTION_KEYS: Record<string, Action> = {
  Tab: 'inventory', KeyI: 'inventory', KeyM: 'map', KeyV: 'camera', KeyE: 'interact', KeyH: 'heal', KeyQ: 'adrenaline', KeyG: 'tool', KeyB: 'barricade',
  KeyX: 'seat', KeyF: 'exitVehicle', Escape: 'pause', KeyL: 'light', F8: 'autopilot', Digit1: 'slot1', Digit2: 'slot2', Digit3: 'slot3', Digit4: 'slot4', Digit5: 'slot5',
  F3: 'netinfo', KeyC: 'crouchToggle',
};

export class Input {
  readonly keys = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  lmb = false;
  rmb = false;
  sensitivity = 0.0022;
  invertY = false;
  crouchToggled = false;
  onAction: (a: Action) => void = () => {};
  /** called when pointer lock is lost unexpectedly (Esc) */
  onUnlock: () => void = () => {};
  /** UI panels can disable gameplay keys while text inputs are focused */
  enabled = true;

  constructor(private canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT')) return;
      if (e.code === 'Tab' || e.code === 'F3' || e.code === 'F8' || (e.code === 'Space' && this.locked)) e.preventDefault();
      if (!e.repeat) {
        const a = ACTION_KEYS[e.code];
        if (a === 'crouchToggle') this.crouchToggled = !this.crouchToggled;
        if (a) this.onAction(a);
      }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.lmb = this.rmb = false; });
    window.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (e.button === 0) this.lmb = true;
      if (e.button === 2) this.rmb = true;
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.lmb = false;
      if (e.button === 2) this.rmb = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => { if (this.locked) this.onAction(e.deltaY > 0 ? 'slotNext' : 'slotPrev'); }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      if (!this.locked) { this.lmb = this.rmb = false; this.onUnlock(); }
    });
  }

  get locked(): boolean { return document.pointerLockElement === this.canvas; }
  lock(): void {
    if (this.locked) return;
    const r = this.canvas.requestPointerLock() as unknown;
    if (r instanceof Promise) r.catch(() => {});
  }
  unlock(): void { if (this.locked) document.exitPointerLock(); }
  down(code: string): boolean { return this.keys.has(code); }
  /** Movement axes: mx strafe right +, mz forward + */
  axes(): { mx: number; mz: number } {
    let mx = 0, mz = 0;
    if (this.down('KeyW') || this.down('ArrowUp')) mz += 1;
    if (this.down('KeyS') || this.down('ArrowDown')) mz -= 1;
    if (this.down('KeyD') || this.down('ArrowRight')) mx += 1;
    if (this.down('KeyA') || this.down('ArrowLeft')) mx -= 1;
    const l = Math.hypot(mx, mz);
    return l > 1 ? { mx: mx / l, mz: mz / l } : { mx, mz };
  }
  consumeMouse(): [number, number] {
    const r: [number, number] = [this.mouseDX * this.sensitivity, this.mouseDY * this.sensitivity * (this.invertY ? -1 : 1)];
    this.mouseDX = this.mouseDY = 0;
    return r;
  }
}
