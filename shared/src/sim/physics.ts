import RAPIER from '@dimforge/rapier3d-compat';
import { CHUNK_HEIGHT, CHUNK_SIZE } from '../constants';
import { meshChunk, paddedIndex, PADDED_SIZE } from '../world/mesher';
import { chunkKey, type VoxelWorld } from '../world/VoxelWorld';

export { RAPIER };
let ready: Promise<void> | null = null;
/** Rapier's WASM must be initialised once per process before any physics object is created. */
export function initPhysics(): Promise<void> {
  if (!ready) ready = RAPIER.init();
  return ready;
}

/** Copies a chunk plus a one-block border into the padded volume the mesher expects. */
export function paddedVolume(world: VoxelWorld, cx: number, cz: number, out?: Uint8Array): Uint8Array {
  const vol = out ?? new Uint8Array(PADDED_SIZE * PADDED_SIZE * CHUNK_HEIGHT);
  const x0 = cx * CHUNK_SIZE, z0 = cz * CHUNK_SIZE;
  for (let x = -1; x <= CHUNK_SIZE; x++) for (let z = -1; z <= CHUNK_SIZE; z++) {
    const wx = x0 + x, wz = z0 + z;
    const c = world.chunk(wx >> 4, wz >> 4);
    const base = paddedIndex(x, 0, z);
    if (!c) { vol.fill(0, base, base + CHUNK_HEIGHT); continue; }
    const src = ((wx & 15) * CHUNK_SIZE + (wz & 15)) * CHUNK_HEIGHT;
    vol.set(c.subarray(src, src + CHUNK_HEIGHT), base);
  }
  return vol;
}

/**
 * Lazily builds Rapier trimesh colliders for terrain chunks around active bodies and keeps
 * them in sync with block edits (dirty chunks are rebuilt on the next `ensure`).
 */
export class TerrainColliders {
  private colliders = new Map<number, RAPIER.Collider>();
  private dirty = new Set<number>();
  private vol = new Uint8Array(PADDED_SIZE * PADDED_SIZE * CHUNK_HEIGHT);
  constructor(private rw: RAPIER.World, private world: VoxelWorld) {}

  markDirty(x: number, z: number): void {
    const cx = x >> 4, cz = z >> 4;
    this.dirty.add(chunkKey(cx, cz));
    // edits on a border also change the neighbour's faces
    if ((x & 15) === 0) this.dirty.add(chunkKey(cx - 1, cz));
    if ((x & 15) === 15) this.dirty.add(chunkKey(cx + 1, cz));
    if ((z & 15) === 0) this.dirty.add(chunkKey(cx, cz - 1));
    if ((z & 15) === 15) this.dirty.add(chunkKey(cx, cz + 1));
  }

  /** Make sure colliders exist for chunks within `r` chunks of world position (x, z). */
  ensure(x: number, z: number, r = 2): void {
    const ccx = Math.floor(x) >> 4, ccz = Math.floor(z) >> 4;
    for (let cx = ccx - r; cx <= ccx + r; cx++) for (let cz = ccz - r; cz <= ccz + r; cz++) {
      const k = chunkKey(cx, cz);
      const has = this.colliders.get(k);
      if (has && !this.dirty.has(k)) continue;
      if (has) { this.rw.removeCollider(has, true); this.colliders.delete(k); }
      this.dirty.delete(k);
      const mesh = meshChunk(paddedVolume(this.world, cx, cz, this.vol)).collider;
      if (mesh.indices.length === 0) continue;
      const desc = RAPIER.ColliderDesc.trimesh(mesh.positions, mesh.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setTranslation(cx * CHUNK_SIZE, 0, cz * CHUNK_SIZE).setFriction(0.8);
      this.colliders.set(k, this.rw.createCollider(desc));
    }
  }

  get count(): number { return this.colliders.size; }
}
