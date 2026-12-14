/// <reference lib="webworker" />
// Terrain generation + greedy meshing off the main thread. Imports only the pure world modules so
// the worker bundle stays free of Rapier and the simulation.
import { getGenerator } from '@los/shared/world/generator';
import { meshChunk, PADDED_SIZE } from '@los/shared/world/mesher';
import { CHUNK_HEIGHT, CHUNK_SIZE } from '@los/shared/constants';
import { FOLIAGE_TILES, tileIndex } from '@los/shared/data/blocks';

export interface ChunkRequest {
  id: number;
  seed: number;
  cx: number;
  cz: number;
  /** block edits inside the padded region, in order: x, y, z, id (world coords) */
  edits: number[];
  /** true: the main thread only needs a new mesh (blocks are already known) */
  remesh: boolean;
}

export interface ChunkResult {
  id: number;
  cx: number;
  cz: number;
  blocks: Uint8Array | null;
  solid: { positions: Float32Array; normals: Int8Array; uvs: Float32Array; data: Float32Array; indices: Uint32Array };
  trans: { positions: Float32Array; normals: Int8Array; uvs: Float32Array; data: Float32Array; indices: Uint32Array };
  /** x, y, z (local), tile index */
  foliage: Float32Array;
  ms: number;
}

const P = PADDED_SIZE, H = CHUNK_HEIGHT, S = CHUNK_SIZE;
const FOLIAGE_TILE = FOLIAGE_TILES.map((n) => tileIndex(n));

// LRU of pristine padded volumes so edits only cost a re-mesh, not a re-generation
const cache = new Map<string, { vol: Uint8Array; foliage: number[] }>();
function pristine(seed: number, cx: number, cz: number) {
  const key = `${seed}:${cx}:${cz}`;
  let e = cache.get(key);
  if (e) { cache.delete(key); cache.set(key, e); return e; }
  const gen = getGenerator(seed);
  const r = gen.generateRegion(cx * S - 1, cz * S - 1, P, P, true);
  e = { vol: r.blocks, foliage: r.foliage };
  cache.set(key, e);
  if (cache.size > 96) cache.delete(cache.keys().next().value!);
  return e;
}

self.onmessage = (ev: MessageEvent<ChunkRequest>) => {
  const q = ev.data;
  const t0 = performance.now();
  const src = pristine(q.seed, q.cx, q.cz);
  const vol = q.edits.length ? src.vol.slice() : src.vol;
  const x0 = q.cx * S - 1, z0 = q.cz * S - 1;
  for (let i = 0; i < q.edits.length; i += 4) {
    const lx = q.edits[i]! - x0, y = q.edits[i + 1]!, lz = q.edits[i + 2]! - z0;
    if (lx < 0 || lz < 0 || lx >= P || lz >= P || y < 0 || y >= H) continue;
    vol[(lx * P + lz) * H + y] = q.edits[i + 3]!;
  }
  const mesh = meshChunk(vol);
  let blocks: Uint8Array | null = null;
  if (!q.remesh) {
    blocks = new Uint8Array(S * S * H);
    for (let x = 0; x < S; x++) for (let z = 0; z < S; z++) {
      const s = ((x + 1) * P + (z + 1)) * H;
      blocks.set(vol.subarray(s, s + H), (x * S + z) * H);
    }
  }
  // foliage: keep the ones inside this chunk whose ground block survived any edits
  const fol: number[] = [];
  for (let i = 0; i < src.foliage.length; i += 4) {
    const lx = src.foliage[i]! - 1, y = src.foliage[i + 1]!, lz = src.foliage[i + 2]! - 1;
    if (lx < 0 || lz < 0 || lx >= S || lz >= S) continue;
    const o = ((lx + 1) * P + (lz + 1)) * H;
    if (vol[o + y] !== 0 || vol[o + y - 1] === 0) continue;
    fol.push(lx, y, lz, FOLIAGE_TILE[src.foliage[i + 3]!] ?? 0);
  }
  const res: ChunkResult = {
    id: q.id, cx: q.cx, cz: q.cz, blocks, solid: mesh.solid, trans: mesh.trans, foliage: new Float32Array(fol), ms: performance.now() - t0,
  };
  const transfer: Transferable[] = [
    mesh.solid.positions.buffer, mesh.solid.normals.buffer, mesh.solid.uvs.buffer, mesh.solid.data.buffer, mesh.solid.indices.buffer,
    mesh.trans.positions.buffer, mesh.trans.normals.buffer, mesh.trans.uvs.buffer, mesh.trans.data.buffer, mesh.trans.indices.buffer,
    res.foliage.buffer,
  ];
  if (blocks) transfer.push(blocks.buffer);
  (self as unknown as Worker).postMessage(res, transfer);
};
