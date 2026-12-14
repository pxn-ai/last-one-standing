import { ITEMS, RARITY_WEIGHT, itemDef, type ItemDef, type ItemKind, type Rarity } from '../data/items';
import { ammoItemFor, newStack, type ItemStack } from './inventory';

type Rng = () => number;
const RARITY_ORDER: Rarity[] = ['common', 'uncommon', 'rare', 'epic', 'legendary'];
const CATEGORY: [ItemKind[], number][] = [
  [['weapon'], 26], [['ammo'], 16], [['attachment'], 14], [['armor', 'helmet'], 11], [['backpack'], 6],
  [['medical'], 14], [['throwable'], 8], [['tool', 'fuel', 'deployable'], 5],
];

function pickWeighted<T>(rng: Rng, items: T[], weight: (t: T) => number): T {
  let total = 0;
  for (const i of items) total += weight(i);
  let r = rng() * total;
  for (const i of items) { r -= weight(i); if (r <= 0) return i; }
  return items[items.length - 1]!;
}

/** Tier 0 = scattered houses, 1 = towns/city, 2 = military/industrial, 3 = vaults, strongholds, airdrops. */
function rarityWeight(def: ItemDef, tier: number): number {
  const r = RARITY_ORDER.indexOf(def.rarity);
  const shift = [1, 1.4, 2.2, 4][tier] ?? 1;
  return RARITY_WEIGHT[def.rarity] * Math.pow(shift, r) * (tier >= 3 && r < 2 ? 0.25 : 1) * def.lootWeight;
}

function withExtras(rng: Rng, def: ItemDef): ItemStack[] {
  const out: ItemStack[] = [];
  const s = newStack(def.id);
  if (def.weapon && def.weapon.class !== 'melee') {
    s.ammo = Math.floor(def.weapon.magSize * (0.3 + rng() * 0.7));
    const ammo = ammoItemFor(def.weapon);
    if (ammo) {
      const ad = itemDef(ammo);
      out.push(newStack(ammo, Math.max(1, Math.min(ad.stack, Math.round(def.weapon.magSize * (1.5 + rng() * 2))))));
    }
  } else if (def.kind === 'ammo') s.count = Math.max(1, Math.round(def.stack * (0.25 + rng() * 0.35)));
  else if (def.kind === 'medical') s.count = def.id === 'med_bandage' ? 2 + Math.floor(rng() * 4) : 1;
  else if (def.kind === 'throwable') s.count = 1 + Math.floor(rng() * 2);
  else if (def.kind === 'deployable') s.count = 1 + Math.floor(rng() * 2);
  out.unshift(s);
  return out;
}

export function rollLoot(rng: Rng, tier: number): ItemStack[] {
  const [kinds] = pickWeighted(rng, CATEGORY, (c) => c[1] * (tier >= 2 && c[0][0] === 'weapon' ? 1.3 : 1));
  const pool = ITEMS.filter((d) => kinds.includes(d.kind) && d.lootWeight > 0);
  const def = pickWeighted(rng, pool, (d) => rarityWeight(d, tier));
  const out = withExtras(rng, def);
  if (tier >= 2 && rng() < 0.4) out.push(...withExtras(rng, pickWeighted(rng, ITEMS.filter((d) => d.kind === 'medical' || d.kind === 'attachment'), (d) => rarityWeight(d, tier))));
  return out;
}

/** Airdrop / stronghold cache: one high-tier weapon, armour and supplies. */
export function rollCache(rng: Rng): ItemStack[] {
  const weapons = ITEMS.filter((d) => d.weapon && (d.rarity === 'legendary' || d.rarity === 'epic'));
  const out = withExtras(rng, pickWeighted(rng, weapons, (d) => (d.rarity === 'legendary' ? 2 : 1)));
  out.push(newStack(rng() < 0.5 ? 'vest_3' : 'helmet_3'));
  out.push(newStack(rng() < 0.5 ? 'att_scope8' : 'att_scope4'));
  out.push(newStack('med_kit', 1 + Math.floor(rng() * 2)));
  if (rng() < 0.6) out.push(newStack('med_adrenaline'));
  if (rng() < 0.5) out.push(newStack('throw_frag', 2));
  return out;
}

/** Faction soldier gear. */
export function guardLoadout(rng: Rng): ItemStack[] {
  const w = rng() < 0.5 ? 'ar_ranger' : rng() < 0.5 ? 'ar_bulldog' : 'dmr_sks';
  const out = withExtras(rng, itemDef(w));
  out.push(newStack(rng() < 0.6 ? 'vest_2' : 'vest_3'), newStack('helmet_2'), newStack('med_bandage', 3));
  if (rng() < 0.3) out.push(newStack('throw_frag'));
  return out;
}
