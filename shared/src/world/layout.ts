import { MAP_HALF, WATER_LEVEL } from '../constants';
import { B } from '../data/blocks';
import type { VehicleType } from '../data/vehicles';
import { mulberry32 } from '../noise';
import type { RegionSeed, TerrainBase } from './regions';

/** A box fill operation in world coordinates (inclusive). Block 0 carves air. */
export type OpList = number[];

export interface Pad {
  minX: number; minZ: number; maxX: number; maxZ: number;
  /** Surface y inside the pad. */
  y: number;
  /** Blend distance outside the pad. */
  blend: number;
  surface: number;
}

export interface Structure {
  kind: string;
  minX: number; minZ: number; maxX: number; maxZ: number;
  ops: Int32Array;
}

export interface LootSpot { x: number; y: number; z: number; tier: number }
export interface VehicleSpot { x: number; y: number; z: number; yaw: number; type: VehicleType }
export interface Poi { name: string; kind: string; x: number; z: number }
export interface Road { ax: number; az: number; bx: number; bz: number; half: number }

export interface WorldLayout {
  roads: Road[];
  pads: Pad[];
  structures: Structure[];
  loot: LootSpot[];
  vehicles: VehicleSpot[];
  pois: Poi[];
  /** Positions guarded by AI faction soldiers (military base, convoy start). */
  guards: { x: number; y: number; z: number }[];
  structuresInCell(cx: number, cz: number): number[];
  padsInCell(cx: number, cz: number): number[];
}

const CELL = 64;
const cellKey = (cx: number, cz: number) => cx * 4096 + cz;

class Builder {
  ops: number[] = [];
  minX = Infinity; minZ = Infinity; maxX = -Infinity; maxZ = -Infinity;
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, b: number): void {
    const ax = Math.min(x0, x1), bx = Math.max(x0, x1), ay = Math.min(y0, y1), by = Math.max(y0, y1), az = Math.min(z0, z1), bz = Math.max(z0, z1);
    if (by < 0 || ay > 127) return;
    this.ops.push(ax, Math.max(0, ay), az, bx, Math.min(127, by), bz, b);
    if (ax < this.minX) this.minX = ax;
    if (az < this.minZ) this.minZ = az;
    if (bx > this.maxX) this.maxX = bx;
    if (bz > this.maxZ) this.maxZ = bz;
  }
  set(x: number, y: number, z: number, b: number): void { this.box(x, y, z, x, y, z, b); }
  /** Four walls of a hollow box (no floor or ceiling). */
  walls(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, b: number): void {
    this.box(x0, y0, z0, x1, y1, z0, b);
    this.box(x0, y0, z1, x1, y1, z1, b);
    this.box(x0, y0, z0, x0, y1, z1, b);
    this.box(x1, y0, z0, x1, y1, z1, b);
  }
  /** Filled cylinder along y, rasterised into row boxes. */
  cylinder(cx: number, cz: number, r: number, y0: number, y1: number, b: number, hollow = false): void {
    for (let dz = -r; dz <= r; dz++) {
      const w = Math.floor(Math.sqrt(r * r + r - dz * dz));
      if (!hollow) this.box(cx - w, y0, cz + dz, cx + w, y1, cz + dz, b);
      else {
        const wi = r - 1 > 0 ? Math.floor(Math.sqrt((r - 1) * (r - 1) + (r - 1) - dz * dz)) : -1;
        if (Math.abs(dz) > r - 1 || wi < 0) this.box(cx - w, y0, cz + dz, cx + w, y1, cz + dz, b);
        else {
          this.box(cx - w, y0, cz + dz, cx - wi - 1, y1, cz + dz, b);
          this.box(cx + wi + 1, y0, cz + dz, cx + w, y1, cz + dz, b);
        }
      }
    }
  }
  build(kind: string): Structure {
    return { kind, minX: this.minX, minZ: this.minZ, maxX: this.maxX, maxZ: this.maxZ, ops: Int32Array.from(this.ops) };
  }
}

/** Spiral staircase around a pole: ring of 8 cells around (cx, cz), one step up per cell. */
function spiralStairs(b: Builder, cx: number, cz: number, y0: number, steps: number, stepBlock: number, pole: number): number {
  const ring: [number, number][] = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
  b.box(cx, y0, cz, cx, y0 + steps + 1, cz, pole);
  for (let k = 0; k < steps; k++) {
    const [dx, dz] = ring[k % 8]!;
    b.set(cx + dx, y0 + k, cz + dz, stepBlock);
  }
  return steps;
}

export function buildLayout(base: TerrainBase): WorldLayout {
  const rand = mulberry32(base.seed ^ 0x7f4a7c15);
  const ri = (a: number, b: number) => Math.floor(a + rand() * (b - a + 1));
  const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)]!;

  const structures: Structure[] = [];
  const pads: Pad[] = [];
  const loot: LootSpot[] = [];
  const vehicles: VehicleSpot[] = [];
  const pois: Poi[] = [];
  const guards: WorldLayout['guards'] = [];
  const nat = (x: number, z: number) => base.natural(x, z).h;

  const regionsOf = (t: RegionSeed['type']) => base.regions.filter((r) => r.type === t);
  const lootRect = (x0: number, z0: number, x1: number, z1: number, y: number, n: number, tier: number) => {
    for (let i = 0; i < n; i++) loot.push({ x: ri(x0, x1) + 0.5, y, z: ri(z0, z1) + 0.5, tier });
  };

  // ------------------------------------------------------------------ Roads (MST between land regions)
  const roads: Road[] = [];
  const land = base.regions.filter((r) => r.type !== 'archipelago');
  const inTree = new Set<number>([0]);
  while (inTree.size < land.length) {
    let best: [number, number, number] = [-1, -1, Infinity];
    for (const a of inTree) {
      for (let b = 0; b < land.length; b++) {
        if (inTree.has(b)) continue;
        const d = Math.hypot(land[a]!.x - land[b]!.x, land[a]!.z - land[b]!.z);
        if (d < best[2]) best = [a, b, d];
      }
    }
    inTree.add(best[1]);
    const A = land[best[0]]!, Bs = land[best[1]]!;
    // two segments with an elbow for a less grid-like network
    const mx = Math.round((A.x + Bs.x) / 2 + (rand() - 0.5) * 80), mz = Math.round((A.z + Bs.z) / 2 + (rand() - 0.5) * 80);
    roads.push({ ax: A.x, az: A.z, bx: mx, bz: mz, half: 3 }, { ax: mx, az: mz, bx: Bs.x, bz: Bs.z, half: 3 });
  }

  // ------------------------------------------------------------------ Voxel Metropolis
  for (const city of regionsOf('metropolis')) {
    const cityY = 46;
    const SP = 40, ROAD = 8, N = 4;
    const ox = Math.round(city.x / SP) * SP, oz = Math.round(city.z / SP) * SP;
    const minX = ox - N * SP - ROAD, maxX = ox + (N + 1) * SP, minZ = oz - N * SP - ROAD, maxZ = oz + (N + 1) * SP;
    pads.push({ minX, minZ, maxX, maxZ, y: cityY, blend: 14, surface: B.concrete });
    pois.push({ name: 'Voxel Metropolis', kind: 'city', x: ox + SP / 2, z: oz + SP / 2 });
    const roadB = new Builder();
    // street grid
    for (let g = -N; g <= N + 1; g++) {
      const lx = ox + g * SP - ROAD;
      roadB.box(lx, cityY, minZ, lx + ROAD - 1, cityY, maxZ, B.asphalt);
      roadB.box(minX, cityY, oz + g * SP - ROAD, maxX, cityY, oz + g * SP - 1, B.asphalt);
    }
    for (let g = -N; g <= N + 1; g++) {
      const lx = ox + g * SP - ROAD / 2;
      for (let z = minZ; z < maxZ; z += 4) roadB.box(lx, cityY, z, lx, cityY, z + 1, B.road_line);
      const lz = oz + g * SP - ROAD / 2;
      for (let x = minX; x < maxX; x += 4) roadB.box(x, cityY, lz, x + 1, cityY, lz, B.road_line);
    }
    // street lamps on corners
    for (let gx = -N; gx <= N; gx++) for (let gz = -N; gz <= N; gz++) {
      const x = ox + gx * SP, z = oz + gz * SP;
      roadB.box(x, cityY + 1, z, x, cityY + 5, z, B.steel);
      roadB.set(x, cityY + 6, z, B.lamp);
    }
    // subway tunnel under the central east-west avenue, with two stair entrances
    const tz = oz - ROAD / 2 - 2;
    const tx0 = minX + 24, tx1 = maxX - 24;
    const floorY = cityY - 8;
    roadB.box(tx0 - 1, floorY, tz - 1, tx1 + 1, floorY + 5, tz + 5, B.concrete);
    roadB.box(tx0, floorY + 1, tz, tx1, floorY + 4, tz + 4, 0);
    roadB.box(tx0, floorY, tz + 2, tx1, floorY, tz + 2, B.grate);
    for (let x = tx0 + 4; x < tx1; x += 12) roadB.set(x, floorY + 5, tz + 2, B.lamp);
    for (const sx of [tx0 + 6, tx1 - 14]) {
      for (let i = 0; i < 8; i++) {
        roadB.box(sx + i, floorY + 8 - i - 1 + 1, tz, sx + i, cityY, tz + 4, 0);
        roadB.box(sx + i, floorY + 7 - i, tz, sx + i, floorY + 7 - i, tz + 4, B.tile_floor);
      }
      roadB.box(sx - 1, cityY + 1, tz - 1, sx + 8, cityY + 1, tz - 1, B.fence);
      roadB.box(sx - 1, cityY + 1, tz + 5, sx + 8, cityY + 1, tz + 5, B.fence);
      roadB.box(sx + 8, cityY + 1, tz, sx + 8, cityY + 1, tz + 4, B.fence);
      loot.push({ x: sx + 10.5, y: floorY + 1, z: tz + 1.5, tier: 1 });
    }
    lootRect(tx0 + 2, tz, tx1 - 2, tz + 4, floorY + 1, 6, 1);
    pois.push({ name: 'Metro Line', kind: 'subway', x: (tx0 + tx1) / 2, z: tz });
    structures.push(roadB.build('city_roads'));

    // buildings
    const heights = new Map<string, { x0: number; z0: number; x1: number; z1: number; floors: number }>();
    for (let gx = -N; gx <= N; gx++) {
      for (let gz = -N; gz <= N; gz++) {
        const lx0 = ox + gx * SP + 2, lz0 = oz + gz * SP + 2; // lot interior (sidewalk 2)
        const lx1 = lx0 + SP - ROAD - 5, lz1 = lz0 + SP - ROAD - 5;
        const d = Math.hypot(gx, gz);
        if (rand() < 0.08 && d > 1) {
          // park plaza
          const pb = new Builder();
          pb.box(lx0, cityY, lz0, lx1, cityY, lz1, B.grass);
          pb.box(lx0 + 12, cityY + 1, lz0 + 12, lx0 + 14, cityY + 2, lz0 + 14, B.planks);
          structures.push(pb.build('park'));
          loot.push({ x: lx0 + 13.5, y: cityY + 3, z: lz0 + 13.5, tier: 1 });
          continue;
        }
        const floors = Math.max(2, Math.round(11 - d * 1.9 + rand() * 4));
        const bx0 = lx0 + 1, bz0 = lz0 + 1, bx1 = lx1 - 1, bz1 = lz1 - 1;
        heights.set(`${gx},${gz}`, { x0: bx0, z0: bz0, x1: bx1, z1: bz1, floors });
        const b = new Builder();
        const wall = pick([B.brick, B.concrete, B.paint_white, B.sandstone, B.brick]);
        const y0 = cityY + 1;
        const H = floors * 4;
        const top = y0 + H - 1;
        // glass shell, then pillars, then floor bands in wall material
        b.walls(bx0, y0, bz0, bx1, top, bz1, B.glass);
        for (let x = bx0; x <= bx1; x += 4) { b.box(x, y0, bz0, x, top, bz0, wall); b.box(x, y0, bz1, x, top, bz1, wall); }
        for (let z = bz0; z <= bz1; z += 4) { b.box(bx0, y0, z, bx0, top, z, wall); b.box(bx1, y0, z, bx1, top, z, wall); }
        b.box(bx1, y0, bz0, bx1, top, bz0, wall); b.box(bx0, y0, bz1, bx0, top, bz1, wall); b.box(bx1, y0, bz1, bx1, top, bz1, wall);
        for (let f = 0; f <= floors; f++) {
          const yb = y0 + f * 4 - 1;
          if (f > 0) b.walls(bx0, yb, bz0, bx1, yb + (f < floors ? 1 : 0), bz1, wall);
          if (f > 0) b.box(bx0 + 1, yb, bz0 + 1, bx1 - 1, yb, bz1 - 1, f === floors ? B.concrete : B.tile_floor);
        }
        // roof parapet
        b.walls(bx0, top + 1, bz0, bx1, top + 1, bz1, wall);
        // stairwell in a corner, through every floor up to the roof
        const sx = bx0 + 1, sz = bz0 + 1;
        for (let f = 0; f < floors; f++) {
          const fy = y0 + f * 4;
          b.box(sx, fy + 3, sz, sx + 2, fy + 3, sz + 1, 0); // hole in slab above
          for (let i = 0; i < 4; i++) b.box(sx + i, fy + i, sz, sx + i, fy + i, sz + 1, B.planks);
          // railing to stop falls into the hole on the floor above
          if (f + 1 < floors) b.box(sx, fy + 4, sz + 2, sx + 2, fy + 4, sz + 2, B.fence);
        }
        // doors on two street sides
        const midX = Math.floor((bx0 + bx1) / 2), midZ = Math.floor((bz0 + bz1) / 2);
        b.box(midX - 1, y0, bz0, midX + 1, y0 + 2, bz0, 0);
        b.box(bx1, y0, midZ - 1, bx1, y0 + 2, midZ + 1, 0);
        // furniture: a few crates per floor (destructible cover)
        for (let f = 0; f < floors; f++) {
          const fy = y0 + f * 4;
          b.box(bx1 - 3, fy, bz1 - 2, bx1 - 2, fy, bz1 - 1, B.crate);
          const n = f === 0 ? 2 : 1 + (rand() < 0.5 ? 1 : 0);
          lootRect(bx0 + 5, bz0 + 4, bx1 - 3, bz1 - 3, fy, n, f >= 6 ? 2 : 1);
        }
        loot.push({ x: midX + 0.5, y: top + 1, z: midZ + 0.5, tier: floors > 8 ? 3 : 2 });
        if (floors >= 9 && rand() < 0.5) {
          vehicles.push({ x: midX + 0.5, y: top + 2, z: midZ + 0.5, yaw: 0, type: 'helicopter' });
        }
        structures.push(b.build('building'));
        // parked car on the street beside the lot
        if (rand() < 0.35) {
          vehicles.push({ x: lx1 + 3.5, y: cityY + 1.5, z: lz0 + 8 + rand() * 12, yaw: 0, type: rand() < 0.8 ? 'sedan' : 'truck_4x4' });
        }
      }
    }
    // sky bridges between neighbouring tall buildings
    for (const [key, a] of heights) {
      const [gx, gz] = key.split(',').map(Number) as [number, number];
      const nb = heights.get(`${gx + 1},${gz}`);
      if (!nb || a.floors < 4 || nb.floors < 4 || rand() > 0.35) continue;
      const fy = cityY + 1 + 3 * 4; // floor 3
      const zc = Math.floor((Math.max(a.z0, nb.z0) + Math.min(a.z1, nb.z1)) / 2);
      const b = new Builder();
      b.box(a.x1, fy - 1, zc - 1, nb.x0, fy - 1, zc + 1, B.concrete);
      b.box(a.x1 + 1, fy, zc - 2, nb.x0 - 1, fy + 2, zc - 2, B.glass);
      b.box(a.x1 + 1, fy, zc + 2, nb.x0 - 1, fy + 2, zc + 2, B.glass);
      b.box(a.x1 + 1, fy + 3, zc - 2, nb.x0 - 1, fy + 3, zc + 2, B.concrete);
      b.box(a.x1, fy, zc - 1, a.x1, fy + 2, zc + 1, 0);
      b.box(nb.x0, fy, zc - 1, nb.x0, fy + 2, zc + 1, 0);
      structures.push(b.build('skybridge'));
      loot.push({ x: (a.x1 + nb.x0) / 2, y: fy, z: zc + 0.5, tier: 2 });
    }
  }

  // ------------------------------------------------------------------ Industrial port & airfield
  for (const port of regionsOf('industrial')) {
    const py = 44;
    const horiz = Math.abs(port.x) > Math.abs(port.z);
    const dirX = horiz ? Math.sign(port.x) : 0, dirZ = horiz ? 0 : Math.sign(port.z);
    const cx = Math.round(port.x), cz = Math.round(port.z);
    // find the coast: march seawards until the natural terrain is underwater
    let coast = 60;
    for (let d = 40; d < 420; d += 4) {
      if (nat(cx + dirX * d, cz + dirZ * d) < WATER_LEVEL - 1) { coast = d; break; }
      coast = d;
    }
    const along = (d: number, s: number): [number, number] => horiz ? [cx + dirX * d, cz + s] : [cx + s, cz + dirZ * d];
    // yard pad spans from 40 inland to the coastline
    const [ax, az] = along(-50, -70), [bx, bz] = along(coast - 2, 70);
    pads.push({ minX: Math.min(ax, bx), minZ: Math.min(az, bz), maxX: Math.max(ax, bx), maxZ: Math.max(az, bz), y: py, blend: 12, surface: B.concrete });
    pois.push({ name: 'Industrial Port', kind: 'port', x: cx + dirX * coast * 0.5, z: cz + dirZ * coast * 0.5 });
    const b = new Builder();
    // container yard
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 6; col++) {
        const d0 = -20 + row * 11, s0 = -55 + col * 12;
        if (d0 + 8 > coast - 6) continue;
        const stack = ri(1, 3);
        const [x0, z0] = along(d0, s0), [x1, z1] = along(d0 + 7, s0 + 2);
        for (let k = 0; k < stack; k++) {
          const c = pick([B.container_red, B.container_blue, B.container_green]);
          const y0 = py + 1 + k * 3;
          b.box(x0, y0, z0, x1, y0 + 2, z1, c);
          if (k === 0 && rand() < 0.4) {
            // open container with loot inside
            const [ix0, iz0] = along(d0, s0 + 1), [ix1, iz1] = along(d0 + 6, s0 + 1);
            b.box(ix0, y0, iz0, ix1, y0 + 1, iz1, 0);
            loot.push({ x: (ix0 + ix1) / 2 + 0.5, y: y0, z: (iz0 + iz1) / 2 + 0.5, tier: 2 });
          }
        }
        if (stack < 3) loot.push({ x: (x0 + x1) / 2 + 0.5, y: py + 1 + stack * 3, z: (z0 + z1) / 2 + 0.5, tier: 1 });
      }
    }
    // warehouses
    for (const s0 of [-62, 30]) {
      const [x0, z0] = along(-46, s0), [x1, z1] = along(-24, s0 + 26);
      const X0 = Math.min(x0, x1), X1 = Math.max(x0, x1), Z0 = Math.min(z0, z1), Z1 = Math.max(z0, z1);
      b.walls(X0, py + 1, Z0, X1, py + 9, Z1, B.brick);
      b.box(X0, py + 10, Z0, X1, py + 10, Z1, B.steel);
      b.box(X0 + 1, py + 7, Z0 + 1, X1 - 1, py + 7, Z0 + 1, B.glass);
      const mx = Math.floor((X0 + X1) / 2), mz = Math.floor((Z0 + Z1) / 2);
      b.box(mx - 2, py + 1, Z0, mx + 2, py + 5, Z0, 0);
      b.box(mx - 2, py + 1, Z1, mx + 2, py + 5, Z1, 0);
      for (let i = 0; i < 4; i++) b.box(X0 + 3 + i * 5, py + 1, Z0 + 3, X0 + 4 + i * 5, py + 2 + (i % 2), Z0 + 4, B.crate);
      lootRect(X0 + 2, Z0 + 2, X1 - 2, Z1 - 2, py + 1, 6, 1);
      vehicles.push({ x: mx + 0.5, y: py + 1.5, z: mz + 0.5, yaw: 0, type: 'truck_4x4' });
    }
    // fuel tanks
    for (let i = 0; i < 3; i++) {
      const [tx, tz] = along(-40 + i * 2, -10 + i * 11);
      b.cylinder(tx + (horiz ? 0 : 0), tz, 4, py + 1, py + 9, B.paint_white);
      b.cylinder(tx, tz, 4, py + 10, py + 10, B.steel);
    }
    // dock and crane at the coast
    const [d0x, d0z] = along(coast - 4, -3), [d1x, d1z] = along(coast + 34, 3);
    b.box(Math.min(d0x, d1x), WATER_LEVEL + 1, Math.min(d0z, d1z), Math.max(d0x, d1x), WATER_LEVEL + 1, Math.max(d0z, d1z), B.planks);
    for (let d = coast; d <= coast + 34; d += 5) {
      for (const s of [-3, 3]) { const [px, pz] = along(d, s); b.box(px, WATER_LEVEL - 12, pz, px, WATER_LEVEL, pz, B.log); }
    }
    const [crx, crz] = along(coast - 8, 10);
    b.box(crx - 1, py + 1, crz - 1, crx + 1, py + 24, crz + 1, B.steel);
    const [arx, arz] = along(coast + 22, 10);
    b.box(Math.min(crx, arx), py + 25, Math.min(crz, arz), Math.max(crx, arx), py + 26, Math.max(crz, arz), B.container_red);
    b.box(arx, py + 12, arz, arx, py + 24, arz, B.grate);
    loot.push({ x: crx + 0.5, y: py + 27, z: crz + 0.5, tier: 3 });
    for (const s of [-8, 8]) { const [bx2, bz2] = along(coast + 14, s); vehicles.push({ x: bx2 + 0.5, y: WATER_LEVEL + 1, z: bz2 + 0.5, yaw: horiz ? Math.PI / 2 : 0, type: 'speedboat' }); }
    structures.push(b.build('port'));

    // airfield inland, runway perpendicular to the coast direction
    const ab = new Builder();
    const ay = py;
    const [rcx, rcz] = along(-120, 0);
    const len = 130, wid = 7;
    const rx0 = horiz ? rcx - wid : rcx - len, rx1 = horiz ? rcx + wid : rcx + len;
    const rz0 = horiz ? rcz - len : rcz - wid, rz1 = horiz ? rcz + len : rcz + wid;
    pads.push({ minX: rx0 - 30, minZ: rz0 - 30, maxX: rx1 + 30, maxZ: rz1 + 30, y: ay, blend: 16, surface: B.grass });
    ab.box(rx0, ay, rz0, rx1, ay, rz1, B.runway);
    for (let t = -len; t < len; t += 10) {
      if (horiz) ab.box(rcx, ay, rcz + t, rcx, ay, rcz + t + 5, B.road_line);
      else ab.box(rcx + t, ay, rcz, rcx + t + 5, ay, rcz, B.road_line);
    }
    // hangar
    const [hx, hz] = horiz ? [rcx - wid - 22, rcz] : [rcx, rcz - wid - 22];
    ab.walls(hx - 12, ay + 1, hz - 10, hx + 12, ay + 10, hz + 10, B.steel);
    ab.box(hx - 12, ay + 11, hz - 10, hx + 12, ay + 11, hz + 10, B.steel);
    if (horiz) ab.box(hx + 12, ay + 1, hz - 7, hx + 12, ay + 8, hz + 7, 0);
    else ab.box(hx - 7, ay + 1, hz + 10, hx + 7, ay + 8, hz + 10, 0);
    vehicles.push({ x: hx + 0.5, y: ay + 2, z: hz + 0.5, yaw: 0, type: 'helicopter' });
    lootRect(hx - 10, hz - 8, hx + 10, hz + 8, ay + 1, 5, 2);
    // control tower with spiral stairs
    const [ctx, ctz] = horiz ? [rcx - wid - 10, rcz + 40] : [rcx + 40, rcz - wid - 10];
    ab.walls(ctx - 3, ay + 1, ctz - 3, ctx + 3, ay + 17, ctz + 3, B.concrete);
    ab.box(ctx - 3, ay + 14, ctz - 3, ctx + 3, ay + 16, ctz + 3, B.glass);
    ab.box(ctx - 2, ay + 14, ctz - 2, ctx + 2, ay + 16, ctz + 2, 0);
    ab.box(ctx - 3, ay + 18, ctz - 3, ctx + 3, ay + 18, ctz + 3, B.concrete);
    ab.box(ctx - 2, ay + 13, ctz - 2, ctx + 2, ay + 13, ctz + 2, B.tile_floor);
    ab.box(ctx - 1, ay + 13, ctz - 1, ctx + 1, ay + 13, ctz + 1, 0);
    spiralStairs(ab, ctx, ctz, ay + 1, 13, B.planks, B.log);
    ab.box(ctx, ay + 1, ctz - 3, ctx, ay + 3, ctz - 3, 0);
    ab.box(ctx - 1, ay + 1, ctz - 3, ctx - 1, ay + 3, ctz - 3, 0);
    loot.push({ x: ctx + 2.5, y: ay + 14, z: ctz + 2.5, tier: 3 });
    structures.push(ab.build('airfield'));
    pois.push({ name: 'Airfield', kind: 'airfield', x: rcx, z: rcz });
  }

  // ------------------------------------------------------------------ Military base + vault (first canyon region)
  const canyons = regionsOf('canyon');
  for (let ci = 0; ci < canyons.length; ci++) {
    const site = canyons[ci]!;
    const mx = Math.round(site.x), mz = Math.round(site.z);
    if (ci === 0) {
      const my = Math.max(48, Math.min(66, nat(mx, mz)));
      const R = 52;
      pads.push({ minX: mx - R, minZ: mz - R, maxX: mx + R, maxZ: mz + R, y: my, blend: 14, surface: B.gravel });
      pois.push({ name: 'Military Base', kind: 'military', x: mx, z: mz });
      const b = new Builder();
      // sandbag perimeter with four gates
      b.walls(mx - R + 2, my + 1, mz - R + 2, mx + R - 2, my + 2, mz + R - 2, B.sandbag);
      b.box(mx - 3, my + 1, mz - R + 2, mx + 3, my + 2, mz - R + 2, 0);
      b.box(mx - 3, my + 1, mz + R - 2, mx + 3, my + 2, mz + R - 2, 0);
      b.box(mx - R + 2, my + 1, mz - 3, mx - R + 2, my + 2, mz + 3, 0);
      b.box(mx + R - 2, my + 1, mz - 3, mx + R - 2, my + 2, mz + 3, 0);
      // bunkers
      const bunkers: [number, number][] = [[-30, -30], [30, -30], [-30, 30], [30, 30]];
      for (const [ox2, oz2] of bunkers) {
        const x0 = mx + ox2 - 6, z0 = mz + oz2 - 5, x1 = mx + ox2 + 6, z1 = mz + oz2 + 5;
        b.box(x0, my + 1, z0, x1, my + 5, z1, B.bunker);
        b.box(x0 + 1, my + 1, z0 + 1, x1 - 1, my + 4, z1 - 1, 0);
        b.box(x0 + 2, my + 3, z0, x1 - 2, my + 3, z0, 0); // firing slit
        b.box(x0 + 2, my + 3, z1, x1 - 2, my + 3, z1, 0);
        b.box(mx + ox2 - 1, my + 1, oz2 < 0 ? z1 : z0, mx + ox2 + 1, my + 3, oz2 < 0 ? z1 : z0, 0);
        lootRect(x0 + 2, z0 + 2, x1 - 2, z1 - 2, my + 1, 3, 3);
        guards.push({ x: mx + ox2 + 0.5, y: my + 1, z: (oz2 < 0 ? z1 : z0) + (oz2 < 0 ? 2.5 : -1.5) });
      }
      // radar tower
      const rx = mx + 12, rz = mz - 8;
      for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) b.box(rx + dx, my + 1, rz + dz, rx + dx, my + 22, rz + dz, B.steel);
      for (let y = my + 4; y < my + 22; y += 6) b.walls(rx - 1, y, rz - 1, rx + 1, y, rz + 1, B.grate);
      b.box(rx - 2, my + 23, rz - 2, rx + 2, my + 23, rz + 2, B.grate);
      b.box(rx - 4, my + 25, rz, rx + 4, my + 28, rz, B.paint_white);
      b.box(rx, my + 24, rz, rx, my + 25, rz, B.steel);
      // underground vault reached by a stair shaft
      const vx = mx - 8, vz = mz + 6;
      const vy = my - 12;
      b.box(vx - 8, vy - 1, vz - 8, vx + 8, vy + 6, vz + 8, B.steel);
      b.box(vx - 7, vy, vz - 7, vx + 7, vy + 4, vz + 7, 0);
      for (const lx of [-4, 4]) for (const lz of [-4, 4]) b.set(vx + lx, vy + 5, vz + lz, B.lamp);
      lootRect(vx - 6, vz - 6, vx + 6, vz + 6, vy, 7, 4);
      for (let i = 0; i < 12; i++) {
        b.box(vx - 1, vy + 12 - i, vz - 8 - 12 + i, vx + 1, my + 3, vz - 8 - 12 + i, 0);
        b.box(vx - 1, vy + 11 - i, vz - 8 - 12 + i, vx + 1, vy + 11 - i, vz - 8 - 12 + i, B.bunker);
      }
      b.box(vx - 1, vy, vz - 8, vx + 1, vy + 3, vz - 8, 0);
      b.box(vx - 2, my + 1, vz - 21, vx + 2, my + 3, vz - 21, B.bunker);
      b.box(vx - 1, my + 1, vz - 21, vx + 1, my + 2, vz - 21, 0);
      pois.push({ name: 'Underground Vault', kind: 'vault', x: vx, z: vz });
      // helipad
      b.box(mx - 4, my, mz + 18, mx + 4, my, mz + 26, B.concrete);
      b.box(mx - 2, my, mz + 20, mx - 2, my, mz + 24, B.paint_white);
      b.box(mx + 2, my, mz + 20, mx + 2, my, mz + 24, B.paint_white);
      b.box(mx - 2, my, mz + 22, mx + 2, my, mz + 22, B.paint_white);
      vehicles.push({ x: mx + 0.5, y: my + 2, z: mz + 22.5, yaw: 0, type: 'helicopter' });
      vehicles.push({ x: mx - 18.5, y: my + 1.5, z: mz + 0.5, yaw: 0, type: 'armored' });
      vehicles.push({ x: mx + 22.5, y: my + 1.5, z: mz + 10.5, yaw: 0, type: 'truck_4x4' });
      guards.push({ x: mx + 0.5, y: my + 1, z: mz - R + 6 }, { x: mx + 0.5, y: my + 1, z: mz + R - 6 }, { x: rx + 0.5, y: my + 24, z: rz + 0.5 });
      structures.push(b.build('military'));
    } else {
      // canyon outposts: small adobe ruins on mesa tops
      for (let k = 0; k < 3; k++) {
        const a = rand() * Math.PI * 2, r = 60 + rand() * 100;
        const x = Math.round(mx + Math.cos(a) * r), z = Math.round(mz + Math.sin(a) * r);
        const y = nat(x, z);
        if (y <= WATER_LEVEL + 1) continue;
        pads.push({ minX: x - 6, minZ: z - 6, maxX: x + 6, maxZ: z + 6, y, blend: 4, surface: B.red_sand });
        const b = new Builder();
        b.walls(x - 4, y + 1, z - 4, x + 4, y + 4, z + 4, B.sandstone);
        b.box(x - 4, y + 5, z - 4, x + 4, y + 5, z + 4, B.sandstone);
        b.box(x, y + 1, z - 4, x, y + 2, z - 4, 0);
        b.box(x - 4, y + 3, z, x - 4, y + 3, z + 1, 0);
        lootRect(x - 3, z - 3, x + 3, z + 3, y + 1, 2, 2);
        structures.push(b.build('outpost'));
      }
    }
  }

  // ------------------------------------------------------------------ Alpine watchtowers & forest cabins
  const tower = (x: number, z: number, tier: number) => {
    const y = nat(x, z);
    if (y <= WATER_LEVEL + 1) return;
    const b = new Builder();
    const top = y + 14;
    for (const [dx, dz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]] as const) b.box(x + dx, y - 3, z + dz, x + dx, top + 3, z + dz, B.log);
    b.box(x - 2, top, z - 2, x + 2, top, z + 2, B.planks);
    b.walls(x - 2, top + 1, z - 2, x + 2, top + 1, z + 2, B.fence);
    b.box(x - 2, top + 4, z - 2, x + 2, top + 4, z + 2, B.planks);
    b.box(x - 2, y - 2, z - 2, x + 2, y, z + 2, B.planks); // foundation
    spiralStairs(b, x, z, y + 1, top - y, B.planks, B.log);
    b.set(x + [-1, 0, 1, 1, 1, 0, -1, -1][(top - y - 1) % 8]!, top, z + [-1, -1, -1, 0, 1, 1, 1, 0][(top - y - 1) % 8]!, 0);
    loot.push({ x: x + 1.5, y: top + 1, z: z + 1.5, tier });
    structures.push(b.build('watchtower'));
    pois.push({ name: 'Watchtower', kind: 'tower', x, z });
  };
  const cabin = (x: number, z: number) => {
    const y = nat(x, z);
    if (y <= WATER_LEVEL + 1) return;
    pads.push({ minX: x - 5, minZ: z - 5, maxX: x + 5, maxZ: z + 5, y, blend: 3, surface: B.dirt });
    const b = new Builder();
    b.walls(x - 3, y + 1, z - 3, x + 3, y + 4, z + 3, B.planks);
    for (const [dx, dz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]] as const) b.box(x + dx, y + 1, z + dz, x + dx, y + 4, z + dz, B.log);
    b.box(x - 4, y + 5, z - 4, x + 4, y + 5, z + 4, B.roof);
    b.box(x - 2, y + 6, z - 2, x + 2, y + 6, z + 2, B.roof);
    b.box(x, y + 1, z - 3, x, y + 2, z - 3, 0);
    b.box(x + 3, y + 2, z - 1, x + 3, y + 3, z + 1, B.glass);
    b.box(x - 3, y + 2, z - 1, x - 3, y + 3, z + 1, B.glass);
    lootRect(x - 2, z - 1, x + 2, z + 2, y + 1, 2, 1);
    structures.push(b.build('cabin'));
  };
  for (const r of regionsOf('alpine')) {
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + rand(), d = 50 + rand() * 120;
      tower(Math.round(r.x + Math.cos(a) * d), Math.round(r.z + Math.sin(a) * d), 2);
    }
    pois.push({ name: 'Alpine Ridge', kind: 'region', x: r.x, z: r.z });
  }
  for (const r of regionsOf('pine_forest')) {
    tower(Math.round(r.x + 20), Math.round(r.z - 15), 2);
    for (let k = 0; k < 5; k++) {
      const a = rand() * Math.PI * 2, d = 40 + rand() * 150;
      cabin(Math.round(r.x + Math.cos(a) * d), Math.round(r.z + Math.sin(a) * d));
    }
    pois.push({ name: 'Pine Forest', kind: 'region', x: r.x, z: r.z });
  }

  // ------------------------------------------------------------------ Plains farms / villages
  for (const r of regionsOf('plains')) {
    pois.push({ name: 'Meadow Village', kind: 'village', x: r.x, z: r.z });
    for (let k = 0; k < 6; k++) {
      const a = rand() * Math.PI * 2, d = 20 + rand() * 120;
      const x = Math.round(r.x + Math.cos(a) * d), z = Math.round(r.z + Math.sin(a) * d);
      const y = nat(x, z);
      if (y <= WATER_LEVEL + 1) continue;
      pads.push({ minX: x - 7, minZ: z - 7, maxX: x + 7, maxZ: z + 7, y, blend: 5, surface: B.grass });
      const b = new Builder();
      const w = pick([B.brick, B.planks, B.paint_white]);
      b.box(x - 5, y, z - 4, x + 5, y, z + 4, B.planks);
      b.walls(x - 5, y + 1, z - 4, x + 5, y + 4, z + 4, w);
      b.box(x - 6, y + 5, z - 5, x + 6, y + 5, z + 5, B.roof);
      b.box(x - 4, y + 6, z - 3, x + 4, y + 6, z + 3, B.roof);
      b.box(x - 2, y + 7, z - 1, x + 2, y + 7, z + 1, B.roof);
      b.box(x, y + 1, z - 4, x + 1, y + 2, z - 4, 0);
      b.box(x - 5, y + 2, z - 2, x - 5, y + 3, z + 2, B.glass);
      b.box(x + 5, y + 2, z - 2, x + 5, y + 3, z + 2, B.glass);
      b.box(x - 3, y + 2, z + 4, x + 3, y + 3, z + 4, B.glass);
      b.walls(x - 7, y + 1, z - 7, x + 7, y + 1, z + 7, B.fence);
      b.box(x, y + 1, z - 7, x + 1, y + 1, z - 7, 0);
      lootRect(x - 4, z - 3, x + 4, z + 3, y + 1, 3, 1);
      structures.push(b.build('house'));
      if (rand() < 0.5) vehicles.push({ x: x + 9.5, y: y + 1.5, z: z + 0.5, yaw: 0, type: rand() < 0.5 ? 'dirt_bike' : 'truck_4x4' });
    }
  }

  // ------------------------------------------------------------------ Archipelago lighthouses & docks
  for (const r of regionsOf('archipelago')) {
    let found: [number, number, number] | null = null;
    for (let rad = 0; rad < 240 && !found; rad += 8) {
      for (let a = 0; a < 16; a++) {
        const x = Math.round(r.x + Math.cos((a / 16) * Math.PI * 2) * rad), z = Math.round(r.z + Math.sin((a / 16) * Math.PI * 2) * rad);
        if (Math.abs(x) > MAP_HALF - 40 || Math.abs(z) > MAP_HALF - 40) continue;
        const h = nat(x, z);
        if (h >= WATER_LEVEL + 3) { found = [x, h, z]; break; }
      }
    }
    pois.push({ name: 'Coastal Archipelago', kind: 'region', x: r.x, z: r.z });
    if (!found) continue;
    const [x, y, z] = found;
    pads.push({ minX: x - 6, minZ: z - 6, maxX: x + 6, maxZ: z + 6, y, blend: 4, surface: B.grass });
    const b = new Builder();
    const top = y + 24;
    for (let yy = y + 1; yy <= top; yy++) b.walls(x - 3, yy, z - 3, x + 3, yy, z + 3, Math.floor((yy - y) / 4) % 2 ? B.paint_red : B.paint_white);
    b.box(x - 2, y + 1, z - 2, x + 2, top, z + 2, 0);
    spiralStairs(b, x, z, y + 1, top - y, B.planks, B.log);
    b.box(x - 3, top + 1, z - 3, x + 3, top + 1, z + 3, B.concrete);
    b.box(x - 1, top + 1, z - 1, x + 1, top + 1, z + 1, 0);
    b.walls(x - 2, top + 2, z - 2, x + 2, top + 4, z + 2, B.glass);
    b.box(x, top + 2, z, x, top + 2, z, B.lamp);
    b.box(x - 3, top + 5, z - 3, x + 3, top + 5, z + 3, B.paint_red);
    b.box(x, y + 1, z - 3, x, y + 2, z - 3, 0);
    loot.push({ x: x + 1.5, y: top + 2, z: z + 1.5, tier: 3 });
    // short dock towards the nearest water
    let best: [number, number] = [1, 0];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (nat(x + dx * 16, z + dz * 16) < nat(x + best[0] * 16, z + best[1] * 16)) best = [dx, dz];
    for (let d = 5; d < 26; d++) {
      const px = x + best[0] * d, pz = z + best[1] * d;
      b.box(px - (best[1] ? 1 : 0), WATER_LEVEL + 1, pz - (best[0] ? 1 : 0), px + (best[1] ? 1 : 0), WATER_LEVEL + 1, pz + (best[0] ? 1 : 0), B.planks);
      if (d % 5 === 0) b.box(px, WATER_LEVEL - 8, pz, px, WATER_LEVEL, pz, B.log);
    }
    vehicles.push({ x: x + best[0] * 22 + best[1] * 3 + 0.5, y: WATER_LEVEL + 1, z: z + best[1] * 22 + best[0] * 3 + 0.5, yaw: 0, type: 'speedboat' });
    structures.push(b.build('lighthouse'));
    pois.push({ name: 'Lighthouse', kind: 'lighthouse', x, z });
  }

  // ------------------------------------------------------------------ Spatial index
  const sIndex = new Map<number, number[]>();
  const pIndex = new Map<number, number[]>();
  const addIdx = (m: Map<number, number[]>, i: number, x0: number, z0: number, x1: number, z1: number) => {
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
      for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
        const k = cellKey(cx, cz);
        let a = m.get(k);
        if (!a) m.set(k, (a = []));
        a.push(i);
      }
  };
  structures.forEach((s, i) => addIdx(sIndex, i, s.minX, s.minZ, s.maxX, s.maxZ));
  pads.forEach((p, i) => addIdx(pIndex, i, p.minX - p.blend, p.minZ - p.blend, p.maxX + p.blend, p.maxZ + p.blend));
  const empty: number[] = [];
  return {
    roads, pads, structures, loot, vehicles, pois, guards,
    structuresInCell: (cx, cz) => sIndex.get(cellKey(cx, cz)) ?? empty,
    padsInCell: (cx, cz) => pIndex.get(cellKey(cx, cz)) ?? empty,
  };
}

export const LAYOUT_CELL = CELL;
