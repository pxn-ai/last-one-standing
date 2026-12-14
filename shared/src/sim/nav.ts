import { IS_LIQUID, IS_SOLID } from '../data/blocks';
import type { BlockQuery } from '../world/VoxelWorld';

/**
 * Grid A* over standable voxel cells, used by bots to find stairs, doors and ramps.
 * A cell (x, y, z) is standable when the body fits (two free blocks) and there is ground
 * or water underneath. Moves: 8 directions, step up one block, drop up to `maxDrop`.
 * When the goal can't be reached inside the node budget the path to the closest
 * explored cell is returned, which is what a long-distance walker wants anyway.
 */
export interface NavPoint { x: number; y: number; z: number }

const DIRS: [number, number, number][] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414],
];

const key = (x: number, y: number, z: number) => ((x + 4096) * 8192 + (z + 4096)) * 256 + y;

export function standable(w: BlockQuery, x: number, y: number, z: number): boolean {
  if (y < 1 || y > 250) return false;
  const here = w.getBlock(x, y, z);
  if (IS_SOLID[here] || IS_SOLID[w.getBlock(x, y + 1, z)]) return false;
  const below = w.getBlock(x, y - 1, z);
  return !!(IS_SOLID[below] || IS_LIQUID[below] || IS_LIQUID[here]);
}

const clear = (w: BlockQuery, x: number, y: number, z: number) => !IS_SOLID[w.getBlock(x, y, z)];

/** Lowest standable cell in this column within [y - 4, y + 2], preferring the one nearest y. */
export function snapToStandable(w: BlockQuery, x: number, y: number, z: number): number | null {
  for (const dy of [0, 1, -1, 2, -2, -3, -4]) if (standable(w, x, y + dy, z)) return y + dy;
  return null;
}

class Heap {
  private k: number[] = [];
  private f: number[] = [];
  get size(): number { return this.k.length; }
  push(k: number, f: number): void {
    const a = this.k, b = this.f;
    let i = a.length;
    a.push(k); b.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (b[p]! <= f) break;
      a[i] = a[p]!; b[i] = b[p]!; i = p;
    }
    a[i] = k; b[i] = f;
  }
  pop(): number {
    const a = this.k, b = this.f;
    const top = a[0]!;
    const lk = a.pop()!, lf = b.pop()!;
    const n = a.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= n) break;
        if (c + 1 < n && b[c + 1]! < b[c]!) c++;
        if (b[c]! >= lf) break;
        a[i] = a[c]!; b[i] = b[c]!; i = c;
      }
      a[i] = lk; b[i] = lf;
    }
    return top;
  }
}

export function findPath(
  w: BlockQuery, sx: number, sy: number, sz: number, gx: number, gy: number, gz: number,
  opts: { maxNodes?: number; maxDrop?: number } = {},
): NavPoint[] | null {
  const maxNodes = opts.maxNodes ?? 5000;
  const maxDrop = opts.maxDrop ?? 6;
  sx = Math.floor(sx); sz = Math.floor(sz); gx = Math.floor(gx); gz = Math.floor(gz);
  const y0 = snapToStandable(w, sx, Math.floor(sy + 0.01), sz);
  if (y0 === null) return null;
  sy = y0; gy = Math.floor(gy);
  const h = (x: number, y: number, z: number) => {
    const dx = Math.abs(x - gx), dz = Math.abs(z - gz);
    return Math.max(dx, dz) + 0.414 * Math.min(dx, dz) + Math.abs(y - gy) * 0.5;
  };
  const g = new Map<number, number>();
  const parent = new Map<number, number>();
  const open = new Heap();
  const sk = key(sx, sy, sz);
  g.set(sk, 0);
  open.push(sk, h(sx, sy, sz));
  let bestK = sk, bestH = h(sx, sy, sz);
  let expanded = 0;
  const decode = (k: number): [number, number, number] => {
    const y = k % 256; const r = (k - y) / 256;
    const z = (r % 8192) - 4096; const x = (r - (z + 4096)) / 8192 - 4096;
    return [x, y, z];
  };
  const closed = new Set<number>();
  while (open.size && expanded < maxNodes) {
    const k = open.pop();
    if (closed.has(k)) continue;
    closed.add(k);
    expanded++;
    const [x, y, z] = decode(k);
    const hh = h(x, y, z);
    if (hh < bestH) { bestH = hh; bestK = k; }
    if (Math.abs(x - gx) <= 1 && Math.abs(z - gz) <= 1 && Math.abs(y - gy) <= 1) { bestK = k; break; }
    const gk = g.get(k)!;
    for (const [dx, dz, c] of DIRS) {
      const nx = x + dx, nz = z + dz;
      const diag = dx !== 0 && dz !== 0;
      // no corner cutting
      if (diag && (!clear(w, x + dx, y, z) || !clear(w, x + dx, y + 1, z) || !clear(w, x, y, z + dz) || !clear(w, x, y + 1, z + dz))) continue;
      let ny: number | null = null;
      if (standable(w, nx, y, nz)) ny = y;
      else if (!diag && standable(w, nx, y + 1, nz) && clear(w, x, y + 2, z)) ny = y + 1;
      else if (clear(w, nx, y, nz) && clear(w, nx, y + 1, nz)) {
        for (let d = 1; d <= maxDrop; d++) {
          if (!clear(w, nx, y - d + 1, nz)) break;
          if (standable(w, nx, y - d, nz)) { ny = y - d; break; }
        }
      }
      if (ny === null) continue;
      const nk = key(nx, ny, nz);
      if (closed.has(nk)) continue;
      const water = IS_LIQUID[w.getBlock(nx, ny, nz)] ? 2.5 : 0;
      // drops over 3 blocks hurt a little (~10 hp at 6): allowed, but only when there's no better way down
      const ng = gk + c + (ny > y ? 0.6 : ny < y ? 0.3 * (y - ny) + Math.max(0, y - ny - 3) * 4 : 0) + water;
      const old = g.get(nk);
      if (old !== undefined && old <= ng) continue;
      g.set(nk, ng); parent.set(nk, k);
      open.push(nk, ng + h(nx, ny, nz) * 1.15);
    }
  }
  if (bestK === sk) return null;
  const out: NavPoint[] = [];
  for (let k: number | undefined = bestK; k !== undefined && k !== sk; k = parent.get(k)) {
    const [x, y, z] = decode(k);
    out.push({ x: x + 0.5, y, z: z + 0.5 });
  }
  out.reverse();
  // drop collinear points on flat ground so the walker doesn't zig-zag cell by cell
  const slim: NavPoint[] = [];
  for (let i = 0; i < out.length; i++) {
    const a = slim[slim.length - 1], b = out[i]!, c = out[i + 1];
    if (a && c && a.y === b.y && b.y === c.y && Math.sign(b.x - a.x) === Math.sign(c.x - b.x) && Math.sign(b.z - a.z) === Math.sign(c.z - b.z)
      && (b.x - a.x) * (c.z - b.z) === (b.z - a.z) * (c.x - b.x)) continue;
    slim.push(b);
  }
  return slim;
}
