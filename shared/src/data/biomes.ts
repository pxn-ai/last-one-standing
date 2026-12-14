import { B } from './blocks';

export type BiomeId =
  | 'ocean' | 'beach' | 'plains' | 'pine_forest' | 'alpine' | 'snow_peaks' | 'canyon' | 'metropolis'
  | 'industrial' | 'military' | 'river' | 'archipelago';

export interface BiomeDef {
  id: BiomeId;
  index: number;
  name: string;
  /** Minimap / full map colour (hex). */
  color: number;
  surface: number;
  subsurface: number;
  trees: 'none' | 'pine' | 'oak' | 'cactus' | 'mixed';
  treeDensity: number; // chance per column
  foliageDensity: number;
  footstep: string;
}

const defs: Omit<BiomeDef, 'index'>[] = [
  { id: 'ocean', name: 'Open Sea', color: 0x2a5d9c, surface: B.sand, subsurface: B.sand, trees: 'none', treeDensity: 0, foliageDensity: 0, footstep: 'sand' },
  { id: 'beach', name: 'Coastline', color: 0xdcd08f, surface: B.sand, subsurface: B.sand, trees: 'none', treeDensity: 0, foliageDensity: 0.01, footstep: 'sand' },
  { id: 'plains', name: 'Meadows', color: 0x6aa84f, surface: B.grass, subsurface: B.dirt, trees: 'oak', treeDensity: 0.004, foliageDensity: 0.18, footstep: 'grass' },
  { id: 'pine_forest', name: 'Pine Forest', color: 0x2f6b3a, surface: B.grass, subsurface: B.dirt, trees: 'pine', treeDensity: 0.026, foliageDensity: 0.12, footstep: 'grass' },
  { id: 'alpine', name: 'Alpine Ridge', color: 0x7d8c74, surface: B.grass, subsurface: B.stone, trees: 'pine', treeDensity: 0.012, foliageDensity: 0.05, footstep: 'stone' },
  { id: 'snow_peaks', name: 'Snow Peaks', color: 0xeef3f7, surface: B.snow, subsurface: B.stone, trees: 'none', treeDensity: 0, foliageDensity: 0, footstep: 'snow' },
  { id: 'canyon', name: 'Arid Canyon', color: 0xc8733f, surface: B.red_sand, subsurface: B.terracotta, trees: 'cactus', treeDensity: 0.003, foliageDensity: 0.02, footstep: 'sand' },
  { id: 'metropolis', name: 'Voxel Metropolis', color: 0x8b8f96, surface: B.concrete, subsurface: B.stone, trees: 'none', treeDensity: 0, foliageDensity: 0, footstep: 'concrete' },
  { id: 'industrial', name: 'Industrial Port', color: 0x9a8e7c, surface: B.concrete, subsurface: B.stone, trees: 'none', treeDensity: 0, foliageDensity: 0, footstep: 'concrete' },
  { id: 'military', name: 'Military Base', color: 0x6d6a4f, surface: B.gravel, subsurface: B.stone, trees: 'none', treeDensity: 0, foliageDensity: 0, footstep: 'gravel' },
  { id: 'river', name: 'River', color: 0x3f7fc0, surface: B.sand, subsurface: B.dirt, trees: 'none', treeDensity: 0, foliageDensity: 0, footstep: 'sand' },
  { id: 'archipelago', name: 'Coastal Archipelago', color: 0x8fbf6a, surface: B.grass, subsurface: B.sand, trees: 'oak', treeDensity: 0.01, foliageDensity: 0.12, footstep: 'grass' },
];

export const BIOMES: BiomeDef[] = defs.map((d, index) => ({ ...d, index }));
export const BIOME_BY_ID = Object.fromEntries(BIOMES.map((b) => [b.id, b])) as Record<BiomeId, BiomeDef>;
