import { MAP_HALF, MAP_SIZE, SNOW_LINE, WATER_LEVEL } from '../constants';
import { clamp, lerp, smoothstep } from '../math';
import { mulberry32, SimplexNoise } from '../noise';
import type { BiomeId } from '../data/biomes';

/** Macro region types. Each region seed owns a Voronoi cell; heights blend smoothly between cells. */
export type RegionType = 'metropolis' | 'industrial' | 'alpine' | 'canyon' | 'pine_forest' | 'plains' | 'archipelago';
export const REGION_TYPES: RegionType[] = ['metropolis', 'industrial', 'alpine', 'canyon', 'pine_forest', 'plains', 'archipelago'];

export interface RegionSeed {
  x: number;
  z: number;
  type: RegionType;
  index: number;
}

const GRID = 4;
const CELL = MAP_SIZE / GRID;
const BLEND = 70;

/**
 * Deterministic natural terrain (before roads and structure pads are applied).
 * Shared by the world layout builder and the voxel generator.
 */
export class TerrainBase {
  readonly seed: number;
  readonly n: SimplexNoise;
  readonly n2: SimplexNoise;
  readonly n3: SimplexNoise;
  readonly regions: RegionSeed[] = [];

  constructor(seed: number) {
    this.seed = seed;
    this.n = new SimplexNoise(seed);
    this.n2 = new SimplexNoise(seed ^ 0x5bd1e995);
    this.n3 = new SimplexNoise(seed ^ 0x1b873593);
    const rand = mulberry32(seed ^ 0xabcdef);
    const shuffle = <T>(a: T[]): T[] => {
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
      return a;
    };
    const interior = shuffle<RegionType>(['metropolis', 'alpine', 'canyon', 'pine_forest']);
    const edge = shuffle<RegionType>([
      'industrial', 'archipelago', 'archipelago', 'alpine', 'canyon', 'pine_forest',
      'pine_forest', 'plains', 'plains', 'plains', 'pine_forest', 'canyon',
    ]);
    let idx = 0;
    for (let i = 0; i < GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        const isEdge = i === 0 || j === 0 || i === GRID - 1 || j === GRID - 1;
        const type = isEdge ? edge.pop()! : interior.pop()!;
        const jitter = type === 'metropolis' ? 40 : 110;
        let x = -MAP_HALF + (i + 0.5) * CELL + (rand() * 2 - 1) * jitter;
        let z = -MAP_HALF + (j + 0.5) * CELL + (rand() * 2 - 1) * jitter;
        if (type === 'archipelago') {
          // push island chains towards the coast
          x *= 1.12;
          z *= 1.12;
        }
        this.regions.push({ x, z, type, index: idx++ });
      }
    }
  }

  /** Domain-warped coordinates so region borders are organic, not straight lines. */
  private warp(x: number, z: number): [number, number] {
    return [x + this.n2.noise2(x / 260, z / 260) * 60, z + this.n2.noise2(x / 260 + 50, z / 260 + 50) * 60];
  }

  /** Region weights: up to 3 nearest seeds with soft blending. */
  regionWeights(x: number, z: number, out: { type: RegionType; w: number; seed: RegionSeed }[] = []): typeof out {
    const [wx, wz] = this.warp(x, z);
    let d0 = Infinity, d1 = Infinity, d2 = Infinity;
    let r0 = this.regions[0]!, r1 = r0, r2 = r0;
    for (const r of this.regions) {
      const d = Math.hypot(wx - r.x, wz - r.z);
      if (d < d0) { d2 = d1; r2 = r1; d1 = d0; r1 = r0; d0 = d; r0 = r; }
      else if (d < d1) { d2 = d1; r2 = r1; d1 = d; r1 = r; }
      else if (d < d2) { d2 = d; r2 = r; }
    }
    const w0 = 1;
    const w1 = Math.max(0, 1 - (d1 - d0) / BLEND);
    const w2 = Math.max(0, 1 - (d2 - d0) / BLEND);
    const sum = w0 + w1 * w1 + w2 * w2;
    out.length = 0;
    out.push({ type: r0.type, w: w0 / sum, seed: r0 });
    if (w1 > 0) out.push({ type: r1.type, w: (w1 * w1) / sum, seed: r1 });
    if (w2 > 0) out.push({ type: r2.type, w: (w2 * w2) / sum, seed: r2 });
    return out;
  }

  dominantRegion(x: number, z: number): RegionSeed {
    return this.regionWeights(x, z)[0]!.seed;
  }

  /** Height contribution of each region type. */
  heightFor(type: RegionType, x: number, z: number): number {
    const n = this.n;
    switch (type) {
      case 'plains':
        return 46 + n.fbm2(x / 220, z / 220, 4) * 6 + n.noise2(x / 60, z / 60) * 1.5;
      case 'pine_forest':
        return 50 + n.fbm2(x / 160, z / 160, 4) * 11 + Math.abs(n.noise2(x / 70, z / 70)) * 4;
      case 'alpine': {
        const ridge = n.ridged2(x / 210, z / 210, 5);
        // terraced lower slopes, sharp peaks
        const h = 52 + ridge * ridge * 78 + n.fbm2(x / 90, z / 90, 3) * 6;
        return h;
      }
      case 'canyon': {
        const m = n.ridged2(x / 170 + 31, z / 170 + 17, 4);
        const raw = 47 + m * 46;
        // mesas: quantise into 7-block terraces with crisp steps
        const step = 7;
        const t = raw / step;
        const fl = Math.floor(t);
        const frac = t - fl;
        const terraced = (fl + smoothstep(0.6, 0.97, frac)) * step;
        // eroded ramps cut through the terraces so every mesa can be walked up somewhere
        const ramp = smoothstep(0.05, 0.4, n.noise2(x / 48 + 77, z / 48 - 41));
        return lerp(terraced, raw, ramp * 0.9) + n.noise2(x / 40, z / 40);
      }
      case 'metropolis':
        return 46;
      case 'industrial':
        return 44 + n.noise2(x / 120, z / 120) * 0.8;
      case 'archipelago': {
        const isl = n3fbm(this.n3, x, z);
        return lerp(28, 50, smoothstep(0.05, 0.45, isl)) + n.noise2(x / 30, z / 30) * 1.5;
      }
    }
  }

  /** Continent mask: 0 in the open sea, 1 inland. */
  continent(x: number, z: number): number {
    const edge = MAP_HALF - Math.max(Math.abs(x), Math.abs(z));
    return smoothstep(50, 210, edge + this.n.fbm2(x / 300, z / 300, 3) * 70);
  }

  /** River channel strength 0..1 (1 = river centre). */
  river(x: number, z: number): number {
    const r = Math.abs(this.n3.noise2(x / 650, z / 650) + this.n.noise2(x / 120, z / 120) * 0.04);
    return 1 - smoothstep(0.012, 0.03, r);
  }

  /** Natural surface height (y of the topmost solid block) plus biome, before roads/structures. */
  natural(x: number, z: number): { h: number; biome: BiomeId; region: RegionType; c: number; river: number } {
    const ws = this.regionWeights(x, z);
    let land = 0;
    let riverAllowed = 0;
    let urban = 0;
    for (const w of ws) {
      land += w.w * this.heightFor(w.type, x, z);
      if (w.type === 'plains' || w.type === 'pine_forest' || w.type === 'canyon') riverAllowed += w.w;
      if (w.type === 'metropolis' || w.type === 'industrial') urban += w.w;
    }
    const c = this.continent(x, z);
    let h = lerp(22, land, c);
    // rivers carve channels through rural regions only
    const rv = this.river(x, z) * smoothstep(0.55, 0.85, riverAllowed) * (1 - urban) * c;
    if (rv > 0) h = lerp(h, WATER_LEVEL - 3, rv * smoothstep(80, 55, h) );
    h = clamp(Math.round(h), 2, 124);
    const region = ws[0]!.type;
    let biome: BiomeId;
    if (h < WATER_LEVEL - 2 && c < 0.97) biome = region === 'archipelago' ? 'archipelago' : 'ocean';
    else if (rv > 0.5 && h < WATER_LEVEL + 1) biome = 'river';
    else if (h <= WATER_LEVEL + 1 && region !== 'metropolis' && region !== 'industrial') biome = 'beach';
    else if (region === 'alpine') biome = h > SNOW_LINE ? 'snow_peaks' : 'alpine';
    else if (region === 'canyon') biome = 'canyon';
    else biome = region as BiomeId;
    return { h, biome, region, c, river: rv };
  }
}

function n3fbm(n: SimplexNoise, x: number, z: number): number {
  return n.fbm2(x / 140, z / 140, 4);
}
