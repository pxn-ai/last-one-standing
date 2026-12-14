import { CHUNK_HEIGHT, CHUNK_SIZE } from '../constants';
import { B, BLOCK_TILES, IS_CUTOUT, IS_LIQUID, IS_SOLID, IS_TRANSPARENT, BLOCKS } from '../data/blocks';

/**
 * Greedy mesher with face culling.
 *
 * Input is a padded volume of (S+2) x H x (S+2) blocks (one block of neighbour data on each
 * horizontal side) so chunk borders are culled correctly. Index: ((x+1)*(S+2) + (z+1))*H + y.
 *
 * Output: an opaque/cutout group, a translucent group (glass, ice, water) and a much coarser
 * collision mesh (solid vs non-solid only) used for Rapier trimesh colliders.
 */
export interface MeshGroup {
  positions: Float32Array;
  normals: Int8Array;
  uvs: Float32Array;
  /** per vertex: atlas tile index, light level (0..2 sky exposure, 3 = emissive) */
  data: Float32Array;
  indices: Uint32Array;
}
export interface ChunkMesh {
  solid: MeshGroup;
  trans: MeshGroup;
  collider: { positions: Float32Array; indices: Uint32Array };
}

const S = CHUNK_SIZE;
const H = CHUNK_HEIGHT;
const P = S + 2;
const EMISSIVE = new Uint8Array(256);
for (const b of BLOCKS) EMISSIVE[b.id] = b.emissive ? 1 : 0;

class Buf {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  data: number[] = [];
  idx: number[] = [];
  vcount = 0;
  build(): MeshGroup {
    return {
      positions: new Float32Array(this.pos), normals: new Int8Array(this.nrm), uvs: new Float32Array(this.uv),
      data: new Float32Array(this.data), indices: new Uint32Array(this.idx),
    };
  }
}

export function paddedIndex(x: number, y: number, z: number): number {
  return ((x + 1) * P + (z + 1)) * H + y;
}

export function meshChunk(vol: Uint8Array): ChunkMesh {
  const get = (x: number, y: number, z: number): number => {
    if (y < 0) return B.bedrock;
    if (y >= H) return B.air;
    return vol[((x + 1) * P + (z + 1)) * H + y]!;
  };
  // top solid y per padded column for a cheap sky-light term
  const top = new Int16Array(P * P);
  for (let i = 0; i < P * P; i++) {
    let t = -1;
    for (let y = H - 1; y >= 0; y--) if (IS_SOLID[vol[i * H + y]!] && !IS_CUTOUT[vol[i * H + y]!]) { t = y; break; }
    top[i] = t;
  }
  const skyAt = (x: number, y: number, z: number): number => {
    if (x < -1 || x > S || z < -1 || z > S) return 2;
    const t = top[(x + 1) * P + (z + 1)]!;
    return y > t ? 2 : y > t - 6 ? 1 : 0;
  };

  const solid = new Buf();
  const trans = new Buf();
  const colPos: number[] = [];
  const colIdx: number[] = [];
  let colV = 0;

  const dims = [S, H, S];
  const x = [0, 0, 0];
  const q = [0, 0, 0];

  // ---------- render faces
  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3, v = (d + 2) % 3;
    const du = dims[u]!, dv = dims[v]!;
    const mask = new Int32Array(du * dv);
    q[0] = q[1] = q[2] = 0;
    q[d] = 1;
    for (x[d] = -1; x[d]! < dims[d]!; ) {
      let n = 0;
      for (x[v] = 0; x[v]! < dv; x[v]!++) {
        for (x[u] = 0; x[u]! < du; x[u]!++, n++) {
          const a = get(x[0]!, x[1]!, x[2]!);
          const b = get(x[0]! + q[0]!, x[1]! + q[1]!, x[2]! + q[2]!);
          let m = 0;
          // face of `a` pointing +d (a must be inside the chunk)
          if (x[d]! >= 0 && visible(a, b)) {
            const lvl = EMISSIVE[a] ? 3 : skyAt(x[0]! + q[0]!, x[1]! + q[1]!, x[2]! + q[2]!);
            m = (a << 2) | lvl;
          } else if (x[d]! + 1 < dims[d]! && visible(b, a)) {
            const lvl = EMISSIVE[b] ? 3 : skyAt(x[0]!, x[1]!, x[2]!);
            m = -((b << 2) | lvl);
          }
          mask[n] = m;
        }
      }
      x[d]!++;
      n = 0;
      for (let j = 0; j < dv; j++) {
        for (let i = 0; i < du; ) {
          const c = mask[n]!;
          if (c === 0) { i++; n++; continue; }
          let w = 1;
          while (i + w < du && mask[n + w] === c) w++;
          let h = 1;
          outer: for (; j + h < dv; h++) {
            for (let k = 0; k < w; k++) if (mask[n + k + h * du] !== c) break outer;
          }
          // emit quad
          x[u] = i; x[v] = j;
          const dU = [0, 0, 0], dV = [0, 0, 0];
          dU[u] = w; dV[v] = h;
          const id = Math.abs(c) >> 2, lvl = Math.abs(c) & 3;
          const sign = c > 0 ? 1 : -1;
          const buf = IS_TRANSPARENT[id] && !IS_CUTOUT[id] ? trans : solid;
          emit(buf, x, dU, dV, d, sign, id, lvl);
          for (let l = 0; l < h; l++) for (let k = 0; k < w; k++) mask[n + k + l * du] = 0;
          i += w; n += w;
        }
      }
    }
  }

  // ---------- collision faces (solid vs non-solid), merged regardless of block type
  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3, v = (d + 2) % 3;
    const du = dims[u]!, dv = dims[v]!;
    const mask = new Int8Array(du * dv);
    q[0] = q[1] = q[2] = 0;
    q[d] = 1;
    for (x[d] = -1; x[d]! < dims[d]!; ) {
      let n = 0;
      for (x[v] = 0; x[v]! < dv; x[v]!++) for (x[u] = 0; x[u]! < du; x[u]!++, n++) {
        const a = IS_SOLID[get(x[0]!, x[1]!, x[2]!)]!;
        const b = IS_SOLID[get(x[0]! + q[0]!, x[1]! + q[1]!, x[2]! + q[2]!)]!;
        mask[n] = x[d]! >= 0 && a && !b ? 1 : x[d]! + 1 < dims[d]! && b && !a ? -1 : 0;
      }
      x[d]!++;
      n = 0;
      for (let j = 0; j < dv; j++) for (let i = 0; i < du; ) {
        const c = mask[n]!;
        if (c === 0) { i++; n++; continue; }
        let w = 1;
        while (i + w < du && mask[n + w] === c) w++;
        let h = 1;
        outer2: for (; j + h < dv; h++) for (let k = 0; k < w; k++) if (mask[n + k + h * du] !== c) break outer2;
        x[u] = i; x[v] = j;
        const p0 = [x[0]!, x[1]!, x[2]!];
        const p1 = [...p0]; p1[u]! += w;
        const p2 = [...p1]; p2[v]! += h;
        const p3 = [...p0]; p3[v]! += h;
        colPos.push(...p0, ...p1, ...p2, ...p3);
        if (c > 0) colIdx.push(colV, colV + 1, colV + 2, colV, colV + 2, colV + 3);
        else colIdx.push(colV, colV + 2, colV + 1, colV, colV + 3, colV + 2);
        colV += 4;
        for (let l = 0; l < h; l++) for (let k = 0; k < w; k++) mask[n + k + l * du] = 0;
        i += w; n += w;
      }
    }
  }

  return { solid: solid.build(), trans: trans.build(), collider: { positions: new Float32Array(colPos), indices: new Uint32Array(colIdx) } };
}

/** Is the face of block `a` facing neighbour `b` visible? */
function visible(a: number, b: number): boolean {
  if (a === B.air) return false;
  if (!IS_TRANSPARENT[b]) return false; // neighbour is opaque
  if (b === a) return false; // same transparent block (water-water, glass-glass, leaves-leaves)
  if (IS_LIQUID[a]) return !IS_SOLID[b] || IS_CUTOUT[b] === 1; // water only shows against air / cutouts
  return true;
}

function emit(buf: Buf, x: number[], dU: number[], dV: number[], d: number, sign: number, id: number, lvl: number): void {
  const bx = x[0]!, by = x[1]!, bz = x[2]!;
  const verts = [
    [bx, by, bz],
    [bx + dU[0]!, by + dU[1]!, bz + dU[2]!],
    [bx + dU[0]! + dV[0]!, by + dU[1]! + dV[1]!, bz + dU[2]! + dV[2]!],
    [bx + dV[0]!, by + dV[1]!, bz + dV[2]!],
  ];
  const liquidTop = IS_LIQUID[id] && d === 1 && sign > 0;
  const tile = BLOCK_TILES[id * 3 + (d === 1 ? (sign > 0 ? 0 : 2) : 1)]!;
  const nx = d === 0 ? sign * 127 : 0, ny = d === 1 ? sign * 127 : 0, nz = d === 2 ? sign * 127 : 0;
  const vc = buf.vcount;
  for (const p of verts) {
    const py = liquidTop ? p[1]! - 0.12 : p[1]!;
    buf.pos.push(p[0]!, py, p[2]!);
    buf.nrm.push(nx, ny, nz);
    // texture space: sides use (horizontal, y) so textures stay upright; tops use (x, z)
    if (d === 0) buf.uv.push(p[2]! * -sign, p[1]!);
    else if (d === 2) buf.uv.push(p[0]! * sign, p[1]!);
    else buf.uv.push(p[0]!, p[2]!);
    buf.data.push(tile, lvl);
  }
  if (sign > 0) buf.idx.push(vc, vc + 1, vc + 2, vc, vc + 2, vc + 3);
  else buf.idx.push(vc, vc + 2, vc + 1, vc, vc + 3, vc + 2);
  buf.vcount += 4;
}

export const PADDED_SIZE = P;
