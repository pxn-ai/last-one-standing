import {
  ALL_ATTACHMENT_SLOTS, carryLimit, carryWeight, hardCap, HOTBAR, ITEM, itemDef, RARITY_COLOR, stackWeight, weaponMods,
  type InvAction, type Inventory, type InvLoc, type ItemStack,
} from '@los/shared';
import { esc, h, show } from './dom';

export interface GroundEntry { id: number; stack: ItemStack }
export interface ContainerView { id: number; title: string; items: ItemStack[] }

/**
 * Weight-based drag-and-drop inventory (Tab). Drag between hotbar, equipment, attachment
 * sockets, backpack and the ground / open crate. Double-click uses or equips, right-click drops.
 */
export class InventoryUI {
  readonly el: HTMLDivElement;
  private left: HTMLElement; private mid: HTMLElement; private right: HTMLElement;
  private tip: HTMLElement;
  open = false;
  private drag: InvLoc | null = null;
  private key = '';
  send: (a: InvAction) => void = () => {};
  onClose: () => void = () => {};

  constructor(root: HTMLElement) {
    this.el = h('div', 'panel inv', root);
    this.left = h('div', 'section', this.el);
    this.mid = h('div', 'section', this.el);
    this.right = h('div', 'section', this.el);
    this.tip = h('div', 'tip', document.body);
    show(this.el, false);
  }

  toggle(on = !this.open): void {
    this.open = on;
    show(this.el, on, 'grid');
    this.key = '';
    if (!on) { this.tip.style.display = 'none'; this.onClose(); }
  }

  render(inv: Inventory | null, ground: GroundEntry[], container: ContainerView | null, slot: number): void {
    if (!this.open || !inv) return;
    const key = JSON.stringify([inv, ground.map((g) => [g.id, g.stack.item, g.stack.count]), container, slot]);
    if (key === this.key) return;
    this.key = key;
    this.left.innerHTML = ''; this.mid.innerHTML = ''; this.right.innerHTML = '';

    h('h3', '', this.left, 'Equipment');
    this.slotEl(this.left, inv.vest, { loc: 'eq', slot: 'vest' }, 'Vest');
    this.slotEl(this.left, inv.helmet, { loc: 'eq', slot: 'helmet' }, 'Helmet');
    this.slotEl(this.left, inv.backpack, { loc: 'eq', slot: 'backpack' }, 'Backpack');
    h('h3', '', this.left, 'Hotbar').style.marginTop = '12px';
    inv.hotbar.forEach((s, i) => {
      const el = this.slotEl(this.left, s, { loc: 'hot', idx: i }, `${i + 1} · ${HOTBAR[i]}`);
      if (i === slot) el.style.borderColor = '#f1c40f';
      const def = s ? itemDef(s.item) : null;
      if (def?.weapon && def.weapon.slots.length) {
        const atts = h('div', 'atts', el);
        for (const a of ALL_ATTACHMENT_SLOTS) {
          if (!def.weapon.slots.includes(a)) continue;
          const id = s!.att?.[a];
          const ae = h('div', `att${id ? ' full' : ''}`, atts, id ? ITEM[id]?.name ?? id : a);
          this.dropTarget(ae, { loc: 'att', hot: i, slot: a });
          if (id) {
            ae.draggable = true;
            ae.addEventListener('dragstart', (e) => { e.stopPropagation(); this.drag = { loc: 'att', hot: i, slot: a }; e.dataTransfer?.setData('text/plain', 'x'); });
            this.tipFor(ae, { item: id, count: 1 });
          }
        }
      }
    });

    const w = carryWeight(inv), lim = carryLimit(inv);
    h('h3', '', this.mid, `Backpack · ${w.toFixed(1)} / ${lim} kg (max ${hardCap(inv).toFixed(0)})`);
    const wb = h('div', 'bar weightbar', this.mid);
    const f = h('div', 'fill', wb);
    f.style.width = `${Math.min(1, w / hardCap(inv)) * 100}%`;
    f.style.background = w > lim ? '#e74c3c' : '#e67e22';
    h('div', 'txt', wb, w > lim ? 'Overloaded: slower, jumps lower, stamina drains faster' : 'Within carry limit');
    const bagList = h('div', '', this.mid);
    bagList.style.marginTop = '8px';
    bagList.style.minHeight = '300px';
    this.dropTarget(bagList, { loc: 'bag', idx: -1 });
    if (!inv.bag.length) h('div', 'hint', bagList, 'Empty. Drag items here.');
    inv.bag.forEach((s, i) => this.slotEl(bagList, s, { loc: 'bag', idx: i }, ''));

    h('h3', '', this.right, container ? container.title : 'Nearby');
    if (container) {
      if (!container.items.length) h('div', 'hint', this.right, 'Empty');
      container.items.forEach((s, i) => {
        const el = this.slotEl(this.right, s, { loc: 'ground', id: container.id, idx: i }, '');
        el.addEventListener('click', () => this.send({ a: 'take', id: container.id, idx: i }));
      });
    } else {
      if (!ground.length) h('div', 'hint', this.right, 'Nothing on the ground within reach.');
      for (const g of ground) {
        const el = this.slotEl(this.right, g.stack, { loc: 'ground', id: g.id }, '');
        el.addEventListener('click', () => this.send({ a: 'use', from: { loc: 'ground', id: g.id } }));
      }
    }
    const dz = h('div', 'dropzone', this.right, 'Drop here to put on the ground');
    this.dropTarget(dz, { loc: 'ground', id: 0 }, true);
    const help = h('div', 'hint', this.right);
    help.style.marginTop = '12px';
    help.innerHTML = 'Drag to move or equip · Double-click to use / equip · Right-click to drop · Click ground items to pick up · Tab to close';
  }

  private slotEl(parent: HTMLElement, s: ItemStack | null, loc: InvLoc, label: string): HTMLDivElement {
    const el = h('div', `slot${s ? '' : ' empty'}`, parent);
    if (s) {
      const d = itemDef(s.item);
      const rar = h('div', 'rar', el); rar.style.background = RARITY_COLOR[d.rarity];
      h('div', 'n', el, d.name);
      const sub: string[] = [];
      if (label) sub.push(label);
      if (d.weapon && d.weapon.class !== 'melee') sub.push(`${s.ammo ?? 0}/${weaponMods(s).mag} ${d.weapon.caliber}`);
      if (s.dur !== undefined && d.armor) sub.push(`${Math.round(s.dur)}/${d.armor.durability}`);
      sub.push(`${stackWeight(s).toFixed(1)} kg`);
      h('div', 'sub', el, sub.join(' · '));
      if (s.count > 1) h('div', 'cnt', el, `×${s.count}`);
      el.draggable = true;
      el.addEventListener('dragstart', (e) => { this.drag = loc; e.dataTransfer?.setData('text/plain', 'x'); });
      el.addEventListener('dblclick', () => this.send({ a: 'use', from: loc }));
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (loc.loc !== 'ground') this.send({ a: 'drop', from: loc }); });
      this.tipFor(el, s);
    } else {
      h('div', 'n', el, label || 'Empty');
      h('div', 'sub', el, 'empty');
    }
    if (loc.loc !== 'ground') this.dropTarget(el, loc);
    return el;
  }

  private dropTarget(el: HTMLElement, to: InvLoc, drop = false): void {
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
    el.addEventListener('dragleave', () => el.classList.remove('over'));
    el.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation();
      el.classList.remove('over');
      const from = this.drag;
      this.drag = null;
      if (!from) return;
      if (drop) { if (from.loc !== 'ground') this.send({ a: 'drop', from }); return; }
      if (from.loc === 'ground' && from.idx !== undefined && to.loc === 'bag') { this.send({ a: 'take', id: from.id, idx: from.idx }); return; }
      this.send({ a: 'move', from, to });
    });
  }

  private tipFor(el: HTMLElement, s: ItemStack): void {
    el.addEventListener('mousemove', (e) => {
      const d = itemDef(s.item);
      const lines = [`<b style="color:${RARITY_COLOR[d.rarity]}">${esc(d.name)}</b> <span style="color:#9aa7b4">${d.rarity} ${d.kind}</span>`];
      if (d.weapon) {
        const w = d.weapon;
        if (w.class !== 'melee') lines.push(`${w.caliber} · ${w.muzzleVelocity} m/s · ${w.rpm} rpm · ${w.auto ? 'automatic' : 'semi-auto'}`, `Damage ${w.damage}${w.pellets > 1 ? ` ×${w.pellets}` : ''} · Mag ${w.magSize} · Reload ${w.reloadTime}s`);
        else lines.push(`Melee · Damage ${w.damage} · Reach ${w.meleeRange ?? 2} m`);
        if (w.slots.length) lines.push(`Attachments: ${w.slots.join(', ')}`);
      }
      if (d.attachment) {
        const a = d.attachment;
        const fx = [a.zoom ? `${a.zoom}× zoom` : '', a.recoilV ? `recoil ×${a.recoilV}` : '', a.spread ? `spread ×${a.spread}` : '', a.suppress ? 'suppressed' : '', a.magBonus ? `mag ×${a.magBonus}` : '', a.reloadMul ? `reload ×${a.reloadMul}` : ''].filter(Boolean);
        lines.push(`${a.slot}: ${fx.join(', ')}`, `Fits: ${a.fits.join(', ')}`);
      }
      if (d.armor) lines.push(`Damage reduction ${Math.round(d.armor.reduction * 100)}% · Durability ${d.armor.durability}`);
      if (d.backpack) lines.push(`+${d.backpack.capacity} kg carry capacity`);
      if (d.medical) lines.push(`${d.medical.heal ? `Heals ${d.medical.heal} (up to ${d.medical.maxTo})` : ''}${d.medical.boost ? ` · ${d.medical.boost}s adrenaline` : ''} · ${d.medical.useTime}s`);
      if (d.throwable) lines.push(`${d.throwable.type} · fuse ${d.throwable.fuse}s · radius ${d.throwable.radius} m`);
      if (d.tool) lines.push(`${d.tool.type === 'wrench' ? 'Repairs' : 'Refuels'} vehicles · ${d.tool.useTime}s`);
      if (d.deployable) lines.push(`Builds a ${d.deployable.width}×${d.deployable.height} ${d.deployable.block} wall`);
      lines.push(`<span style="color:#9aa7b4">${d.weight} kg each</span>`);
      this.tip.innerHTML = lines.join('<br>');
      this.tip.style.display = 'block';
      this.tip.style.left = `${Math.min(window.innerWidth - 290, e.clientX + 14)}px`;
      this.tip.style.top = `${Math.min(window.innerHeight - 160, e.clientY + 14)}px`;
    });
    el.addEventListener('mouseleave', () => { this.tip.style.display = 'none'; });
  }
}
