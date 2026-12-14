import { PHYSICS } from '../constants';
import { B, BLOCKS, IS_LIQUID } from '../data/blocks';
import { CALIBERS, type Caliber } from '../data/items';
import type { VoxelWorld } from '../world/VoxelWorld';

export interface Projectile {
  id: number;
  owner: number;
  weapon: string;
  cal: Caliber;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  /** muzzle kinetic energy (J) */
  e0: number;
  baseDamage: number;
  headMul: number;
  age: number;
  alive: boolean;
  /** distance travelled */
  dist: number;
  ricochets: number;
}

export interface SegmentHit {
  t: number; // 0..1 along the segment
  kind: 'player' | 'vehicle';
  id: number;
  head?: boolean;
  part?: number; // wheel index for tyres, -1 hull
}

export interface BallisticHooks {
  /** Find the nearest entity hit along the segment (excluding the shooter). */
  hitTest(p: Projectile, ax: number, ay: number, az: number, bx: number, by: number, bz: number): SegmentHit | null;
  onEntityHit(p: Projectile, hit: SegmentHit, x: number, y: number, z: number, energyFrac: number): void;
  onBlock(p: Projectile, x: number, y: number, z: number, block: number, outcome: 'pen' | 'stop' | 'ricochet', hx: number, hy: number, hz: number, nx: number, ny: number, nz: number): void;
}

export interface Wind { x: number; z: number }

export const speedOf = (p: Projectile) => Math.hypot(p.vx, p.vy, p.vz);
export const energyOf = (p: Projectile) => 0.5 * CALIBERS[p.cal].mass * (p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);

/**
 * Advance one projectile by dt with gravity, quadratic aerodynamic drag relative to the wind,
 * voxel penetration (energy loss per block by material), ricochets off hard surfaces at
 * grazing angles, and entity hits. Used by the server for authority and the client for tracers.
 */
export function stepProjectile(world: VoxelWorld, p: Projectile, dt: number, wind: Wind, hooks: BallisticHooks | null): void {
  const cal = CALIBERS[p.cal];
  const sub = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / sub;
  for (let s = 0; s < sub && p.alive; s++) {
    const rvx = p.vx - wind.x, rvy = p.vy, rvz = p.vz - wind.z;
    const rv = Math.hypot(rvx, rvy, rvz);
    const k = cal.dragK;
    p.vx += -k * rv * rvx * h;
    p.vy += (-k * rv * rvy - PHYSICS.gravity * cal.gravityScale) * h;
    p.vz += -k * rv * rvz * h;
    const ax = p.x, ay = p.y, az = p.z;
    const bx = ax + p.vx * h, by = ay + p.vy * h, bz = az + p.vz * h;
    const segLen = Math.hypot(bx - ax, by - ay, bz - az);
    const ent = hooks ? hooks.hitTest(p, ax, ay, az, bx, by, bz) : null;
    const tEnt = ent ? ent.t : 2;
    let stopped = false;
    let nextX = bx, nextY = by, nextZ = bz;
    traverse(ax, ay, az, bx, by, bz, (x, y, z, t, nx, ny, nz) => {
      if (t > tEnt) return false;
      const id = world.getBlock(x, y, z);
      if (id === B.air) return true;
      const def = BLOCKS[id]!;
      const hx = ax + (bx - ax) * t, hy = ay + (by - ay) * t, hz = az + (bz - az) * t;
      const E = energyOf(p);
      const cost = IS_LIQUID[id] ? 140 : def.penetration;
      if (E > cost) {
        const scale = Math.sqrt((E - cost) / E);
        p.vx *= scale; p.vy *= scale; p.vz *= scale;
        hooks?.onBlock(p, x, y, z, id, 'pen', hx, hy, hz, nx, ny, nz);
        return true;
      }
      const sp = speedOf(p) || 1;
      const cosI = Math.abs((p.vx * nx + p.vy * ny + p.vz * nz) / sp);
      const hard = def.material === 'stone' || def.material === 'metal' || def.material === 'concrete' || def.material === 'brick';
      if (hard && cosI < 0.26 && p.ricochets < 2 && p.cal !== 'rocket') {
        const dot = p.vx * nx + p.vy * ny + p.vz * nz;
        p.vx = (p.vx - 2 * dot * nx) * 0.55;
        p.vy = (p.vy - 2 * dot * ny) * 0.55;
        p.vz = (p.vz - 2 * dot * nz) * 0.55;
        p.ricochets++;
        nextX = hx + nx * 0.02; nextY = hy + ny * 0.02; nextZ = hz + nz * 0.02;
        hooks?.onBlock(p, x, y, z, id, 'ricochet', hx, hy, hz, nx, ny, nz);
        stopped = true; // stop traversal, bullet continues next substep from the ricochet point
        return false;
      }
      hooks?.onBlock(p, x, y, z, id, 'stop', hx, hy, hz, nx, ny, nz);
      p.alive = false;
      p.x = hx; p.y = hy; p.z = hz;
      stopped = true;
      return false;
    });
    if (!p.alive) return;
    if (!stopped && ent && hooks) {
      const E = energyOf(p);
      const hx = ax + (bx - ax) * ent.t, hy = ay + (by - ay) * ent.t, hz = az + (bz - az) * ent.t;
      p.x = hx; p.y = hy; p.z = hz;
      p.alive = false;
      hooks.onEntityHit(p, ent, hx, hy, hz, Math.min(1.2, E / p.e0));
      return;
    }
    p.x = nextX; p.y = nextY; p.z = nextZ;
    p.dist += segLen;
    p.age += h;
    if (p.age > 4 || speedOf(p) < 40 && p.cal !== 'rocket' || p.y < -10 || p.y > 400) { p.alive = false; return; }
  }
}

/** Voxel traversal along a segment. Callback gets block coords, param t (0..1) and entry normal. */
export function traverse(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cb: (x: number, y: number, z: number, t: number, nx: number, ny: number, nz: number) => boolean): void {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  let x = Math.floor(ax), y = Math.floor(ay), z = Math.floor(az);
  const ex = Math.floor(bx), ey = Math.floor(by), ez = Math.floor(bz);
  const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
  const tdx = dx !== 0 ? Math.abs(1 / dx) : Infinity, tdy = dy !== 0 ? Math.abs(1 / dy) : Infinity, tdz = dz !== 0 ? Math.abs(1 / dz) : Infinity;
  let tmx = dx !== 0 ? (dx > 0 ? x + 1 - ax : ax - x) * tdx : Infinity;
  let tmy = dy !== 0 ? (dy > 0 ? y + 1 - ay : ay - y) * tdy : Infinity;
  let tmz = dz !== 0 ? (dz > 0 ? z + 1 - az : az - z) * tdz : Infinity;
  let nx = 0, ny = 0, nz = 0, t = 0;
  for (let i = 0; i < 400; i++) {
    if (i > 0 && !cb(x, y, z, t, nx, ny, nz)) return;
    if (x === ex && y === ey && z === ez) return;
    if (tmx < tmy && tmx < tmz) { x += sx; t = tmx; tmx += tdx; nx = -sx; ny = 0; nz = 0; }
    else if (tmy < tmz) { y += sy; t = tmy; tmy += tdy; nx = 0; ny = -sy; nz = 0; }
    else { z += sz; t = tmz; tmz += tdz; nx = 0; ny = 0; nz = -sz; }
    if (t > 1) return;
  }
}

/** Segment vs axis-aligned box; returns entry t in [0,1] or -1. */
export function segmentAabb(ax: number, ay: number, az: number, bx: number, by: number, bz: number, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): number {
  let t0 = 0, t1 = 1;
  const d = [bx - ax, by - ay, bz - az];
  const o = [ax, ay, az];
  const mn = [minX, minY, minZ], mx = [maxX, maxY, maxZ];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]!) < 1e-9) {
      if (o[i]! < mn[i]! || o[i]! > mx[i]!) return -1;
    } else {
      let ta = (mn[i]! - o[i]!) / d[i]!, tb = (mx[i]! - o[i]!) / d[i]!;
      if (ta > tb) [ta, tb] = [tb, ta];
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t0 > t1) return -1;
    }
  }
  return t0;
}

/**
 * Elevation angle (radians) needed for a projectile to hit a target at horizontal distance d
 * and height difference dy, ignoring drag. Used for rifle zeroing and bot aim.
 */
export function dropCompensation(v: number, d: number, dy: number): number {
  const g = PHYSICS.gravity;
  const v2 = v * v;
  const disc = v2 * v2 - g * (g * d * d + 2 * dy * v2);
  if (disc < 0) return Math.atan2(dy, d);
  return Math.atan2(v2 - Math.sqrt(disc), g * d);
}
