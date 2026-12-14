/**
 * Data-driven item registry: weapons, attachments, armour, packs, medical, throwables, tools.
 * Everything gameplay-relevant (ballistics, weights, timings) lives here so that the
 * client UI and the authoritative server read the same numbers.
 */
export type Rarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
export const RARITY_COLOR: Record<Rarity, string> = {
  common: '#b8b8b8', uncommon: '#5fd35f', rare: '#4aa3ff', epic: '#b86bff', legendary: '#ffb02e',
};
export const RARITY_WEIGHT: Record<Rarity, number> = { common: 50, uncommon: 28, rare: 14, epic: 6, legendary: 2 };

export type Caliber = '9mm' | '5.56' | '7.62' | '12g' | '.308' | '.50' | 'rocket';

export interface CaliberDef {
  id: Caliber;
  /** Projectile mass (kg). */
  mass: number;
  /** Drag constant k = rho*Cd*A / (2m) in 1/m, so a_drag = -k |v| v. */
  dragK: number;
  /** Energy fraction above which the round still damages blocks it passes. */
  blockDamage: number;
  /** Gravity multiplier (rockets have sustained thrust). */
  gravityScale: number;
  ammoItem: string;
  tracer: string;
}

export const CALIBERS: Record<Caliber, CaliberDef> = {
  '9mm': { id: '9mm', mass: 0.008, dragK: 1.47e-3, blockDamage: 6, gravityScale: 1, ammoItem: 'ammo_9mm', tracer: '#ffd27a' },
  '5.56': { id: '5.56', mass: 0.004, dragK: 9.2e-4, blockDamage: 8, gravityScale: 1, ammoItem: 'ammo_556', tracer: '#ffe28a' },
  '7.62': { id: '7.62', mass: 0.008, dragK: 9.9e-4, blockDamage: 12, gravityScale: 1, ammoItem: 'ammo_762', tracer: '#ffc060' },
  '12g': { id: '12g', mass: 0.0035, dragK: 4.5e-3, blockDamage: 4, gravityScale: 1, ammoItem: 'ammo_12g', tracer: '#ffb070' },
  '.308': { id: '.308', mass: 0.0097, dragK: 7.3e-4, blockDamage: 30, gravityScale: 1, ammoItem: 'ammo_308', tracer: '#fff0a0' },
  '.50': { id: '.50', mass: 0.042, dragK: 5.7e-4, blockDamage: 140, gravityScale: 1, ammoItem: 'ammo_50', tracer: '#ffffff' },
  rocket: { id: 'rocket', mass: 2.6, dragK: 2.0e-4, blockDamage: 0, gravityScale: 0.25, ammoItem: 'ammo_rocket', tracer: '#ff6a20' },
};

export type WeaponClass = 'pistol' | 'smg' | 'ar' | 'shotgun' | 'dmr' | 'sniper' | 'launcher' | 'melee';
export type AttachmentSlot = 'optic' | 'muzzle' | 'grip' | 'mag';

export interface WeaponStats {
  class: WeaponClass;
  caliber?: Caliber;
  /** Muzzle velocity m/s. */
  muzzleVelocity: number;
  /** Damage at muzzle velocity (scaled by kinetic energy retained). */
  damage: number;
  pellets: number;
  rpm: number;
  auto: boolean;
  magSize: number;
  reloadTime: number; // s
  /** Recoil kick per shot in degrees (vertical, random horizontal amplitude). */
  recoil: { v: number; h: number; recovery: number };
  /** Hip-fire cone (deg) and aimed cone (deg). */
  spread: { hip: number; ads: number };
  headshot: number;
  /** Audible range in metres (halved by a suppressor). */
  loudness: number;
  slots: AttachmentSlot[];
  meleeRange?: number;
  explosive?: { radius: number; damage: number; blockPower: number };
  /** Rifle zero distance (sights compensate bullet drop at this range). */
  zero: number;
}

export interface AttachmentStats {
  slot: AttachmentSlot;
  zoom?: number;
  recoilV?: number; // multiplier
  recoilH?: number;
  spread?: number;
  suppress?: boolean;
  magBonus?: number; // multiplier
  reloadMul?: number;
  fits: WeaponClass[];
}

export type ItemKind =
  | 'weapon' | 'ammo' | 'attachment' | 'armor' | 'helmet' | 'backpack' | 'medical' | 'throwable'
  | 'tool' | 'deployable' | 'fuel';

export interface ItemDef {
  id: string;
  name: string;
  kind: ItemKind;
  rarity: Rarity;
  /** kg per unit. */
  weight: number;
  stack: number;
  /** Voxel icon colour scheme for UI and world models. */
  color: string;
  weapon?: WeaponStats;
  attachment?: AttachmentStats;
  armor?: { reduction: number; durability: number };
  backpack?: { capacity: number };
  medical?: { heal: number; maxTo: number; useTime: number; boost?: number };
  throwable?: { type: 'frag' | 'smoke' | 'flash' | 'molotov'; fuse: number; radius: number; damage: number };
  tool?: { type: 'wrench' | 'fuelcan'; amount: number; useTime: number };
  deployable?: { block: string; width: number; height: number };
  /** Loot spawn weight multiplier within its rarity. 0 = never spawns as loot. */
  lootWeight: number;
}

const W = (
  id: string, name: string, rarity: Rarity, weight: number, color: string, weapon: Omit<WeaponStats, 'pellets' | 'headshot' | 'zero'> & Partial<Pick<WeaponStats, 'pellets' | 'headshot' | 'zero'>>, lootWeight = 1,
): ItemDef => ({
  id, name, kind: 'weapon', rarity, weight, stack: 1, color, lootWeight,
  weapon: { pellets: 1, headshot: 2, zero: 100, ...weapon },
});

const ALL_GUNS: WeaponClass[] = ['pistol', 'smg', 'ar', 'shotgun', 'dmr', 'sniper'];
const LONG_GUNS: WeaponClass[] = ['ar', 'dmr', 'sniper'];

export const ITEMS: ItemDef[] = [
  // ---- Firearms ----
  W('pistol_m9', 'M9 Pistol', 'common', 1.0, '#3b3b3b', { class: 'pistol', caliber: '9mm', muzzleVelocity: 375, damage: 26, rpm: 420, auto: false, magSize: 15, reloadTime: 1.6, recoil: { v: 1.4, h: 0.5, recovery: 9 }, spread: { hip: 1.4, ads: 0.35 }, loudness: 90, slots: ['optic', 'muzzle', 'mag'], zero: 25 }),
  W('smg_ump', 'UMP-9', 'uncommon', 2.5, '#2d3436', { class: 'smg', caliber: '9mm', muzzleVelocity: 400, damage: 22, rpm: 720, auto: true, magSize: 30, reloadTime: 2.2, recoil: { v: 0.9, h: 0.6, recovery: 8 }, spread: { hip: 2.2, ads: 0.5 }, loudness: 110, slots: ['optic', 'muzzle', 'grip', 'mag'], zero: 50 }),
  W('ar_ranger', 'Ranger AR', 'rare', 3.4, '#4b4b3a', { class: 'ar', caliber: '5.56', muzzleVelocity: 920, damage: 31, rpm: 700, auto: true, magSize: 30, reloadTime: 2.4, recoil: { v: 1.25, h: 0.7, recovery: 7 }, spread: { hip: 2.6, ads: 0.18 }, loudness: 170, slots: ['optic', 'muzzle', 'grip', 'mag'] }),
  W('ar_bulldog', 'Bulldog AK', 'rare', 3.8, '#6b4a2b', { class: 'ar', caliber: '7.62', muzzleVelocity: 715, damage: 38, rpm: 600, auto: true, magSize: 30, reloadTime: 2.6, recoil: { v: 1.7, h: 1.0, recovery: 6 }, spread: { hip: 2.8, ads: 0.25 }, loudness: 180, slots: ['optic', 'muzzle', 'grip', 'mag'] }),
  W('sg_breacher', 'Breacher 12', 'uncommon', 3.6, '#5a3d2b', { class: 'shotgun', caliber: '12g', muzzleVelocity: 400, damage: 12, pellets: 9, rpm: 75, auto: false, magSize: 6, reloadTime: 3.4, recoil: { v: 4.5, h: 1.2, recovery: 6 }, spread: { hip: 4.5, ads: 3.2 }, loudness: 160, slots: ['optic', 'muzzle', 'grip'], headshot: 1.5, zero: 25 }),
  W('dmr_sks', 'Marksman SKS', 'epic', 3.9, '#5c4632', { class: 'dmr', caliber: '7.62', muzzleVelocity: 735, damage: 50, rpm: 300, auto: false, magSize: 10, reloadTime: 2.7, recoil: { v: 2.4, h: 0.6, recovery: 6 }, spread: { hip: 3, ads: 0.08 }, loudness: 190, slots: ['optic', 'muzzle', 'grip', 'mag'], zero: 200 }),
  W('sr_longbow', 'Longbow .308', 'epic', 4.6, '#3e4a3a', { class: 'sniper', caliber: '.308', muzzleVelocity: 850, damage: 88, rpm: 45, auto: false, magSize: 5, reloadTime: 3.2, recoil: { v: 5, h: 0.8, recovery: 5 }, spread: { hip: 5, ads: 0.03 }, loudness: 220, slots: ['optic', 'muzzle', 'mag'], headshot: 2.5, zero: 300 }),
  W('sr_thunder', 'Thunder .50', 'legendary', 12, '#22272b', { class: 'sniper', caliber: '.50', muzzleVelocity: 890, damage: 125, rpm: 40, auto: false, magSize: 5, reloadTime: 4.0, recoil: { v: 7, h: 1.2, recovery: 4 }, spread: { hip: 6, ads: 0.03 }, loudness: 300, slots: ['optic', 'mag'], headshot: 2.2, zero: 300 }, 0.6),
  W('rl_rpv', 'RPV Launcher', 'legendary', 7, '#4d5b3a', { class: 'launcher', caliber: 'rocket', muzzleVelocity: 115, damage: 40, rpm: 30, auto: false, magSize: 1, reloadTime: 4.2, recoil: { v: 6, h: 1, recovery: 3 }, spread: { hip: 2, ads: 0.4 }, loudness: 260, slots: [], explosive: { radius: 5, damage: 120, blockPower: 420 }, headshot: 1, zero: 50 }, 0.6),
  // ---- Melee ----
  W('melee_machete', 'Machete', 'common', 0.8, '#9aa3a8', { class: 'melee', muzzleVelocity: 0, damage: 42, rpm: 110, auto: true, magSize: 0, reloadTime: 0, recoil: { v: 0, h: 0, recovery: 10 }, spread: { hip: 0, ads: 0 }, loudness: 15, slots: [], meleeRange: 2.2, headshot: 1.5 }),
  W('melee_axe', 'Fire Axe', 'uncommon', 1.6, '#c0392b', { class: 'melee', muzzleVelocity: 0, damage: 58, rpm: 70, auto: true, magSize: 0, reloadTime: 0, recoil: { v: 0, h: 0, recovery: 10 }, spread: { hip: 0, ads: 0 }, loudness: 20, slots: [], meleeRange: 2.4, headshot: 1.5 }),
  // ---- Ammo ----
  { id: 'ammo_9mm', name: '9mm Rounds', kind: 'ammo', rarity: 'common', weight: 0.012, stack: 120, color: '#d4b04a', lootWeight: 1 },
  { id: 'ammo_556', name: '5.56 Rounds', kind: 'ammo', rarity: 'common', weight: 0.012, stack: 120, color: '#c9a640', lootWeight: 1 },
  { id: 'ammo_762', name: '7.62 Rounds', kind: 'ammo', rarity: 'common', weight: 0.017, stack: 120, color: '#b58d35', lootWeight: 1 },
  { id: 'ammo_12g', name: '12 Gauge Shells', kind: 'ammo', rarity: 'common', weight: 0.04, stack: 48, color: '#b33a2b', lootWeight: 0.8 },
  { id: 'ammo_308', name: '.308 Rounds', kind: 'ammo', rarity: 'uncommon', weight: 0.025, stack: 60, color: '#a88a3a', lootWeight: 0.7 },
  { id: 'ammo_50', name: '.50 BMG Rounds', kind: 'ammo', rarity: 'rare', weight: 0.11, stack: 30, color: '#8a7a3a', lootWeight: 0.5 },
  { id: 'ammo_rocket', name: 'Rockets', kind: 'ammo', rarity: 'epic', weight: 2.6, stack: 4, color: '#5b6b3a', lootWeight: 0.5 },
  // ---- Attachments ----
  { id: 'att_reddot', name: 'Red Dot Sight', kind: 'attachment', rarity: 'common', weight: 0.2, stack: 1, color: '#e74c3c', lootWeight: 1, attachment: { slot: 'optic', zoom: 1.25, fits: ALL_GUNS } },
  { id: 'att_scope2', name: '2x Scope', kind: 'attachment', rarity: 'uncommon', weight: 0.3, stack: 1, color: '#34495e', lootWeight: 1, attachment: { slot: 'optic', zoom: 2, fits: ALL_GUNS } },
  { id: 'att_scope4', name: '4x ACOG', kind: 'attachment', rarity: 'rare', weight: 0.45, stack: 1, color: '#2c3e50', lootWeight: 1, attachment: { slot: 'optic', zoom: 4, fits: LONG_GUNS } },
  { id: 'att_scope8', name: '8x Sniper Scope', kind: 'attachment', rarity: 'epic', weight: 0.6, stack: 1, color: '#1b2631', lootWeight: 0.7, attachment: { slot: 'optic', zoom: 8, fits: ['dmr', 'sniper'] } },
  { id: 'att_suppressor', name: 'Suppressor', kind: 'attachment', rarity: 'rare', weight: 0.4, stack: 1, color: '#555', lootWeight: 1, attachment: { slot: 'muzzle', suppress: true, recoilV: 0.95, fits: ['pistol', 'smg', 'ar', 'dmr', 'sniper'] } },
  { id: 'att_compensator', name: 'Compensator', kind: 'attachment', rarity: 'uncommon', weight: 0.25, stack: 1, color: '#777', lootWeight: 1, attachment: { slot: 'muzzle', recoilV: 0.75, recoilH: 0.8, fits: ['pistol', 'smg', 'ar', 'dmr'] } },
  { id: 'att_choke', name: 'Shotgun Choke', kind: 'attachment', rarity: 'uncommon', weight: 0.2, stack: 1, color: '#666', lootWeight: 0.8, attachment: { slot: 'muzzle', spread: 0.6, fits: ['shotgun'] } },
  { id: 'att_vgrip', name: 'Vertical Grip', kind: 'attachment', rarity: 'uncommon', weight: 0.2, stack: 1, color: '#444', lootWeight: 1, attachment: { slot: 'grip', recoilV: 0.8, fits: ['smg', 'ar', 'shotgun', 'dmr'] } },
  { id: 'att_agrip', name: 'Angled Grip', kind: 'attachment', rarity: 'uncommon', weight: 0.2, stack: 1, color: '#4a4a4a', lootWeight: 1, attachment: { slot: 'grip', recoilH: 0.6, spread: 0.85, fits: ['smg', 'ar', 'shotgun', 'dmr'] } },
  { id: 'att_extmag', name: 'Extended Mag', kind: 'attachment', rarity: 'rare', weight: 0.3, stack: 1, color: '#333', lootWeight: 1, attachment: { slot: 'mag', magBonus: 1.5, fits: ['pistol', 'smg', 'ar', 'dmr', 'sniper'] } },
  { id: 'att_quickmag', name: 'Quickdraw Mag', kind: 'attachment', rarity: 'uncommon', weight: 0.25, stack: 1, color: '#3a3a3a', lootWeight: 1, attachment: { slot: 'mag', reloadMul: 0.7, fits: ['pistol', 'smg', 'ar', 'dmr', 'sniper'] } },
  // ---- Armour ----
  { id: 'vest_1', name: 'Police Vest (L1)', kind: 'armor', rarity: 'common', weight: 3.5, stack: 1, color: '#3c5a7a', lootWeight: 1, armor: { reduction: 0.3, durability: 100 } },
  { id: 'vest_2', name: 'Plate Carrier (L2)', kind: 'armor', rarity: 'rare', weight: 6.5, stack: 1, color: '#55613f', lootWeight: 1, armor: { reduction: 0.42, durability: 160 } },
  { id: 'vest_3', name: 'Military Vest (L3)', kind: 'armor', rarity: 'epic', weight: 9.5, stack: 1, color: '#2f3a28', lootWeight: 0.8, armor: { reduction: 0.55, durability: 230 } },
  { id: 'helmet_1', name: 'Moto Helmet (L1)', kind: 'helmet', rarity: 'common', weight: 1.1, stack: 1, color: '#7a7a7a', lootWeight: 1, armor: { reduction: 0.3, durability: 80 } },
  { id: 'helmet_2', name: 'Combat Helmet (L2)', kind: 'helmet', rarity: 'rare', weight: 1.7, stack: 1, color: '#4f5b3a', lootWeight: 1, armor: { reduction: 0.42, durability: 150 } },
  { id: 'helmet_3', name: 'Spetsnaz Helmet (L3)', kind: 'helmet', rarity: 'epic', weight: 2.5, stack: 1, color: '#2a3326', lootWeight: 0.8, armor: { reduction: 0.55, durability: 230 } },
  // ---- Backpacks ----
  { id: 'pack_1', name: 'Daypack', kind: 'backpack', rarity: 'common', weight: 0.8, stack: 1, color: '#8e6b3e', lootWeight: 1, backpack: { capacity: 12 } },
  { id: 'pack_2', name: 'Assault Pack', kind: 'backpack', rarity: 'uncommon', weight: 1.4, stack: 1, color: '#5f6b3e', lootWeight: 1, backpack: { capacity: 22 } },
  { id: 'pack_3', name: 'Expedition Pack', kind: 'backpack', rarity: 'rare', weight: 2.2, stack: 1, color: '#3e4f6b', lootWeight: 0.8, backpack: { capacity: 34 } },
  // ---- Medical ----
  { id: 'med_bandage', name: 'Bandage', kind: 'medical', rarity: 'common', weight: 0.1, stack: 10, color: '#f5f5f5', lootWeight: 1.3, medical: { heal: 15, maxTo: 75, useTime: 3 } },
  { id: 'med_kit', name: 'Medkit', kind: 'medical', rarity: 'rare', weight: 1.0, stack: 3, color: '#e74c3c', lootWeight: 1, medical: { heal: 100, maxTo: 100, useTime: 7 } },
  { id: 'med_adrenaline', name: 'Adrenaline Shot', kind: 'medical', rarity: 'epic', weight: 0.2, stack: 3, color: '#f1c40f', lootWeight: 0.8, medical: { heal: 0, maxTo: 100, useTime: 2, boost: 25 } },
  // ---- Throwables ----
  { id: 'throw_frag', name: 'Frag Grenade', kind: 'throwable', rarity: 'uncommon', weight: 0.45, stack: 5, color: '#3d5229', lootWeight: 1, throwable: { type: 'frag', fuse: 3.5, radius: 6, damage: 110 } },
  { id: 'throw_smoke', name: 'Smoke Grenade', kind: 'throwable', rarity: 'common', weight: 0.4, stack: 5, color: '#9aa', lootWeight: 1, throwable: { type: 'smoke', fuse: 2, radius: 7, damage: 0 } },
  { id: 'throw_flash', name: 'Flashbang', kind: 'throwable', rarity: 'uncommon', weight: 0.35, stack: 5, color: '#ddd', lootWeight: 0.9, throwable: { type: 'flash', fuse: 1.8, radius: 14, damage: 0 } },
  { id: 'throw_molotov', name: 'Molotov Cocktail', kind: 'throwable', rarity: 'uncommon', weight: 0.6, stack: 5, color: '#d35400', lootWeight: 0.9, throwable: { type: 'molotov', fuse: 0, radius: 3, damage: 12 } },
  // ---- Tools & deployables ----
  { id: 'tool_wrench', name: 'Repair Wrench', kind: 'tool', rarity: 'uncommon', weight: 1.2, stack: 1, color: '#95a5a6', lootWeight: 0.8, tool: { type: 'wrench', amount: 250, useTime: 4 } },
  { id: 'tool_fuel', name: 'Jerry Can', kind: 'fuel', rarity: 'common', weight: 5, stack: 2, color: '#c0392b', lootWeight: 0.9, tool: { type: 'fuelcan', amount: 20, useTime: 3 } },
  { id: 'deploy_barricade', name: 'Barricade Kit', kind: 'deployable', rarity: 'uncommon', weight: 3, stack: 3, color: '#a0773d', lootWeight: 0.8, deployable: { block: 'barricade', width: 3, height: 2 } },
];

export const ITEM: Record<string, ItemDef> = Object.fromEntries(ITEMS.map((i) => [i.id, i]));
export const itemDef = (id: string): ItemDef => {
  const d = ITEM[id];
  if (!d) throw new Error(`Unknown item ${id}`);
  return d;
};
/** Stable numeric ids for the wire protocol. */
export const ITEM_INDEX: Record<string, number> = Object.fromEntries(ITEMS.map((i, n) => [i.id, n]));

/** Hotbar slots 1-5. */
export const HOTBAR = ['primary', 'secondary', 'sidearm', 'melee', 'throwable'] as const;
export type HotbarSlot = (typeof HOTBAR)[number];

export function hotbarSlotFor(def: ItemDef): HotbarSlot[] {
  if (def.kind === 'throwable') return ['throwable'];
  if (def.kind !== 'weapon' || !def.weapon) return [];
  switch (def.weapon.class) {
    case 'melee': return ['melee'];
    case 'pistol': return ['sidearm', 'secondary'];
    default: return ['primary', 'secondary'];
  }
}
