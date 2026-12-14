import * as THREE from 'three';
import { TILE_NAMES } from '@los/shared';

/**
 * Procedural 16x16 pixel-art textures for every block face, built at start-up (no image assets).
 * They go into a WebGL2 texture array (one layer per tile) sampled with NearestFilter, so greedy
 * meshed quads can simply repeat their tile.
 */
export const TILE = 16;

type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
function strHash(s: string): number { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

class Tile {
  data = new Uint8ClampedArray(TILE * TILE * 4);
  r: () => number;
  constructor(name: string) { this.r = rng(strHash(name)); }
  set(x: number, y: number, c: RGB, a = 255): void {
    if (x < 0 || y < 0 || x >= TILE || y >= TILE) return;
    const o = (y * TILE + x) * 4;
    this.data[o] = c[0]; this.data[o + 1] = c[1]; this.data[o + 2] = c[2]; this.data[o + 3] = a;
  }
  get(x: number, y: number): RGB { const o = (y * TILE + x) * 4; return [this.data[o]!, this.data[o + 1]!, this.data[o + 2]!]; }
  /** Base colour with per-pixel brightness noise. */
  noise(c: RGB, amt: number, a = 255): this {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const k = 1 + (this.r() - 0.5) * amt;
      this.set(x, y, [c[0] * k, c[1] * k, c[2] * k], a);
    }
    return this;
  }
  speckle(c: RGB, chance: number): this {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) if (this.r() < chance) this.set(x, y, c);
    return this;
  }
  shade(x: number, y: number, k: number): void { const c = this.get(x, y); this.set(x, y, [c[0] * k, c[1] * k, c[2] * k], this.data[(y * TILE + x) * 4 + 3]); }
  rect(x0: number, y0: number, x1: number, y1: number, c: RGB, a = 255): void { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.set(x, y, c, a); }
}

function make(name: string): Uint8ClampedArray {
  const t = new Tile(name);
  const R = t.r;
  switch (name) {
    case 'stone': t.noise(hex('#7d7d7d'), 0.22); for (let i = 0; i < 5; i++) { let x = Math.floor(R() * 16), y = Math.floor(R() * 16); for (let k = 0; k < 4; k++) { t.shade(x, y, 0.72); x += R() < 0.5 ? 1 : 0; y += 1; } } break;
    case 'bedrock': t.noise(hex('#3a3a3a'), 0.6); t.speckle(hex('#111111'), 0.2); break;
    case 'dirt': t.noise(hex('#7a5537'), 0.25); t.speckle(hex('#5e3f27'), 0.12); t.speckle(hex('#8d6a4a'), 0.06); break;
    case 'mud': t.noise(hex('#4f3b2a'), 0.22); t.speckle(hex('#3a2a1c'), 0.2); break;
    case 'grass_top': t.noise(hex('#5d9b3a'), 0.25); t.speckle(hex('#4c8530'), 0.15); t.speckle(hex('#74b24a'), 0.08); break;
    case 'grass_side': t.noise(hex('#7a5537'), 0.25); t.speckle(hex('#5e3f27'), 0.1);
      for (let x = 0; x < 16; x++) { const d = 3 + Math.floor(R() * 3); for (let y = 0; y < d; y++) t.set(x, y, [93 * (0.85 + R() * 0.3), 155 * (0.85 + R() * 0.3), 58]); } break;
    case 'snow': t.noise(hex('#f2f6f8'), 0.06); t.speckle(hex('#dfe8ee'), 0.12); break;
    case 'snow_side': t.noise(hex('#7a5537'), 0.25); for (let x = 0; x < 16; x++) { const d = 3 + Math.floor(R() * 3); for (let y = 0; y < d; y++) t.set(x, y, hex('#eef3f6')); } break;
    case 'sand': t.noise(hex('#dccb8e'), 0.1); t.speckle(hex('#c9b679'), 0.15); break;
    case 'red_sand': t.noise(hex('#b8642e'), 0.12); t.speckle(hex('#9e5226'), 0.15); break;
    case 'sandstone': t.noise(hex('#d3bf86'), 0.08); for (const y of [4, 9, 14]) for (let x = 0; x < 16; x++) t.shade(x, y, 0.85); break;
    case 'sandstone_top': t.noise(hex('#d8c58e'), 0.07); break;
    case 'terracotta': t.noise(hex('#a0563a'), 0.08); for (const y of [5, 11]) for (let x = 0; x < 16; x++) t.shade(x, y, 0.9); break;
    case 'terracotta_dark': t.noise(hex('#6e3a2a'), 0.08); break;
    case 'gravel': t.noise(hex('#7f7a75'), 0.2); for (let i = 0; i < 26; i++) { const x = Math.floor(R() * 15), y = Math.floor(R() * 15); const c: RGB = R() < 0.5 ? hex('#5a5652') : hex('#a39d96'); t.set(x, y, c); t.set(x + 1, y, c); t.set(x, y + 1, c); } break;
    case 'ice': t.noise(hex('#a8d4f0'), 0.06, 200); for (let i = 0; i < 3; i++) { const y0 = Math.floor(R() * 16); for (let x = 0; x < 16; x++) t.set(x, (y0 + x) % 16, hex('#e2f3ff'), 220); } break;
    case 'water': t.noise(hex('#2f6db0'), 0.08, 175); for (let i = 0; i < 12; i++) { const x = Math.floor(R() * 13), y = Math.floor(R() * 16); for (let k = 0; k < 3; k++) t.set(x + k, y, hex('#4f8fd0'), 185); } break;
    case 'log': t.noise(hex('#5b3f24'), 0.15); for (let x = 0; x < 16; x += 3 + Math.floor(R() * 2)) for (let y = 0; y < 16; y++) t.shade(x, y, 0.7); break;
    case 'log_top': for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const d = Math.hypot(x - 7.5, y - 7.5); const ring = Math.floor(d) % 2 === 0; t.set(x, y, d > 6.6 ? hex('#4a321c') : ring ? hex('#a58052') : hex('#8f6c43')); } break;
    case 'pine_leaves': case 'oak_leaves': {
      const c = name === 'pine_leaves' ? hex('#2c5a33') : hex('#3f7f2c');
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const hole = R() < 0.16; const k = 0.75 + R() * 0.45; t.set(x, y, [c[0] * k, c[1] * k, c[2] * k], hole ? 0 : 255); }
      break;
    }
    case 'cactus': t.noise(hex('#4f8a3a'), 0.12); for (const x of [2, 7, 12]) for (let y = 0; y < 16; y++) t.shade(x, y, 0.7); for (let i = 0; i < 8; i++) t.set(Math.floor(R() * 16), Math.floor(R() * 16), hex('#e8e0b0')); break;
    case 'cactus_top': t.noise(hex('#5c9944'), 0.1); t.rect(6, 6, 9, 9, hex('#7cbf5a')); break;
    case 'concrete': t.noise(hex('#a5a5a0'), 0.07); t.speckle(hex('#909089'), 0.08); break;
    case 'asphalt': t.noise(hex('#3c3d3f'), 0.2); t.speckle(hex('#2c2d2f'), 0.15); break;
    case 'road_line': t.noise(hex('#3c3d3f'), 0.2); t.rect(0, 7, 15, 8, hex('#e5c53a')); break;
    case 'runway': t.noise(hex('#55575a'), 0.12); t.rect(0, 7, 9, 8, hex('#f0f0f0')); break;
    case 'glass': for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const edge = x === 0 || y === 0 || x === 15 || y === 15; t.set(x, y, edge ? hex('#d6ecf5') : hex('#bfe4f7'), edge ? 230 : 70); } for (let k = 0; k < 5; k++) t.set(4 + k, 10 - k, hex('#ffffff'), 160); break;
    case 'brick': t.noise(hex('#9c4a3a'), 0.12); for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const row = Math.floor(y / 4); const off = row % 2 ? 4 : 0; if (y % 4 === 3 || (x + off) % 8 === 7) t.set(x, y, hex('#c9bfae')); } break;
    case 'planks': t.noise(hex('#a07a4a'), 0.12); for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { if (y % 4 === 3) t.shade(x, y, 0.65); if (x === ((Math.floor(y / 4) * 5) % 16) && y % 4 !== 3) t.shade(x, y, 0.75); } break;
    case 'steel': t.noise(hex('#7a8289'), 0.06); for (const [x, y] of [[2, 2], [13, 2], [2, 13], [13, 13]] as const) t.set(x, y, hex('#4b5156')); t.rect(0, 0, 15, 0, hex('#959da4')); break;
    case 'container_red': case 'container_blue': case 'container_green': {
      const c = hex(name === 'container_red' ? '#a33a2a' : name === 'container_blue' ? '#2f5f8f' : '#3f6f3a');
      t.noise(c, 0.06); for (let x = 0; x < 16; x += 2) for (let y = 0; y < 16; y++) t.shade(x, y, 0.82); t.rect(0, 0, 15, 0, [c[0] * 0.6, c[1] * 0.6, c[2] * 0.6]); t.rect(0, 15, 15, 15, [c[0] * 0.6, c[1] * 0.6, c[2] * 0.6]); break;
    }
    case 'container_top': t.noise(hex('#6f6a64'), 0.06); for (let y = 0; y < 16; y += 3) for (let x = 0; x < 16; x++) t.shade(x, y, 0.85); break;
    case 'crate': t.noise(hex('#a8844f'), 0.1); t.rect(0, 0, 15, 1, hex('#6e5330')); t.rect(0, 14, 15, 15, hex('#6e5330')); t.rect(0, 0, 1, 15, hex('#6e5330')); t.rect(14, 0, 15, 15, hex('#6e5330')); for (let k = 2; k < 14; k++) t.set(k, k, hex('#6e5330')); break;
    case 'crate_top': t.noise(hex('#a8844f'), 0.1); t.rect(0, 0, 15, 1, hex('#6e5330')); t.rect(0, 14, 15, 15, hex('#6e5330')); for (let y = 4; y < 14; y += 4) for (let x = 0; x < 16; x++) t.shade(x, y, 0.7); break;
    case 'fence': for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const post = x >= 6 && x <= 9; const rail = (y >= 3 && y <= 5) || (y >= 10 && y <= 12); t.set(x, y, hex('#8a6a42'), post || rail ? 255 : 0); if (post || rail) t.shade(x, y, 0.85 + R() * 0.3); } break;
    case 'grate': for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const bar = x % 4 === 0 || y % 4 === 0; t.set(x, y, hex('#5f666c'), bar ? 255 : 0); } break;
    case 'lamp': t.noise(hex('#ffe9a8'), 0.05); t.rect(0, 0, 15, 1, hex('#6b6b6b')); t.rect(0, 14, 15, 15, hex('#6b6b6b')); break;
    case 'bunker': t.noise(hex('#5d625a'), 0.08); for (let i = 0; i < 16; i++) { t.shade(i, 0, 0.7); t.shade(0, i, 0.7); t.shade(i, 8, 0.85); } break;
    case 'sandbag': t.noise(hex('#b39b6b'), 0.08); for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const row = Math.floor(y / 5); const off = row % 2 ? 4 : 0; if (y % 5 === 4 || (x + off) % 8 === 0) t.shade(x, y, 0.7); } break;
    case 'sandbag_top': t.noise(hex('#bca473'), 0.08); for (let x = 0; x < 16; x += 8) for (let y = 0; y < 16; y++) t.shade(x, y, 0.75); break;
    case 'paint_red': t.noise(hex('#b8322a'), 0.05); break;
    case 'paint_white': t.noise(hex('#e6e6e2'), 0.04); break;
    case 'barricade': t.noise(hex('#8b6a3a'), 0.12); for (let k = 0; k < 16; k++) { t.set(k, k, hex('#5a4325')); t.set(k, 15 - k, hex('#5a4325')); } t.rect(0, 0, 15, 1, hex('#5a4325')); t.rect(0, 14, 15, 15, hex('#5a4325')); break;
    case 'tile_floor': for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const ch = (Math.floor(x / 8) + Math.floor(y / 8)) % 2; t.set(x, y, ch ? hex('#d8d4c8') : hex('#a9a497')); if (x % 8 === 0 || y % 8 === 0) t.shade(x, y, 0.8); } break;
    case 'roof': t.noise(hex('#8c3b2c'), 0.1); for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const row = Math.floor(y / 4); if (y % 4 === 3 || (x + (row % 2) * 2) % 4 === 0 && y % 4 === 0) t.shade(x, y, 0.65); } break;
    // ---- foliage (cross-quad sprites)
    case 'tall_grass': for (let i = 0; i < 9; i++) { const x = 1 + Math.floor(R() * 14); const h = 6 + Math.floor(R() * 9); for (let y = 15; y > 15 - h; y--) t.set(x + (y < 8 && R() < 0.3 ? 1 : 0), y, [70 + R() * 40, 140 + R() * 40, 50]); } break;
    case 'fern': for (let i = 0; i < 4; i++) { const x0 = 3 + i * 3; for (let y = 15; y > 4; y--) { t.set(x0 + Math.round((15 - y) * (i - 1.5) * 0.25), y, hex('#3c7a35')); if (y % 2) t.set(x0 + 1 + Math.round((15 - y) * (i - 1.5) * 0.25), y, hex('#4f9a44')); } } break;
    case 'dead_bush': for (let i = 0; i < 6; i++) { let x = 7 + Math.floor(R() * 3) - 1; for (let y = 15; y > 5 + Math.floor(R() * 4); y--) { t.set(x, y, hex('#8a6a3e')); if (R() < 0.35) x += R() < 0.5 ? -1 : 1; } } break;
    case 'flower_red': case 'flower_yellow': {
      for (let y = 15; y > 6; y--) t.set(7, y, hex('#3f7f2c'));
      t.set(6, 11, hex('#3f7f2c')); t.set(8, 10, hex('#3f7f2c'));
      const c = name === 'flower_red' ? hex('#d6332a') : hex('#f4d03f');
      t.rect(6, 4, 8, 6, c); t.set(7, 5, hex('#3a2a10'));
      break;
    }
    default: t.noise(hex('#ff00ff'), 0.1);
  }
  return t.data;
}

/** Average colour of each tile (debris cubes, minimap and particles). */
export const TILE_COLORS: THREE.Color[] = [];

export function buildAtlas(): THREE.DataArrayTexture {
  const n = TILE_NAMES.length;
  const data = new Uint8Array(TILE * TILE * 4 * n);
  TILE_NAMES.forEach((name, i) => {
    const px = make(name);
    data.set(px, i * TILE * TILE * 4);
    let r = 0, g = 0, b = 0, c = 0;
    for (let k = 0; k < TILE * TILE; k++) if (px[k * 4 + 3]! > 100) { r += px[k * 4]!; g += px[k * 4 + 1]!; b += px[k * 4 + 2]!; c++; }
    TILE_COLORS[i] = new THREE.Color(r / (c || 1) / 255, g / (c || 1) / 255, b / (c || 1) / 255);
  });
  const tex = new THREE.DataArrayTexture(data, TILE, TILE, n);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** A plain canvas of one tile, scaled up, for UI swatches. */
export function tileCanvas(name: string, scale = 4): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = TILE * scale;
  const ctx = c.getContext('2d')!;
  const img = new ImageData(new Uint8ClampedArray(make(name)), TILE, TILE);
  const tmp = document.createElement('canvas'); tmp.width = tmp.height = TILE;
  tmp.getContext('2d')!.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, c.width, c.height);
  return c;
}
