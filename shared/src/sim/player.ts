import { PHYSICS, PLAYER, WATER_LEVEL } from '../constants';
import { B, BLOCKS, IS_LIQUID, IS_SOLID } from '../data/blocks';
import { GLIDER } from '../data/vehicles';
import { clamp } from '../math';
import type { BlockQuery } from '../world/VoxelWorld';

export type MoveMode = 'walk' | 'swim' | 'glide' | 'vehicle' | 'dead' | 'spectate';
export const MOVE_MODES: MoveMode[] = ['walk', 'swim', 'glide', 'vehicle', 'dead', 'spectate'];

/** The subset of player state integrated by the deterministic movement sim. */
export interface MoveState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  mode: MoveMode;
  onGround: boolean;
  crouch: boolean;
  stamina: number;
  staminaDelay: number;
  breath: number;
  /** distance travelled (stats) */
  dist: number;
}

export interface MoveInput {
  /** -1..1 strafe (right +), -1..1 forward (+) */
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  jump: boolean;
  sprint: boolean;
  crouch: boolean;
}

export interface MoveModifiers {
  /** total carried weight (kg) and carry limit (kg) */
  carryKg: number;
  carryLimit: number;
  staminaLevel: number; // trait level 1..5
  stealthLevel: number;
  boost: number; // adrenaline seconds remaining
  /** weather traction multiplier (rain, storms) */
  traction?: number;
}

export interface MoveEvents {
  fallDamage: number;
  landed: boolean;
  splash: boolean;
  drown: number;
  jumped: boolean;
  /** footstep material id when a step happened this tick, else -1 */
  step: number;
}

export function newMoveState(x: number, y: number, z: number): MoveState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: 'walk', onGround: false, crouch: false, stamina: PLAYER.maxStamina, staminaDelay: 0, breath: PLAYER.maxBreath, dist: 0 };
}

export const playerHeight = (s: MoveState) => (s.crouch ? PLAYER.crouchHeight : PLAYER.height);
export const eyeHeight = (s: MoveState) => (s.crouch ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight);
export const maxStamina = (staminaLevel: number) => PLAYER.maxStamina + (staminaLevel - 1) * 15;

/** Speed / jump / drain multipliers from weight. Over the limit, movement degrades steeply. */
export function encumbrance(carryKg: number, limit: number): { speed: number; jump: number; drain: number; ratio: number } {
  const ratio = carryKg / Math.max(1, limit);
  if (ratio <= 1) return { speed: 1 - 0.08 * ratio, jump: 1 - 0.1 * ratio, drain: 1 + 0.3 * ratio, ratio };
  const over = ratio - 1;
  return { speed: Math.max(0.4, 0.92 - over * 0.9), jump: Math.max(0.3, 0.9 - over), drain: 1.3 + over * 2, ratio };
}

const R = PLAYER.radius;
const EPS = 1e-4;

function collides(w: BlockQuery, x: number, y: number, z: number, h: number): boolean {
  const x0 = Math.floor(x - R + EPS), x1 = Math.floor(x + R - EPS);
  const y0 = Math.floor(y + EPS), y1 = Math.floor(y + h - EPS);
  const z0 = Math.floor(z - R + EPS), z1 = Math.floor(z + R - EPS);
  for (let bx = x0; bx <= x1; bx++) for (let by = y0; by <= y1; by++) for (let bz = z0; bz <= z1; bz++) {
    if (IS_SOLID[w.getBlock(bx, by, bz)]) return true;
  }
  return false;
}

/** Fraction of the body below the water surface (sampled at feet, waist, head). */
export function submersion(w: BlockQuery, s: MoveState): number {
  const h = playerHeight(s);
  let n = 0;
  if (IS_LIQUID[w.getBlock(s.x, s.y + 0.15, s.z)]) n++;
  if (IS_LIQUID[w.getBlock(s.x, s.y + h * 0.5, s.z)]) n++;
  if (IS_LIQUID[w.getBlock(s.x, s.y + h - 0.15, s.z)]) n++;
  return n / 3;
}

export function headUnderwater(w: BlockQuery, s: MoveState): boolean {
  return IS_LIQUID[w.getBlock(s.x, s.y + (s.crouch ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight), s.z)] === 1;
}

/** Move along one axis, resolving voxel collisions. Returns true if blocked. */
function moveAxis(w: BlockQuery, s: MoveState, axis: 0 | 1 | 2, delta: number, h: number): boolean {
  if (delta === 0) return false;
  const steps = Math.ceil(Math.abs(delta) / 0.45);
  const d = delta / steps;
  for (let i = 0; i < steps; i++) {
    const nx = axis === 0 ? s.x + d : s.x, ny = axis === 1 ? s.y + d : s.y, nz = axis === 2 ? s.z + d : s.z;
    if (!collides(w, nx, ny, nz, h)) { s.x = nx; s.y = ny; s.z = nz; continue; }
    // snap to the block boundary
    if (axis === 0) s.x = d > 0 ? Math.floor(nx + R) - R - EPS * 2 : Math.floor(nx - R) + 1 + R + EPS * 2;
    else if (axis === 1) s.y = d > 0 ? Math.floor(ny + h) - h - EPS * 2 : Math.floor(ny) + 1 + EPS;
    else s.z = d > 0 ? Math.floor(nz + R) - R - EPS * 2 : Math.floor(nz - R) + 1 + R + EPS * 2;
    if (collides(w, s.x, s.y, s.z, h)) {
      // snapping failed (e.g. spawned inside geometry): undo the partial move
      if (axis === 0) s.x -= d; else if (axis === 1) s.y -= d; else s.z -= d;
    }
    return true;
  }
  return false;
}

/**
 * Deterministic character movement. Runs identically on the client (prediction) and the
 * server (authority), so reconciliation only corrects genuine divergence.
 */
export function simulateMove(w: BlockQuery, s: MoveState, inp: MoveInput, dt: number, mod: MoveModifiers): MoveEvents {
  const ev: MoveEvents = { fallDamage: 0, landed: false, splash: false, drown: 0, jumped: false, step: -1 };
  s.yaw = inp.yaw;
  s.pitch = clamp(inp.pitch, -1.55, 1.55);
  if (s.mode === 'dead' || s.mode === 'vehicle' || s.mode === 'spectate') return ev;
  dt = Math.min(dt, 0.1);
  const g = PHYSICS.gravity;
  const enc = encumbrance(mod.carryKg, mod.carryLimit);
  const maxSt = maxStamina(mod.staminaLevel);

  // crouch toggle needs headroom to stand back up
  if (inp.crouch !== s.crouch) {
    if (inp.crouch || !collides(w, s.x, s.y, s.z, PLAYER.height)) s.crouch = inp.crouch;
  }
  const h = playerHeight(s);
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw);
  // forward is -z in camera space at yaw 0
  let wx = inp.mx * cos - inp.mz * sin;
  let wz = -inp.mx * sin - inp.mz * cos;
  const wl = Math.hypot(wx, wz);
  if (wl > 1) { wx /= wl; wz /= wl; }

  if (s.mode === 'glide') {
    const fwd = GLIDER.forwardSpeed * (1 + inp.mz * 0.45);
    const sink = GLIDER.sinkRate * (1 + Math.max(0, inp.mz) * 1.2) * (inp.mz < 0 ? 0.7 : 1);
    const tx = -sin * fwd, tz = -cos * fwd;
    const k = 1 - Math.exp(-2 * dt);
    s.vx += (tx - s.vx) * k + inp.mx * cos * 4 * dt;
    s.vz += (tz - s.vz) * k - inp.mx * sin * 4 * dt;
    s.vy += (-sink - s.vy) * k;
    const ox = s.x, oz = s.z;
    const bx = moveAxis(w, s, 0, s.vx * dt, h), bz = moveAxis(w, s, 2, s.vz * dt, h);
    if (bx) s.vx = 0;
    if (bz) s.vz = 0;
    const by = moveAxis(w, s, 1, s.vy * dt, h);
    s.dist += Math.hypot(s.x - ox, s.z - oz);
    if (by || submersion(w, s) > 0.3) { s.mode = 'walk'; s.vy = 0; ev.landed = true; }
    return ev;
  }

  const sub = submersion(w, s);
  const wasGround = s.onGround;
  const preVy = s.vy;
  if (sub >= 0.66 && s.mode !== 'swim') { s.mode = 'swim'; ev.splash = Math.abs(s.vy) > 3; }
  else if (sub < 0.34 && s.mode === 'swim') s.mode = 'walk';

  const footBlock = w.getBlock(s.x, s.y - 0.05, s.z);
  const friction = (BLOCKS[footBlock]?.friction ?? 0.8) * (mod.traction ?? 1);
  const moving = wl > 0.01;
  const boost = mod.boost > 0;
  let sprint = inp.sprint && moving && inp.mz > 0 && !s.crouch && s.stamina > 0 && s.mode === 'walk';
  if (sprint && !boost) {
    s.stamina -= PLAYER.staminaSprintDrain * enc.drain * dt;
    s.staminaDelay = PLAYER.staminaRegenDelay;
    if (s.stamina <= 0) { s.stamina = 0; sprint = false; }
  } else if (s.staminaDelay > 0) s.staminaDelay -= dt;
  else s.stamina = Math.min(maxSt, s.stamina + (PLAYER.staminaRegen + (mod.staminaLevel - 1) * 3) * dt);
  if (boost) s.stamina = maxSt;

  let speed = s.mode === 'swim' ? PLAYER.swimSpeed : s.crouch ? PLAYER.crouchSpeed * (1 + (mod.stealthLevel - 1) * 0.08) : sprint ? PLAYER.sprintSpeed : PLAYER.walkSpeed;
  speed *= enc.speed * (boost ? 1.12 : 1);
  const tvx = wx * speed, tvz = wz * speed;

  if (s.mode === 'swim') {
    // buoyancy (Archimedes) minus gravity, plus swim strokes, with linear water drag
    const buoy = g * (sub / PLAYER.relativeDensity) - g;
    s.vy += buoy * dt;
    if (inp.jump) s.vy += 7 * dt;
    if (inp.crouch) s.vy -= 6 * dt;
    const drag = Math.exp(-PLAYER.waterDrag * dt);
    s.vy *= drag;
    const k = 1 - Math.exp(-3.5 * dt);
    s.vx += (tvx - s.vx) * k;
    s.vz += (tvz - s.vz) * k;
    // climb out onto a ledge when pushing against it at the surface
    if (inp.jump && sub < 0.9 && s.vy < 2.5) s.vy = Math.max(s.vy, 1.2);
  } else {
    const grounded = s.onGround;
    const accel = grounded ? PLAYER.groundAccel * clamp(friction / 0.8, 0.12, 1.2) : PLAYER.airAccel;
    const dvx = tvx - s.vx, dvz = tvz - s.vz;
    const dl = Math.hypot(dvx, dvz);
    if (dl > 0) {
      const a = Math.min(dl, accel * dt);
      s.vx += (dvx / dl) * a;
      s.vz += (dvz / dl) * a;
    }
    s.vy -= g * dt;
    // aerodynamic drag in free fall (terminal velocity ~55 m/s)
    s.vy += 0.0032 * s.vy * s.vy * dt * (s.vy < 0 ? 1 : -1);
    if (inp.jump && grounded && s.stamina >= PLAYER.staminaJumpCost * 0.5) {
      s.vy = Math.sqrt(2 * g * PLAYER.jumpHeight * enc.jump * (boost ? 1.15 : 1));
      s.onGround = false;
      if (!boost) { s.stamina = Math.max(0, s.stamina - PLAYER.staminaJumpCost * enc.drain); s.staminaDelay = PLAYER.staminaRegenDelay; }
      ev.jumped = true;
    }
  }

  const ox = s.x, oz = s.z;
  // horizontal movement with 1-block auto step-up when grounded (stairs, terrain)
  const tryHoriz = (axis: 0 | 2, delta: number) => {
    const before = axis === 0 ? s.x : s.z;
    const blocked = moveAxis(w, s, axis, delta, h);
    if (!blocked) return false;
    if ((s.onGround || s.mode === 'swim') && !collides(w, s.x, s.y + 1.01, s.z, h)) {
      const saved = { x: s.x, y: s.y, z: s.z };
      s.y += 1.01;
      if (axis === 0) s.x = before; else s.z = before;
      if (!moveAxis(w, s, axis, delta, h)) {
        if (s.mode === 'swim') s.vy = Math.max(s.vy, 2);
        return false;
      }
      s.x = saved.x; s.y = saved.y; s.z = saved.z;
    }
    return true;
  };
  // crouch: don't walk off ledges (sneak edge protection)
  const edgeSafe = (nx: number, nz: number) => !s.crouch || !s.onGround || collides(w, nx, s.y - 0.6, nz, 0.5);
  const dxm = s.vx * dt;
  if (!edgeSafe(s.x + dxm, s.z)) s.vx = 0; else if (tryHoriz(0, dxm)) s.vx = 0;
  if (!edgeSafe(s.x, s.z + s.vz * dt)) s.vz = 0; else if (tryHoriz(2, s.vz * dt)) s.vz = 0;
  const blockedY = moveAxis(w, s, 1, s.vy * dt, h);
  if (blockedY) {
    if (s.vy < 0) {
      s.onGround = true;
      if (!wasGround) {
        ev.landed = true;
        const impact = -preVy;
        if (impact > PLAYER.safeFallSpeed && s.mode !== 'swim') ev.fallDamage = (impact - PLAYER.safeFallSpeed) * PLAYER.fallDamagePerMs;
      }
    }
    s.vy = 0;
  } else {
    s.onGround = s.vy <= 0 && collides(w, s.x, s.y - 0.06, s.z, h);
    if (s.onGround && s.vy < 0) s.vy = 0;
  }
  if (s.mode === 'swim') s.onGround = false;
  if (s.onGround && s.mode === 'walk') {
    // ground friction when there is no input
    if (!moving) {
      const f = Math.exp(-PLAYER.groundFriction * clamp(friction / 0.8, 0.1, 1.2) * dt);
      s.vx *= f; s.vz *= f;
    }
  }
  const moved = Math.hypot(s.x - ox, s.z - oz);
  const prevDist = s.dist;
  s.dist += moved;
  const stride = sprint ? 2.2 : 1.7;
  if (s.onGround && Math.floor(s.dist / stride) !== Math.floor(prevDist / stride)) ev.step = w.getBlock(s.x, s.y - 0.05, s.z);
  if (s.mode === 'swim' && Math.floor(s.dist / 2.5) !== Math.floor(prevDist / 2.5)) ev.step = B.water;

  // breath
  if (headUnderwater(w, s)) {
    s.breath -= dt;
    if (s.breath < 0) { ev.drown = PLAYER.drownDamagePerSec * dt; s.breath = 0; }
  } else s.breath = Math.min(PLAYER.maxBreath, s.breath + dt * 3);
  if (s.y < -30) ev.fallDamage = 1000;
  if (s.y < WATER_LEVEL - 60) ev.drown = 1000;
  return ev;
}
