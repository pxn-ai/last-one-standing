import { MAP_HALF } from '../constants';

export interface StormStage { wait: number; shrink: number; radius: number; dps: number }
export const STORM_STAGES: StormStage[] = [
  { wait: 120, shrink: 90, radius: 820, dps: 1 },
  { wait: 90, shrink: 70, radius: 480, dps: 2 },
  { wait: 75, shrink: 60, radius: 260, dps: 4 },
  { wait: 60, shrink: 45, radius: 130, dps: 6 },
  { wait: 45, shrink: 40, radius: 60, dps: 9 },
  { wait: 35, shrink: 30, radius: 20, dps: 14 },
  { wait: 25, shrink: 25, radius: 0, dps: 22 },
];

/**
 * Shrinking storm wall. Each stage waits, then shrinks linearly towards a new circle placed at
 * a random sector inside the current one. Outside the circle players take stage damage.
 */
export class Storm {
  x = 0; z = 0; r = MAP_HALF * 1.42;
  sx = 0; sz = 0; sr = this.r; // shrink start
  tx = 0; tz = 0; tr = this.r;
  stage = 0;
  timer: number;
  shrinking = false;
  constructor(private rng: () => number, private scale: number, private landCheck: (x: number, z: number) => boolean) {
    this.timer = STORM_STAGES[0]!.wait * scale;
    this.pickTarget();
  }
  get dps(): number { return STORM_STAGES[Math.min(this.stage, STORM_STAGES.length - 1)]!.dps; }
  get done(): boolean { return this.stage >= STORM_STAGES.length; }

  private pickTarget(): void {
    const st = STORM_STAGES[this.stage];
    if (!st) return;
    const maxOff = Math.max(0, this.r - st.radius);
    let best: [number, number] = [this.x, this.z];
    for (let i = 0; i < 24; i++) {
      // random sector: angle uniform, distance biased outwards so circles wander
      const a = this.rng() * Math.PI * 2, d = Math.sqrt(this.rng()) * maxOff * 0.9;
      const x = Math.max(-MAP_HALF * 0.8, Math.min(MAP_HALF * 0.8, this.x + Math.cos(a) * d));
      const z = Math.max(-MAP_HALF * 0.8, Math.min(MAP_HALF * 0.8, this.z + Math.sin(a) * d));
      if (Math.hypot(x - this.x, z - this.z) + st.radius > this.r) continue;
      best = [x, z];
      if (this.landCheck(x, z)) break;
    }
    this.tx = best[0]; this.tz = best[1]; this.tr = st.radius;
  }

  /** Returns 'shrink' or 'wait' on a transition, else null. */
  update(dt: number): 'shrink' | 'wait' | null {
    if (this.done) return null;
    const st = STORM_STAGES[this.stage]!;
    this.timer -= dt;
    if (this.shrinking) {
      const total = st.shrink * this.scale;
      const f = Math.min(1, 1 - this.timer / total);
      this.x = this.sx + (this.tx - this.sx) * f;
      this.z = this.sz + (this.tz - this.sz) * f;
      this.r = this.sr + (this.tr - this.sr) * f;
    }
    if (this.timer > 0) return null;
    if (!this.shrinking) {
      this.shrinking = true;
      this.sx = this.x; this.sz = this.z; this.sr = this.r;
      this.timer = st.shrink * this.scale;
      return 'shrink';
    }
    this.shrinking = false;
    this.x = this.tx; this.z = this.tz; this.r = this.tr;
    this.stage++;
    if (!this.done) { this.timer = STORM_STAGES[this.stage]!.wait * this.scale; this.pickTarget(); }
    return 'wait';
  }

  outside(x: number, z: number): boolean { return Math.hypot(x - this.x, z - this.z) > this.r; }
}
