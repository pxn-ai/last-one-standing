/**
 * Block registry. Every voxel type in the world is declared here so the client mesher,
 * the server simulation and ballistics all agree on material behaviour.
 */
export type MaterialKind =
  | 'none' | 'stone' | 'dirt' | 'grass' | 'sand' | 'snow' | 'ice' | 'water' | 'wood' | 'leaves'
  | 'glass' | 'metal' | 'concrete' | 'brick' | 'mud' | 'cloth' | 'gravel';

export interface BlockDef {
  id: number;
  name: string;
  solid: boolean;
  /** Light passes through; neighbouring faces are not culled against it. */
  transparent: boolean;
  liquid: boolean;
  /** Alpha-tested cutout rendering (leaves, fences, grates). */
  cutout: boolean;
  material: MaterialKind;
  /** Hit points for destruction. 0 = indestructible. */
  hardness: number;
  /** Resistance to bullet penetration: energy (J) lost per block traversed. Infinity = stops all. */
  penetration: number;
  flammable: boolean;
  /** Tyre grip multiplier for vehicles (asphalt = 1). */
  friction: number;
  emissive: boolean;
  tiles: { top: string; side: string; bottom: string };
}

const tex = (all: string) => ({ top: all, side: all, bottom: all });

type Partial2 = Omit<BlockDef, 'id' | 'name'> extends infer T ? Partial<T> : never;
const defaults: Omit<BlockDef, 'id' | 'name' | 'tiles'> = {
  solid: true, transparent: false, liquid: false, cutout: false, material: 'stone', hardness: 0,
  penetration: Infinity, flammable: false, friction: 0.8, emissive: false,
};

const list: Array<[string, Partial2 & { tiles: BlockDef['tiles'] }]> = [
  ['air', { solid: false, transparent: true, material: 'none', tiles: tex('stone') }],
  ['stone', { material: 'stone', hardness: 260, penetration: 3500, tiles: tex('stone') }],
  ['dirt', { material: 'dirt', hardness: 90, penetration: 1500, friction: 0.65, tiles: tex('dirt') }],
  ['grass', { material: 'grass', hardness: 90, penetration: 1500, friction: 0.7, tiles: { top: 'grass_top', side: 'grass_side', bottom: 'dirt' } }],
  ['sand', { material: 'sand', hardness: 70, penetration: 1800, friction: 0.45, tiles: tex('sand') }],
  ['sandstone', { material: 'stone', hardness: 180, penetration: 2600, friction: 0.7, tiles: { top: 'sandstone_top', side: 'sandstone', bottom: 'sandstone_top' } }],
  ['red_sand', { material: 'sand', hardness: 70, penetration: 1800, friction: 0.45, tiles: tex('red_sand') }],
  ['terracotta', { material: 'stone', hardness: 170, penetration: 2600, friction: 0.7, tiles: tex('terracotta') }],
  ['terracotta_dark', { material: 'stone', hardness: 170, penetration: 2600, friction: 0.7, tiles: tex('terracotta_dark') }],
  ['snow', { material: 'snow', hardness: 40, penetration: 600, friction: 0.35, tiles: { top: 'snow', side: 'snow_side', bottom: 'dirt' } }],
  ['ice', { material: 'ice', transparent: true, hardness: 60, penetration: 700, friction: 0.12, tiles: tex('ice') }],
  ['water', { solid: false, transparent: true, liquid: true, material: 'water', tiles: tex('water') }],
  ['log', { material: 'wood', hardness: 120, penetration: 650, flammable: true, tiles: { top: 'log_top', side: 'log', bottom: 'log_top' } }],
  ['pine_leaves', { material: 'leaves', transparent: true, cutout: true, hardness: 10, penetration: 40, flammable: true, tiles: tex('pine_leaves') }],
  ['oak_leaves', { material: 'leaves', transparent: true, cutout: true, hardness: 10, penetration: 40, flammable: true, tiles: tex('oak_leaves') }],
  ['cactus', { material: 'leaves', hardness: 30, penetration: 200, tiles: { top: 'cactus_top', side: 'cactus', bottom: 'cactus_top' } }],
  ['gravel', { material: 'gravel', hardness: 80, penetration: 1600, friction: 0.55, tiles: tex('gravel') }],
  ['concrete', { material: 'concrete', hardness: 320, penetration: 4200, friction: 0.95, tiles: tex('concrete') }],
  ['asphalt', { material: 'concrete', hardness: 280, penetration: 4000, friction: 1.0, tiles: tex('asphalt') }],
  ['road_line', { material: 'concrete', hardness: 280, penetration: 4000, friction: 1.0, tiles: { top: 'road_line', side: 'asphalt', bottom: 'asphalt' } }],
  ['bedrock', { material: 'stone', tiles: tex('bedrock') }],
  ['glass', { material: 'glass', transparent: true, hardness: 4, penetration: 30, tiles: tex('glass') }],
  ['brick', { material: 'brick', hardness: 200, penetration: 2800, tiles: tex('brick') }],
  ['planks', { material: 'wood', hardness: 70, penetration: 450, flammable: true, friction: 0.85, tiles: tex('planks') }],
  ['steel', { material: 'metal', hardness: 900, penetration: Infinity, friction: 0.8, tiles: tex('steel') }],
  ['container_red', { material: 'metal', hardness: 240, penetration: 900, tiles: { top: 'container_top', side: 'container_red', bottom: 'container_top' } }],
  ['container_blue', { material: 'metal', hardness: 240, penetration: 900, tiles: { top: 'container_top', side: 'container_blue', bottom: 'container_top' } }],
  ['container_green', { material: 'metal', hardness: 240, penetration: 900, tiles: { top: 'container_top', side: 'container_green', bottom: 'container_top' } }],
  ['crate', { material: 'wood', hardness: 50, penetration: 350, flammable: true, tiles: { top: 'crate_top', side: 'crate', bottom: 'crate_top' } }],
  ['fence', { material: 'wood', transparent: true, cutout: true, hardness: 25, penetration: 150, flammable: true, tiles: tex('fence') }],
  ['mud', { material: 'mud', hardness: 60, penetration: 1200, friction: 0.3, tiles: tex('mud') }],
  ['lamp', { material: 'glass', emissive: true, hardness: 20, penetration: 200, tiles: tex('lamp') }],
  ['bunker', { material: 'concrete', hardness: 600, penetration: 8000, tiles: tex('bunker') }],
  ['sandbag', { material: 'cloth', hardness: 150, penetration: 5000, tiles: { top: 'sandbag_top', side: 'sandbag', bottom: 'sandbag_top' } }],
  ['paint_red', { material: 'concrete', hardness: 300, penetration: 4000, tiles: tex('paint_red') }],
  ['paint_white', { material: 'concrete', hardness: 300, penetration: 4000, tiles: tex('paint_white') }],
  ['grate', { material: 'metal', transparent: true, cutout: true, hardness: 300, penetration: 1500, tiles: tex('grate') }],
  ['barricade', { material: 'wood', hardness: 160, penetration: 900, flammable: true, tiles: tex('barricade') }],
  ['tile_floor', { material: 'concrete', hardness: 260, penetration: 3500, tiles: tex('tile_floor') }],
  ['roof', { material: 'brick', hardness: 160, penetration: 1500, tiles: tex('roof') }],
  ['runway', { material: 'concrete', hardness: 300, penetration: 4000, friction: 1.0, tiles: { top: 'runway', side: 'concrete', bottom: 'concrete' } }],
];

export const BLOCKS: BlockDef[] = list.map(([name, d], id) => ({ ...defaults, ...d, id, name }) as BlockDef);

export const B = Object.fromEntries(BLOCKS.map((b) => [b.name, b.id])) as Record<string, number> & {
  air: 0;
};
export const BLOCK_COUNT = BLOCKS.length;

/** All texture tile names, in atlas order. */
export const TILE_NAMES: string[] = (() => {
  const set = new Set<string>();
  for (const b of BLOCKS) { set.add(b.tiles.top); set.add(b.tiles.side); set.add(b.tiles.bottom); }
  for (const extra of ['tall_grass', 'flower_red', 'flower_yellow', 'dead_bush', 'fern']) set.add(extra);
  return [...set];
})();
export const tileIndex = (name: string): number => {
  const i = TILE_NAMES.indexOf(name);
  if (i < 0) throw new Error(`Unknown tile ${name}`);
  return i;
};

/** Per-block face tiles as a flat lookup: [top, side, bottom] * blockId. */
export const BLOCK_TILES = new Uint16Array(BLOCK_COUNT * 3);
for (const b of BLOCKS) {
  BLOCK_TILES[b.id * 3] = tileIndex(b.tiles.top);
  BLOCK_TILES[b.id * 3 + 1] = tileIndex(b.tiles.side);
  BLOCK_TILES[b.id * 3 + 2] = tileIndex(b.tiles.bottom);
}

// Fast flag lookups for hot loops (mesher, collision, ballistics).
export const IS_SOLID = new Uint8Array(256);
export const IS_TRANSPARENT = new Uint8Array(256).fill(1);
export const IS_LIQUID = new Uint8Array(256);
export const IS_CUTOUT = new Uint8Array(256);
for (const b of BLOCKS) {
  IS_SOLID[b.id] = b.solid ? 1 : 0;
  IS_TRANSPARENT[b.id] = b.transparent ? 1 : 0;
  IS_LIQUID[b.id] = b.liquid ? 1 : 0;
  IS_CUTOUT[b.id] = b.cutout ? 1 : 0;
}

export const FOLIAGE = { tall_grass: 0, flower_red: 1, flower_yellow: 2, dead_bush: 3, fern: 4 } as const;
export const FOLIAGE_TILES = ['tall_grass', 'flower_red', 'flower_yellow', 'dead_bush', 'fern'];
