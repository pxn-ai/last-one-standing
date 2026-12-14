import { CHUNK_HEIGHT, MAP_HALF, SNOW_LINE, WATER_LEVEL } from '../constants';
import { B } from '../data/blocks';
import { BIOME_BY_ID, BIOMES, type BiomeId } from '../data/biomes';
import { lerp } from '../math';
import { hash2, hash3 } from '../noise';
import { buildLayout, LAYOUT_CELL, type WorldLayout } from './layout';
import { TerrainBase } from './regions';

export interface ColumnInfo {
  h: number;
  biome: BiomeId;
  surface: number;
  sub: number;
  /** 0 none, 1 gravel road, 2 asphalt road */
  road: number;
  /** Bridge deck y when a road crosses water, else -1 */
  bridgeY: number;
  roadEdge: boolean;
  /** Flattened by a structure pad or road: no trees/foliage. */
  flat: boolean;
}

export interface GeneratedRegion {
  blocks: Uint8Array;
  /** Foliage instances: x, y, z (local), type */
  foliage: number[];
  /** Top solid y per column (sx*sz) */
  heights: Int16Array;
  biomes: Uint8Array;
}

const H = CHUNK_HEIGHT;

export class WorldGenerator {
  readonly base: TerrainBase;
  readonly layout: WorldLayout;
  readonly seed: number;

  constructor(seed: number) {
    this.seed = seed;
    this.base = new TerrainBase(seed);
    this.layout = buildLayout(this.base);
  }

  column(x: number, z: number): ColumnInfo {
    const nat = this.base.natural(x, z);
    let h = nat.h;
    let biome = nat.biome;
    const bd = BIOME_BY_ID[biome];
    let surface = bd.surface;
    let sub = bd.subsurface;
    let road = 0, bridgeY = -1, roadEdge = false, flat = false;

    // ---- roads
    for (const r of this.layout.roads) {
      const dx = r.bx - r.ax, dz = r.bz - r.az;
      const len2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((x + 0.5 - r.ax) * dx + (z + 0.5 - r.az) * dz) / len2));
      const px = r.ax + t * dx, pz = r.az + t * dz;
      const d = Math.hypot(x + 0.5 - px, z + 0.5 - pz);
      if (d > r.half + 5) continue;
      const centre = this.base.natural(Math.floor(px), Math.floor(pz));
      if (centre.h < WATER_LEVEL + 1) {
        if (d <= r.half) { bridgeY = WATER_LEVEL + 2; road = 1; roadEdge = d > r.half - 1; flat = true; }
        continue;
      }
      if (d <= r.half) {
        h = centre.h;
        road = centre.region === 'metropolis' || centre.region === 'industrial' ? 2 : 1;
        surface = road === 2 ? B.asphalt : B.gravel;
        sub = B.stone;
        flat = true;
      } else {
        const t2 = (d - r.half) / 5;
        h = Math.round(lerp(centre.h, h, t2 * t2));
        if (t2 < 0.6) flat = true;
      }
    }

    // ---- structure pads (cities, bases, houses)
    const cx = Math.floor(x / LAYOUT_CELL), cz = Math.floor(z / LAYOUT_CELL);
    for (const pi of this.layout.padsInCell(cx, cz)) {
      const p = this.layout.pads[pi]!;
      const ddx = Math.max(p.minX - x, 0, x - p.maxX), ddz = Math.max(p.minZ - z, 0, z - p.maxZ);
      const d = Math.hypot(ddx, ddz);
      if (d === 0) {
        h = p.y; surface = p.surface; sub = B.stone; flat = true; road = 0; bridgeY = -1;
        if (biome === 'ocean' || biome === 'beach' || biome === 'river') biome = 'plains';
      } else if (d < p.blend) {
        const t = d / p.blend;
        h = Math.round(lerp(p.y, h, t * t * (3 - 2 * t)));
        flat = true;
      }
    }
    if (h <= WATER_LEVEL && !flat && biome !== 'ocean' && biome !== 'river' && biome !== 'archipelago') biome = 'beach';
    return { h, biome, surface, sub, road, bridgeY, roadEdge, flat };
  }

  /**
   * Generate a box of columns [x0, x0+sx) x [z0, z0+sz), full height. Trees and structures that
   * overlap the box from outside are included, so adjacent regions always match seamlessly.
   */
  generateRegion(x0: number, z0: number, sx: number, sz: number, wantFoliage = true): GeneratedRegion {
    const M = 3;
    const W = sx + 2 * M, D = sz + 2 * M;
    const cols: ColumnInfo[] = new Array(W * D);
    for (let i = 0; i < W; i++) for (let k = 0; k < D; k++) cols[i * D + k] = this.column(x0 - M + i, z0 - M + k);
    const col = (lx: number, lz: number) => cols[(lx + M) * D + (lz + M)]!;

    const blocks = new Uint8Array(sx * sz * H);
    const heights = new Int16Array(sx * sz);
    const biomes = new Uint8Array(sx * sz);
    const n = this.base.n3;
    const outside = (x: number, z: number) => Math.abs(x + 0.5) > MAP_HALF + 96 || Math.abs(z + 0.5) > MAP_HALF + 96;

    for (let lx = 0; lx < sx; lx++) {
      for (let lz = 0; lz < sz; lz++) {
        const wx = x0 + lx, wz = z0 + lz;
        const c = col(lx, lz);
        const base = (lx * sz + lz) * H;
        const hh = c.h;
        heights[lx * sz + lz] = hh;
        biomes[lx * sz + lz] = BIOME_BY_ID[c.biome].index;
        if (outside(wx, wz)) {
          for (let y = 0; y <= WATER_LEVEL; y++) blocks[base + y] = y === 0 ? B.bedrock : y < 18 ? B.stone : B.water;
          continue;
        }
        let maxDiff = 0;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) maxDiff = Math.max(maxDiff, Math.abs(col(lx + dx, lz + dz).h - hh));
        let surface = c.surface, sub = c.sub;
        const steep = maxDiff >= 3 && !c.flat;
        if (c.biome === 'alpine' || c.biome === 'pine_forest' || c.biome === 'snow_peaks') {
          if (steep) surface = sub = B.stone;
          if (hh > SNOW_LINE - 6 + hash2(this.seed, wx, wz) * 6 && !steep) surface = B.snow;
        }
        if (hh < WATER_LEVEL && !c.flat) {
          surface = hh < WATER_LEVEL - 6 ? B.gravel : c.biome === 'river' ? (hash2(this.seed + 7, wx, wz) < 0.5 ? B.mud : B.sand) : B.sand;
          sub = B.sand;
        }
        const canyon = c.biome === 'canyon';
        for (let y = 0; y <= hh; y++) {
          let b: number;
          if (y === 0) b = B.bedrock;
          else if (y === hh) b = surface;
          else if (y > hh - 4) b = sub;
          else b = B.stone;
          if (canyon && y > 40 && y < hh && !c.flat) b = [B.terracotta, B.terracotta_dark, B.sandstone, B.terracotta][Math.floor(y / 3) % 4]!;
          if (canyon && y === hh && steep && !c.flat) b = [B.terracotta, B.terracotta_dark, B.sandstone, B.terracotta][Math.floor(y / 3) % 4]!;
          blocks[base + y] = b;
        }
        // spaghetti caves
        const caveTop = hh - 6;
        if (!c.flat || hh > 60) {
          for (let y = 5; y < caveTop; y++) {
            const a = n.noise3(wx / 46, y / 30, wz / 46);
            if (a * a > 0.02) continue;
            const b2 = n.noise3(wx / 46 + 97, y / 30 + 13, wz / 46 - 41);
            if (a * a + b2 * b2 < 0.011) blocks[base + y] = y < 12 ? B.water : B.air;
          }
        }
        for (let y = hh + 1; y <= WATER_LEVEL; y++) blocks[base + y] = B.water;
        if (c.bridgeY > 0) {
          blocks[base + c.bridgeY] = B.planks;
          if (c.roadEdge) blocks[base + c.bridgeY + 1] = B.fence;
          if ((wx + wz) % 7 === 0) for (let y = Math.max(1, hh); y < c.bridgeY; y++) blocks[base + y] = B.log;
        }
      }
    }

    const set = (x: number, y: number, z: number, b: number, onlyAir = false) => {
      const lx = x - x0, lz = z - z0;
      if (lx < 0 || lz < 0 || lx >= sx || lz >= sz || y < 0 || y >= H) return;
      const i = (lx * sz + lz) * H + y;
      if (onlyAir && blocks[i] !== B.air) return;
      blocks[i] = b;
    };

    // ---- trees (roots may be up to M blocks outside the region)
    for (let i = 0; i < W; i++) {
      for (let k = 0; k < D; k++) {
        const c = cols[i * D + k]!;
        if (c.flat || c.h <= WATER_LEVEL) continue;
        const bd = BIOME_BY_ID[c.biome];
        if (bd.trees === 'none') continue;
        const wx = x0 - M + i, wz = z0 - M + k;
        if (outside(wx, wz)) continue;
        if (hash2(this.seed ^ 0x51ed, wx, wz) >= bd.treeDensity) continue;
        if (c.surface !== B.grass && c.surface !== B.red_sand && c.surface !== B.snow) continue;
        const y = c.h + 1;
        const r = hash2(this.seed ^ 0x77, wx, wz);
        if (bd.trees === 'cactus') {
          const th = 2 + Math.floor(r * 3);
          for (let t = 0; t < th; t++) set(wx, y + t, wz, B.cactus);
        } else if (bd.trees === 'pine') {
          const th = 7 + Math.floor(r * 5);
          for (let t = 0; t < th; t++) set(wx, y + t, wz, B.log);
          for (let t = 4; t <= th + 1; t++) {
            const rad = Math.max(0, Math.round(((th + 1 - t) / (th - 3)) * 2.3 - (t % 2) * 0.6));
            for (let dx = -rad; dx <= rad; dx++) for (let dz = -rad; dz <= rad; dz++) {
              if (Math.abs(dx) + Math.abs(dz) > rad + 1) continue;
              // keep a walkable gap under the canopy on slopes
              const n = i + dx >= 0 && i + dx < W && k + dz >= 0 && k + dz < D ? cols[(i + dx) * D + (k + dz)] : undefined;
              if (n && y + t - n.h < 4 && (dx || dz)) continue;
              set(wx + dx, y + t, wz + dz, B.pine_leaves, true);
            }
          }
        } else {
          const th = 4 + Math.floor(r * 2);
          for (let t = 0; t < th; t++) set(wx, y + t, wz, B.log);
          for (let dy = th - 2; dy <= th + 1; dy++) {
            const rad = dy >= th ? 1 : 2;
            for (let dx = -rad; dx <= rad; dx++) for (let dz = -rad; dz <= rad; dz++) {
              if (rad === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2 && hash3(this.seed, wx + dx, dy, wz + dz) < 0.6) continue;
              set(wx + dx, y + dy, wz + dz, B.oak_leaves, true);
            }
          }
        }
      }
    }

    // ---- structures
    const seen = new Set<number>();
    for (let cx = Math.floor(x0 / LAYOUT_CELL); cx <= Math.floor((x0 + sx - 1) / LAYOUT_CELL); cx++) {
      for (let cz = Math.floor(z0 / LAYOUT_CELL); cz <= Math.floor((z0 + sz - 1) / LAYOUT_CELL); cz++) {
        for (const si of this.layout.structuresInCell(cx, cz)) {
          if (seen.has(si)) continue;
          seen.add(si);
          const s = this.layout.structures[si]!;
          if (s.maxX < x0 || s.minX >= x0 + sx || s.maxZ < z0 || s.minZ >= z0 + sz) continue;
          const ops = s.ops;
          for (let o = 0; o < ops.length; o += 7) {
            const ax = Math.max(ops[o]!, x0), bx = Math.min(ops[o + 3]!, x0 + sx - 1);
            if (ax > bx) continue;
            const az = Math.max(ops[o + 2]!, z0), bz = Math.min(ops[o + 5]!, z0 + sz - 1);
            if (az > bz) continue;
            const ay = ops[o + 1]!, by = ops[o + 4]!, b = ops[o + 6]!;
            for (let x = ax; x <= bx; x++) for (let z = az; z <= bz; z++) {
              const basei = ((x - x0) * sz + (z - z0)) * H;
              for (let y = ay; y <= by; y++) {
                // carving below the water table floods instead of leaving air, unless it is an interior space
                blocks[basei + y] = b;
              }
            }
          }
        }
      }
    }

    // ---- foliage instances
    const foliage: number[] = [];
    if (wantFoliage) {
      for (let lx = 0; lx < sx; lx++) for (let lz = 0; lz < sz; lz++) {
        const c = col(lx, lz);
        if (c.flat) continue;
        const wx = x0 + lx, wz = z0 + lz;
        const bd = BIOME_BY_ID[c.biome];
        if (bd.foliageDensity <= 0) continue;
        const r = hash2(this.seed ^ 0xf011, wx, wz);
        if (r >= bd.foliageDensity) continue;
        const top = heights[lx * sz + lz]!;
        const bi = (lx * sz + lz) * H;
        const surf = blocks[bi + top]!;
        if (top + 1 >= H || blocks[bi + top + 1] !== B.air) continue;
        let type = -1;
        if (surf === B.grass) {
          const q = r / bd.foliageDensity;
          type = q < 0.06 ? 1 : q < 0.12 ? 2 : c.biome === 'pine_forest' && q < 0.5 ? 4 : 0;
        } else if (surf === B.red_sand || surf === B.sand) type = 3;
        if (type >= 0) foliage.push(lx, top + 1, lz, type);
      }
    }
    return { blocks, foliage, heights, biomes };
  }

  /** Coarse biome/height map for the minimap and full map. `step` blocks per pixel. */
  mapImage(size: number, step: number): Uint8ClampedArray {
    const img = new Uint8ClampedArray(size * size * 4);
    const half = (size * step) / 2;
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      const x = -half + i * step, z = -half + j * step;
      const c = this.column(x, z);
      let col = BIOME_BY_ID[c.biome].color;
      if (c.h < WATER_LEVEL && c.bridgeY < 0) col = c.h < WATER_LEVEL - 8 ? 0x1f4f8c : 0x2f6db0;
      if (c.road === 2 || c.bridgeY > 0) col = 0x3a3a3a;
      else if (c.road === 1) col = 0x9c8a66;
      if (c.surface === B.asphalt) col = 0x3a3a3a;
      const shade = c.h >= WATER_LEVEL ? 0.8 + Math.min(0.35, (c.h - WATER_LEVEL) / 160) : 1;
      const o = (j * size + i) * 4;
      img[o] = ((col >> 16) & 255) * shade;
      img[o + 1] = ((col >> 8) & 255) * shade;
      img[o + 2] = (col & 255) * shade;
      img[o + 3] = 255;
    }
    // draw structures as darker footprints
    for (const s of this.layout.structures) {
      if (s.kind === 'city_roads') continue;
      const i0 = Math.floor((s.minX + half) / step), i1 = Math.floor((s.maxX + half) / step);
      const j0 = Math.floor((s.minZ + half) / step), j1 = Math.floor((s.maxZ + half) / step);
      for (let j = Math.max(0, j0); j <= Math.min(size - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(size - 1, i1); i++) {
        const o = (j * size + i) * 4;
        img[o] = 120; img[o + 1] = 110; img[o + 2] = 100;
      }
    }
    return img;
  }
}

const cache = new Map<number, WorldGenerator>();
export function getGenerator(seed: number): WorldGenerator {
  let g = cache.get(seed);
  if (!g) {
    g = new WorldGenerator(seed);
    cache.set(seed, g);
  }
  return g;
}
export { BIOMES };
