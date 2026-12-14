import { CHUNK_HEIGHT, CHUNK_SIZE } from '../constants';
import { B, IS_SOLID } from '../data/blocks';
import { getGenerator, type WorldGenerator } from './generator';

export interface BlockQuery {
  getBlock(x: number, y: number, z: number): number;
}

export const chunkKey = (cx: number, cz: number): number => (cx + 2048) * 4096 + (cz + 2048);
export const keyToChunk = (k: number): [number, number] => [Math.floor(k / 4096) - 2048, (k % 4096) - 2048];
export const blockIndex = (lx: number, y: number, lz: number): number => (lx * CHUNK_SIZE + lz) * CHUNK_HEIGHT + y;

export interface RayHit {
  x: number; y: number; z: number;
  block: number;
  /** Face normal of the entered face. */
  nx: number; ny: number; nz: number;
  dist: number;
}

/**
 * Chunked block storage shared by the server simulation and the client.
 * With `autoGenerate`, missing chunks are generated on demand (server); otherwise unloaded
 * space reads as `unloadedBlock` (client prediction treats it as solid so players never fall
 * through unstreamed terrain).
 */
export class VoxelWorld implements BlockQuery {
  readonly chunks = new Map<number, Uint8Array>();
  readonly gen: WorldGenerator;
  /** Every block change since the match started, in order: x, y, z, id. */
  readonly editLog: number[] = [];
  onChange?: (x: number, y: number, z: number, id: number, old: number) => void;

  constructor(readonly seed: number, readonly autoGenerate: boolean, readonly unloadedBlock = B.bedrock) {
    this.gen = getGenerator(seed);
  }

  chunk(cx: number, cz: number): Uint8Array | undefined {
    const k = chunkKey(cx, cz);
    let c = this.chunks.get(k);
    if (!c && this.autoGenerate) {
      c = this.gen.generateRegion(cx * CHUNK_SIZE, cz * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, false).blocks;
      this.chunks.set(k, c);
    }
    return c;
  }

  getBlock(x: number, y: number, z: number): number {
    if (y < 0) return B.bedrock;
    if (y >= CHUNK_HEIGHT) return B.air;
    const xi = Math.floor(x), zi = Math.floor(z);
    const c = this.chunk(xi >> 4, zi >> 4);
    if (!c) return this.unloadedBlock;
    return c[blockIndex(xi & 15, Math.floor(y), zi & 15)]!;
  }

  isLoaded(x: number, z: number): boolean {
    return this.chunks.has(chunkKey(Math.floor(x) >> 4, Math.floor(z) >> 4));
  }

  setBlock(x: number, y: number, z: number, id: number, log = true): boolean {
    if (y < 1 || y >= CHUNK_HEIGHT) return false;
    const c = this.chunk(x >> 4, z >> 4);
    if (!c) return false;
    const i = blockIndex(x & 15, y, z & 15);
    const old = c[i]!;
    if (old === id) return false;
    c[i] = id;
    if (log) this.editLog.push(x, y, z, id);
    this.onChange?.(x, y, z, id, old);
    return true;
  }

  /** Highest solid block y at a column (or -1). */
  surfaceY(x: number, z: number): number {
    for (let y = CHUNK_HEIGHT - 1; y > 0; y--) if (IS_SOLID[this.getBlock(x, y, z)]) return y;
    return -1;
  }

  /** Voxel DDA ray cast (Amanatides & Woo). `stop` decides which blocks end the ray. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number, stop: (id: number) => boolean = (id) => IS_SOLID[id] === 1): RayHit | null {
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
    const tdx = dx !== 0 ? Math.abs(1 / dx) : Infinity, tdy = dy !== 0 ? Math.abs(1 / dy) : Infinity, tdz = dz !== 0 ? Math.abs(1 / dz) : Infinity;
    let tmx = dx !== 0 ? (dx > 0 ? x + 1 - ox : ox - x) * tdx : Infinity;
    let tmy = dy !== 0 ? (dy > 0 ? y + 1 - oy : oy - y) * tdy : Infinity;
    let tmz = dz !== 0 ? (dz > 0 ? z + 1 - oz : oz - z) * tdz : Infinity;
    let nx = 0, ny = 0, nz = 0, t = 0;
    for (let i = 0; i < 1024 && t <= maxDist; i++) {
      const b = this.getBlock(x, y, z);
      if (stop(b) && i > 0) return { x, y, z, block: b, nx, ny, nz, dist: t };
      if (i === 0 && stop(b)) return { x, y, z, block: b, nx: 0, ny: 0, nz: 0, dist: 0 };
      if (tmx < tmy && tmx < tmz) { x += sx; t = tmx; tmx += tdx; nx = -sx; ny = 0; nz = 0; }
      else if (tmy < tmz) { y += sy; t = tmy; tmy += tdy; nx = 0; ny = -sy; nz = 0; }
      else { z += sz; t = tmz; tmz += tdz; nx = 0; ny = 0; nz = -sz; }
    }
    return null;
  }

  /** True if the straight segment between two points crosses no opaque solid block. */
  lineOfSight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const d = Math.hypot(bx - ax, by - ay, bz - az);
    const hit = this.raycast(ax, ay, az, bx - ax, by - ay, bz - az, d, (id) => IS_SOLID[id] === 1 && id !== B.glass && id !== B.fence && id !== B.grate);
    return !hit || hit.dist >= d - 0.05;
  }
}
