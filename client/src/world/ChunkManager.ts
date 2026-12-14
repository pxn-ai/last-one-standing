import * as THREE from 'three';
import { CHUNK_HEIGHT, CHUNK_SIZE, chunkKey, B, VoxelWorld } from '@los/shared';
import type { ChunkRequest, ChunkResult } from './chunk.worker';
import { crossQuadGeometry, foliageMaterial, solidMaterial, transMaterial } from '../gfx/materials';

interface ChunkRec {
  cx: number; cz: number;
  state: 'queued' | 'pending' | 'ready';
  solid: THREE.Mesh | null;
  trans: THREE.Mesh | null;
  foliage: THREE.Mesh | null;
  dirty: boolean;
  /** request id in flight (results with older ids are ignored) */
  req: number;
}

const S = CHUNK_SIZE;
let crossGeo: THREE.BufferGeometry | null = null;

/**
 * Streams chunks around the camera: generation and greedy meshing run in a pool of Web Workers,
 * results become Three.js meshes (per-chunk frustum culling via bounding spheres), and block edits
 * from the server are applied to the local VoxelWorld (used for prediction) and re-meshed.
 */
export class ChunkManager {
  readonly world: VoxelWorld;
  readonly group = new THREE.Group();
  private workers: Worker[] = [];
  private busy: number[] = [];
  private chunks = new Map<number, ChunkRec>();
  private editsByChunk = new Map<number, number[]>();
  private reqId = 1;
  private reqOwner = new Map<number, number>(); // request id -> worker index
  renderDistance = 9;
  stats = { generated: 0, meshMs: 0, inFlight: 0 };
  onBlocksReady?: (cx: number, cz: number) => void;

  constructor(readonly seed: number, edits: number[]) {
    this.world = new VoxelWorld(seed, false, B.bedrock);
    this.group.name = 'terrain';
    const n = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./chunk.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<ChunkResult>) => this.onResult(i, e.data);
      w.onerror = (e) => console.error('chunk worker error', e.message);
      this.workers.push(w);
      this.busy.push(0);
    }
    this.recordEdits(edits);
  }

  private recordEdits(e: number[]): void {
    for (let i = 0; i < e.length; i += 4) {
      const k = chunkKey(e[i]! >> 4, e[i + 2]! >> 4);
      let l = this.editsByChunk.get(k);
      if (!l) this.editsByChunk.set(k, (l = []));
      l.push(e[i]!, e[i + 1]!, e[i + 2]!, e[i + 3]!);
    }
  }

  /** Apply authoritative block edits (x, y, z, id quadruples). */
  applyEdits(e: number[]): void {
    this.recordEdits(e);
    for (let i = 0; i < e.length; i += 4) {
      const x = e[i]!, y = e[i + 1]!, z = e[i + 2]!;
      if (this.world.chunks.has(chunkKey(x >> 4, z >> 4))) this.world.setBlock(x, y, z, e[i + 3]!, false);
      this.markDirty(x >> 4, z >> 4);
      if ((x & 15) === 0) this.markDirty((x >> 4) - 1, z >> 4);
      if ((x & 15) === 15) this.markDirty((x >> 4) + 1, z >> 4);
      if ((z & 15) === 0) this.markDirty(x >> 4, (z >> 4) - 1);
      if ((z & 15) === 15) this.markDirty(x >> 4, (z >> 4) + 1);
    }
  }

  private markDirty(cx: number, cz: number): void {
    const r = this.chunks.get(chunkKey(cx, cz));
    if (r && r.state === 'ready') r.dirty = true;
    else if (r && r.state === 'pending') r.dirty = true; // re-mesh once the current result lands
  }

  private neighbourhoodEdits(cx: number, cz: number): number[] {
    const out: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const l = this.editsByChunk.get(chunkKey(cx + dx, cz + dz));
      if (l) for (let i = 0; i < l.length; i++) out.push(l[i]!);
    }
    return out;
  }

  private send(rec: ChunkRec, remesh: boolean): boolean {
    let best = -1;
    for (let i = 0; i < this.workers.length; i++) if (this.busy[i]! < 2 && (best < 0 || this.busy[i]! < this.busy[best]!)) best = i;
    if (best < 0) return false;
    const id = this.reqId++;
    rec.req = id;
    rec.state = rec.state === 'ready' ? 'ready' : 'pending';
    this.busy[best]!++;
    this.reqOwner.set(id, best);
    const msg: ChunkRequest = { id, seed: this.seed, cx: rec.cx, cz: rec.cz, edits: this.neighbourhoodEdits(rec.cx, rec.cz), remesh };
    this.workers[best]!.postMessage(msg);
    return true;
  }

  private onResult(worker: number, r: ChunkResult): void {
    this.busy[worker] = Math.max(0, this.busy[worker]! - 1);
    this.reqOwner.delete(r.id);
    const key = chunkKey(r.cx, r.cz);
    const rec = this.chunks.get(key);
    if (!rec || rec.req !== r.id) return;
    this.stats.generated++;
    this.stats.meshMs = this.stats.meshMs * 0.9 + r.ms * 0.1;
    if (r.blocks) {
      this.world.chunks.set(key, r.blocks);
      // edits that arrived while the request was in flight
      const own = this.editsByChunk.get(key);
      if (own) for (let i = 0; i < own.length; i += 4) r.blocks[((own[i]! & 15) * S + (own[i + 2]! & 15)) * CHUNK_HEIGHT + own[i + 1]!] = own[i + 3]!;
      this.onBlocksReady?.(r.cx, r.cz);
    }
    this.disposeMeshes(rec);
    const ox = r.cx * S, oz = r.cz * S;
    rec.solid = this.buildMesh(r.solid, solidMaterial(), ox, oz);
    rec.trans = this.buildMesh(r.trans, transMaterial(), ox, oz);
    if (rec.trans) rec.trans.renderOrder = 2;
    rec.foliage = this.buildFoliage(r.foliage, ox, oz);
    rec.state = 'ready';
  }

  private buildMesh(m: ChunkResult['solid'], mat: THREE.Material, ox: number, oz: number): THREE.Mesh | null {
    if (!m.indices.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3, true));
    g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
    g.setAttribute('data', new THREE.BufferAttribute(m.data, 2));
    g.setIndex(new THREE.BufferAttribute(m.indices, 1));
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, mat);
    mesh.position.set(ox, 0, oz);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    return mesh;
  }

  private buildFoliage(f: Float32Array, ox: number, oz: number): THREE.Mesh | null {
    if (!f.length) return null;
    crossGeo ??= crossQuadGeometry();
    const g = new THREE.InstancedBufferGeometry();
    g.index = crossGeo.index!.clone();
    g.setAttribute('position', crossGeo.getAttribute('position').clone());
    g.setAttribute('uv', crossGeo.getAttribute('uv').clone());
    g.setAttribute('inst', new THREE.InstancedBufferAttribute(f, 4));
    g.instanceCount = f.length / 4;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(8, 64, 8), 70);
    const mesh = new THREE.Mesh(g, foliageMaterial());
    mesh.position.set(ox, 0, oz);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    return mesh;
  }

  private disposeMeshes(rec: ChunkRec): void {
    for (const m of [rec.solid, rec.trans, rec.foliage]) {
      if (!m) continue;
      this.group.remove(m);
      m.geometry.dispose();
    }
    rec.solid = rec.trans = rec.foliage = null;
  }

  /** Stream chunks around (x, z). Call every frame. */
  update(x: number, z: number): void {
    const ccx = Math.floor(x) >> 4, ccz = Math.floor(z) >> 4;
    const R = this.renderDistance;
    // unload far chunks
    for (const [k, rec] of this.chunks) {
      if (Math.max(Math.abs(rec.cx - ccx), Math.abs(rec.cz - ccz)) > R + 2) {
        this.disposeMeshes(rec);
        this.chunks.delete(k);
        this.world.chunks.delete(k);
      }
    }
    // re-mesh dirty chunks first (they are visible changes), nearest first
    const dirty = [...this.chunks.values()].filter((r) => r.dirty && r.state === 'ready');
    dirty.sort((a, b) => Math.hypot(a.cx - ccx, a.cz - ccz) - Math.hypot(b.cx - ccx, b.cz - ccz));
    for (const r of dirty) { if (!this.send(r, true)) break; r.dirty = false; }
    // request missing chunks in a spiral (nearest first)
    let budget = 6;
    for (let ring = 0; ring <= R && budget > 0; ring++) {
      for (let dx = -ring; dx <= ring && budget > 0; dx++) for (let dz = -ring; dz <= ring && budget > 0; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring || dx * dx + dz * dz > (R + 0.5) * (R + 0.5)) continue;
        const cx = ccx + dx, cz = ccz + dz;
        const k = chunkKey(cx, cz);
        let rec = this.chunks.get(k);
        if (rec) continue;
        rec = { cx, cz, state: 'queued', solid: null, trans: null, foliage: null, dirty: false, req: 0 };
        if (!this.send(rec, false)) { budget = 0; break; }
        this.chunks.set(k, rec);
        budget--;
      }
    }
    this.stats.inFlight = this.busy.reduce((a, b) => a + b, 0);
  }

  /** Fraction of chunks within `r` chunks of (x, z) whose blocks are known. */
  progress(x: number, z: number, r = 3): number {
    const ccx = Math.floor(x) >> 4, ccz = Math.floor(z) >> 4;
    let have = 0, n = 0;
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) { n++; if (this.world.chunks.has(chunkKey(ccx + dx, ccz + dz))) have++; }
    return have / n;
  }

  get loadedCount(): number { return this.chunks.size; }

  dispose(): void {
    for (const w of this.workers) w.terminate();
    for (const r of this.chunks.values()) this.disposeMeshes(r);
    this.chunks.clear();
  }
}
