import { describe, expect, it } from 'vitest';
import {
  B, CHUNK_HEIGHT, CHUNK_SIZE, SimplexNoise, WorldGenerator, mulberry32, meshChunk, paddedIndex,
  encodeInput, decodeInput, newInventory, newStack, addToBag, countItem, takeItem, carryWeight,
  newMoveState, simulateMove, PLAYER, traverse, dropCompensation, type BlockQuery,
} from '../shared/src/index';
import { findPath } from '../shared/src/sim/nav';

/** Flat test world: solid floor below y=10, plus any extra blocks. */
function flatWorld(extra: [number, number, number, number][] = []): BlockQuery {
  const m = new Map(extra.map(([x, y, z, id]) => [`${x},${y},${z}`, id]));
  return { getBlock: (x, y, z) => m.get(`${x},${y},${z}`) ?? (y < 10 ? B.stone : B.air) };
}

describe('noise and world generation', () => {
  it('is deterministic for a seed', () => {
    const a = new SimplexNoise(42), b = new SimplexNoise(42), c = new SimplexNoise(43);
    expect(a.noise2(12.3, -4.5)).toBe(b.noise2(12.3, -4.5));
    expect(a.noise2(12.3, -4.5)).not.toBe(c.noise2(12.3, -4.5));
    const r1 = mulberry32(7), r2 = mulberry32(7);
    for (let i = 0; i < 5; i++) expect(r1()).toBe(r2());
  });
  it('generates identical chunks from the same seed', () => {
    const a = new WorldGenerator(99).generateRegion(32, -48, CHUNK_SIZE, CHUNK_SIZE, false).blocks;
    const b = new WorldGenerator(99).generateRegion(32, -48, CHUNK_SIZE, CHUNK_SIZE, false).blocks;
    expect(a.length).toBe(CHUNK_SIZE * CHUNK_SIZE * CHUNK_HEIGHT);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(a.some((v) => v !== B.air)).toBe(true);
  });
});

describe('greedy mesher', () => {
  const vol = () => new Uint8Array((CHUNK_SIZE + 2) * (CHUNK_SIZE + 2) * CHUNK_HEIGHT);
  it('emits six quads for a single block', () => {
    const v = vol(); v[paddedIndex(5, 20, 5)] = B.stone;
    const m = meshChunk(v);
    expect(m.solid.indices.length).toBe(36);
  });
  it('merges coplanar faces of a 4x1x4 slab into six quads', () => {
    const v = vol();
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) v[paddedIndex(x, 20, z)] = B.stone;
    expect(meshChunk(v).solid.indices.length).toBe(36);
  });
  it('culls faces between neighbours across the chunk border', () => {
    const v = vol(); v[paddedIndex(0, 20, 0)] = B.stone; v[paddedIndex(-1, 20, 0)] = B.stone;
    expect(meshChunk(v).solid.indices.length).toBe(30);
  });
});

describe('network codec', () => {
  it('round-trips an input frame', () => {
    const f = { seq: 123456, dt: 1 / 30, mx: 1, mz: -1, yaw: 1.25, pitch: -0.4, buttons: 0b1010_0101, slot: 3, cx: 1.5, cy: 70, cz: -9 };
    const d = decodeInput(encodeInput(f));
    expect(d.seq).toBe(f.seq); expect(d.slot).toBe(3); expect(d.buttons).toBe(f.buttons);
    expect(d.mx).toBeCloseTo(1, 2); expect(d.mz).toBeCloseTo(-1, 2);
    expect(d.yaw).toBeCloseTo(1.25, 5); expect(d.dt).toBeCloseTo(1 / 30, 3);
  });
});

describe('inventory', () => {
  it('stacks, counts and removes items and tracks weight', () => {
    const inv = newInventory();
    expect(carryWeight(inv)).toBe(0);
    addToBag(inv, newStack('med_bandage', 3));
    addToBag(inv, newStack('med_bandage', 2));
    expect(countItem(inv, 'med_bandage')).toBe(5);
    expect(carryWeight(inv)).toBeGreaterThan(0);
    expect(takeItem(inv, 'med_bandage', 4)).toBe(4);
    expect(countItem(inv, 'med_bandage')).toBe(1);
  });
});

describe('player movement', () => {
  const inp = { mx: 0, mz: 0, yaw: 0, pitch: 0, jump: false, sprint: false, crouch: false };
  const mod = { carryKg: 0, carryLimit: 25, staminaLevel: 1, stealthLevel: 1, boost: 0 };
  it('falls, lands on the ground and takes fall damage from a big drop', () => {
    const w = flatWorld();
    const s = newMoveState(0.5, 40, 0.5);
    let dmg = 0, landed = false;
    for (let i = 0; i < 120; i++) { const e = simulateMove(w, s, inp, 1 / 30, mod); dmg += e.fallDamage; landed ||= e.landed; }
    expect(landed).toBe(true);
    expect(s.y).toBeCloseTo(10, 1);
    expect(dmg).toBeGreaterThan(20);
  });
  it('walks forward and steps up one block', () => {
    const step: [number, number, number, number][] = []; for (let z = -30; z <= -4; z++) for (let x = -2; x <= 2; x++) step.push([x, 10, z, B.stone]);
    const w = flatWorld(step);
    const s = newMoveState(0.5, 10, 0.5);
    for (let i = 0; i < 60; i++) simulateMove(w, s, { ...inp, mz: 1 }, 1 / 30, mod);
    expect(s.z).toBeLessThan(-3.5); // forward is -z at yaw 0
    expect(s.y).toBeCloseTo(11, 1);
    expect(PLAYER.height).toBeGreaterThan(1.5);
  });
});

describe('ballistics helpers', () => {
  it('voxel traversal reports the first block hit', () => {
    let hit: number[] | null = null;
    traverse(0.5, 5.5, 0.5, 10.5, 5.5, 0.5, (x, y, z) => { if (x === 4) { hit = [x, y, z]; return false; } return true; });
    expect(hit).toEqual([4, 5, 0]);
  });
  it('compensates for drop more at long range', () => {
    expect(dropCompensation(800, 400, 0)).toBeGreaterThan(dropCompensation(800, 100, 0));
  });
});

describe('bot pathfinding', () => {
  it('routes around a wall', () => {
    const wall: [number, number, number, number][] = [];
    for (let x = -6; x <= 6; x++) for (let y = 10; y < 14; y++) wall.push([x, y, 5, B.stone]);
    const path = findPath(flatWorld(wall), 0, 10, 0, 0, 10, 10);
    expect(path).not.toBeNull();
    const end = path![path!.length - 1]!;
    expect(Math.hypot(end.x - 0.5, end.z - 10.5)).toBeLessThan(1.6);
    expect(path!.some((p) => Math.abs(p.x) > 6)).toBe(true);
  });
  it('climbs a one-block step', () => {
    const blocks: [number, number, number, number][] = [];
    for (let x = -3; x <= 3; x++) for (let z = 3; z <= 8; z++) blocks.push([x, 10, z, B.stone]);
    const path = findPath(flatWorld(blocks), 0, 10, 0, 0, 11, 6);
    expect(path![path!.length - 1]!.y).toBe(11);
  });
});
