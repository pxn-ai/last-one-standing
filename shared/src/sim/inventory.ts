import { PLAYER } from '../constants';
import { HOTBAR, hotbarSlotFor, ITEM, itemDef, type AttachmentSlot, type ItemDef, type WeaponStats } from '../data/items';

export interface ItemStack {
  item: string;
  count: number;
  /** Rounds currently in the magazine (weapons). */
  ammo?: number;
  /** Attached item ids by slot (weapons). */
  att?: Partial<Record<AttachmentSlot, string>>;
  /** Remaining durability (armour). */
  dur?: number;
}

export interface Inventory {
  hotbar: (ItemStack | null)[];
  bag: ItemStack[];
  vest: ItemStack | null;
  helmet: ItemStack | null;
  backpack: ItemStack | null;
}

export type InvLoc = { loc: 'hot'; idx: number } | { loc: 'bag'; idx: number } | { loc: 'eq'; slot: 'vest' | 'helmet' | 'backpack' } | { loc: 'att'; hot: number; slot: AttachmentSlot } | { loc: 'ground'; id: number; idx?: number };

export const newInventory = (): Inventory => ({ hotbar: [null, null, null, null, null], bag: [], vest: null, helmet: null, backpack: null });

export function stackWeight(s: ItemStack | null | undefined): number {
  if (!s) return 0;
  const d = ITEM[s.item];
  if (!d) return 0;
  let w = d.weight * s.count;
  if (s.att) for (const a of Object.values(s.att)) if (a) w += ITEM[a]?.weight ?? 0;
  if (s.ammo && d.weapon?.caliber) w += s.ammo * (ITEM[`ammo_${calKey(d.weapon.caliber)}`]?.weight ?? 0);
  return w;
}
const calKey = (c: string) => ({ '9mm': '9mm', '5.56': '556', '7.62': '762', '12g': '12g', '.308': '308', '.50': '50', rocket: 'rocket' })[c] ?? c;
export const ammoItemFor = (w: WeaponStats): string | null => (w.caliber ? `ammo_${calKey(w.caliber)}` : null);

export function carryWeight(inv: Inventory): number {
  let w = 0;
  for (const s of inv.hotbar) w += stackWeight(s);
  for (const s of inv.bag) w += stackWeight(s);
  w += stackWeight(inv.vest) + stackWeight(inv.helmet) + stackWeight(inv.backpack);
  return w;
}
export function carryLimit(inv: Inventory): number {
  return PLAYER.baseCarryKg + (inv.backpack ? ITEM[inv.backpack.item]?.backpack?.capacity ?? 0 : 0);
}
/** Hard cap: you cannot pick up beyond 1.5x your comfortable limit. */
export const hardCap = (inv: Inventory) => carryLimit(inv) * 1.5;

export function countItem(inv: Inventory, id: string): number {
  let n = 0;
  for (const s of inv.bag) if (s.item === id) n += s.count;
  return n;
}
export function takeItem(inv: Inventory, id: string, n: number): number {
  let taken = 0;
  for (let i = inv.bag.length - 1; i >= 0 && taken < n; i--) {
    const s = inv.bag[i]!;
    if (s.item !== id) continue;
    const t = Math.min(s.count, n - taken);
    s.count -= t;
    taken += t;
    if (s.count <= 0) inv.bag.splice(i, 1);
  }
  return taken;
}
export function addToBag(inv: Inventory, s: ItemStack): void {
  const d = itemDef(s.item);
  if (d.stack > 1) {
    for (const b of inv.bag) {
      if (b.item !== s.item || b.count >= d.stack) continue;
      const t = Math.min(d.stack - b.count, s.count);
      b.count += t;
      s.count -= t;
      if (s.count <= 0) return;
    }
  }
  while (s.count > d.stack) { inv.bag.push({ ...s, count: d.stack }); s.count -= d.stack; }
  if (s.count > 0) inv.bag.push(s);
}

/** Effective magazine size and multipliers including attachments. */
export function weaponMods(s: ItemStack): { mag: number; recoilV: number; recoilH: number; spread: number; zoom: number; suppressed: boolean; reload: number } {
  const w = itemDef(s.item).weapon!;
  let mag = w.magSize, recoilV = 1, recoilH = 1, spread = 1, zoom = 1, suppressed = false, reload = 1;
  for (const a of Object.values(s.att ?? {})) {
    const at = a ? ITEM[a]?.attachment : undefined;
    if (!at) continue;
    if (at.magBonus) mag = Math.round(mag * at.magBonus);
    if (at.recoilV) recoilV *= at.recoilV;
    if (at.recoilH) recoilH *= at.recoilH;
    if (at.spread) spread *= at.spread;
    if (at.zoom) zoom = at.zoom;
    if (at.suppress) suppressed = true;
    if (at.reloadMul) reload *= at.reloadMul;
  }
  return { mag, recoilV, recoilH, spread, zoom, suppressed, reload };
}

export function newStack(id: string, count = 1): ItemStack {
  const d = itemDef(id);
  const s: ItemStack = { item: id, count };
  if (d.weapon) { s.ammo = d.weapon.class === 'melee' ? 0 : d.weapon.magSize; s.att = {}; }
  if (d.armor) s.dur = d.armor.durability;
  return s;
}

const armorTier = (d: ItemDef) => d.armor?.reduction ?? d.backpack?.capacity ?? 0;

/**
 * Auto-placement used when picking something up: equip if it is an upgrade or the slot is
 * empty, put weapons in a free hotbar slot, attach attachments to the held weapon if they fit,
 * otherwise put it in the bag. Returns any item that was displaced (dropped to the ground).
 */
export function autoPlace(inv: Inventory, s: ItemStack, activeHot: number): ItemStack[] {
  const d = itemDef(s.item);
  const dropped: ItemStack[] = [];
  if (d.kind === 'armor' || d.kind === 'helmet' || d.kind === 'backpack') {
    const slot = d.kind === 'armor' ? 'vest' : d.kind;
    const cur = inv[slot];
    if (!cur) { inv[slot] = s; return dropped; }
    if (armorTier(d) > armorTier(itemDef(cur.item))) { inv[slot] = s; dropped.push(cur); return dropped; }
    dropped.push(s);
    return dropped;
  }
  if (d.kind === 'weapon' || d.kind === 'throwable') {
    for (const slotName of hotbarSlotFor(d)) {
      const i = HOTBAR.indexOf(slotName);
      const cur = inv.hotbar[i];
      if (!cur) { inv.hotbar[i] = s; return dropped; }
      if (d.kind === 'throwable' && cur.item === s.item) { cur.count += s.count; return dropped; }
    }
    if (d.kind === 'throwable') { addToBag(inv, s); return dropped; }
    inv.bag.push(s);
    return dropped;
  }
  if (d.kind === 'attachment' && d.attachment) {
    const tryAttach = (i: number): boolean => {
      const w = inv.hotbar[i];
      if (!w) return false;
      const wd = itemDef(w.item).weapon;
      if (!wd || !wd.slots.includes(d.attachment!.slot) || !d.attachment!.fits.includes(wd.class)) return false;
      w.att = w.att ?? {};
      if (w.att[d.attachment!.slot]) return false;
      w.att[d.attachment!.slot] = s.item;
      return true;
    };
    if (tryAttach(activeHot)) return dropped;
    for (let i = 0; i < 3; i++) if (tryAttach(i)) return dropped;
  }
  addToBag(inv, s);
  return dropped;
}

export const ALL_ATTACHMENT_SLOTS: AttachmentSlot[] = ['optic', 'muzzle', 'grip', 'mag'];
