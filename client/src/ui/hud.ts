import { CALIBERS, HOTBAR, itemDef, ITEMS, MAP_HALF, TRAITS, TRAIT_NAMES, traitLevel, TRAIT_THRESHOLDS, type Inventory } from '@los/shared';
import { drawMarkers, mapCanvas, MAP_PX, type MapMarkers } from './map';
import { fmtTime, h, setText, setWidth, show } from './dom';

export interface HudData {
  yaw: number;
  x: number; z: number;
  health: number; boost: number;
  vestDur: number; vestMax: number; helmetDur: number; helmetMax: number;
  stamina: number; staminaMax: number; breath: number; breathMax: number; underwater: boolean;
  carry: number; carryLimit: number;
  alive: number; total: number; kills: number;
  inv: Inventory | null; slot: number; ammo: number; reserve: number;
  xp: number[];
  stormTimer: number; stormShrinking: boolean; stormStage: number; stormDmg: number; outsideStorm: boolean; distToZone: number;
  prompt: string | null;
  progress: { label: string; frac: number } | null;
  vehicle: { name: string; speed: number; hull: number; hullMax: number; fuel: number; seat: string } | null;
  spectate: { name: string; hint: string } | null;
  scope: boolean;
  spread: number;
  showCrosshair: boolean;
  flash: number;
  map: MapMarkers;
  net: string;
  ping: { x: number; z: number } | null;
}

/** All in-match overlay widgets. Updated once per rendered frame from a `HudData` snapshot. */
export class Hud {
  readonly el: HTMLDivElement;
  private compass: HTMLCanvasElement;
  private compassG: CanvasRenderingContext2D;
  private minimap: HTMLCanvasElement;
  private miniG: CanvasRenderingContext2D;
  private aliveEl: HTMLElement; private killsEl: HTMLElement; private stormBox: HTMLElement;
  private killfeed: HTMLElement;
  private bars: Record<'hp' | 'armor' | 'helm' | 'stam' | 'enc' | 'breath', { el: HTMLElement; fill: HTMLElement; txt: HTMLElement; extra?: HTMLElement }>;
  private traits: HTMLElement[] = [];
  private wName: HTMLElement; private wAmmo: HTMLElement; private wCal: HTMLElement; private weapon: HTMLElement;
  private hot: HTMLElement[] = [];
  private prompt: HTMLElement; private progress: HTMLElement; private progFill: HTMLElement; private progTxt: HTMLElement;
  private notice: HTMLElement; private toast: HTMLElement; private dmg: HTMLElement;
  private vignette: HTMLElement; private stormTint: HTMLElement; private flashEl: HTMLElement;
  private crosshair: HTMLElement; private ch: HTMLElement[] = []; private hitmarker: HTMLElement; private scope: HTMLElement;
  private vhud: HTMLElement; private vSpd: HTMLElement; private vInfo: HTMLElement;
  private spec: HTMLElement; private specWho: HTMLElement; private specHint: HTMLElement;
  private net: HTMLElement;
  private noticeTimer = 0;
  private hitTimer = 0;
  private lastSeed = -1;
  private hotKey = '';
  private personal: HTMLElement[] = [];
  showNet = false;

  constructor(root: HTMLElement) {
    this.el = h('div', 'hud', root);
    this.stormTint = h('div', 'stormtint', this.el);
    this.vignette = h('div', 'vignette', this.el);
    this.flashEl = h('div', 'flash', this.el);
    this.scope = h('div', 'scope', this.el);
    this.crosshair = h('div', 'crosshair', this.el);
    for (const c of ['h', 'h', 'v', 'v', 'dot']) this.ch.push(h('i', c, this.crosshair));
    this.hitmarker = h('div', 'hitmarker', this.el);
    this.dmg = h('div', 'damage-dir', this.el);

    const cw = h('div', 'compass', this.el);
    this.compass = h('canvas', '', cw);
    this.compass.width = 460; this.compass.height = 34;
    this.compassG = this.compass.getContext('2d')!;

    const tr = h('div', 'topright', this.el);
    const counter = h('div', 'counter', tr);
    const a = h('div', '', counter); this.aliveEl = h('b', '', a, '0'); h('span', '', a, 'ALIVE');
    const k = h('div', '', counter); this.killsEl = h('b', '', k, '0'); h('span', '', k, 'KILLS');
    this.minimap = h('canvas', 'minimap', tr);
    this.minimap.width = this.minimap.height = 210;
    this.miniG = this.minimap.getContext('2d')!;
    this.stormBox = h('div', 'stormbox', tr);

    this.killfeed = h('div', 'killfeed', this.el);
    this.net = h('div', 'netinfo', this.el);

    const bl = h('div', 'bottomleft', this.el);
    this.personal = [bl];
    const tw = h('div', 'traits', bl);
    for (const t of TRAITS) this.traits.push(h('div', '', tw, TRAIT_NAMES[t]));
    const bar = (cls: string, label: string) => {
      const el = h('div', `bar ${cls}`, bl);
      const fill = h('div', 'fill', el);
      const txt = h('div', 'txt', el, label);
      return { el, fill, txt };
    };
    this.bars = { breath: bar('breath', 'BREATH'), enc: bar('enc', 'WEIGHT'), stam: bar('stam', 'STAMINA'), helm: bar('helm', 'HELMET'), armor: bar('armor', 'VEST'), hp: bar('hp', 'HEALTH') };
    // health bar shows adrenaline boost as an overlay strip
    const boost = h('div', 'fill boost', this.bars.hp.el);
    this.bars.hp.el.insertBefore(boost, this.bars.hp.txt);
    this.bars.hp.extra = boost;

    const br = h('div', 'bottomright', this.el);
    this.personal.push(br);
    this.weapon = h('div', 'weapon', br);
    this.wName = h('div', 'name', this.weapon);
    this.wAmmo = h('div', 'ammo', this.weapon);
    this.wCal = h('div', 'cal', this.weapon);
    const hb = h('div', 'hotbar', br);
    for (let i = 0; i < 5; i++) this.hot.push(h('div', '', hb));

    this.prompt = h('div', 'prompt', this.el);
    this.progress = h('div', 'progress', this.el);
    const pb = h('div', 'bar', this.progress);
    this.progFill = h('div', 'fill', pb);
    this.progFill.style.background = '#f1c40f';
    this.progTxt = h('div', 'txt', pb);
    this.notice = h('div', 'notice', this.el);
    this.toast = h('div', 'toast', this.el);

    this.vhud = h('div', 'vehiclehud', this.el);
    this.vSpd = h('div', 'spd', this.vhud);
    this.vInfo = h('div', '', this.vhud);

    this.spec = h('div', 'spectate', this.el);
    h('div', 'label', this.spec, 'Spectating');
    this.specWho = h('div', 'who', this.spec);
    this.specHint = h('div', 'hint', this.spec);
    show(this.el, false);
  }

  setVisible(on: boolean): void { show(this.el, on); }

  setSeed(seed: number): void { if (seed !== this.lastSeed) { this.lastSeed = seed; mapCanvas(seed); } }

  // ---------------------------------------------------------------- events
  killFeed(text: string, me: boolean): void {
    const d = h('div', me ? 'me' : '', this.killfeed, text);
    while (this.killfeed.children.length > 6) this.killfeed.firstChild!.remove();
    setTimeout(() => d.remove(), 7000);
  }
  hit(head: boolean, kill: boolean): void {
    this.hitmarker.className = `hitmarker${kill ? ' kill' : head ? ' head' : ''}`;
    this.hitmarker.style.transition = 'none';
    this.hitmarker.style.opacity = '1';
    this.hitTimer = kill ? 0.5 : 0.2;
  }
  damageFrom(angle: number): void {
    const d = h('div', '', this.dmg);
    d.style.transform = `rotate(${angle - Math.PI / 2}rad) translateX(110px)`;
    setTimeout(() => d.remove(), 1200);
  }
  showNotice(msg: string, seconds = 3.5): void { this.notice.textContent = msg; this.notice.style.opacity = '1'; this.noticeTimer = seconds; }
  toastMsg(msg: string, color?: string): void {
    const d = h('div', '', this.toast, msg);
    if (color) d.style.color = color;
    while (this.toast.children.length > 5) this.toast.firstChild!.remove();
    setTimeout(() => d.remove(), 3500);
  }
  clearFeed(): void { this.killfeed.innerHTML = ''; this.toast.innerHTML = ''; this.notice.textContent = ''; this.dmg.innerHTML = ''; }

  // ---------------------------------------------------------------- per frame
  update(d: HudData, dt: number): void {
    this.noticeTimer -= dt;
    if (this.noticeTimer < 0.6) this.notice.style.opacity = String(Math.max(0, this.noticeTimer / 0.6));
    this.hitTimer -= dt;
    if (this.hitTimer <= 0 && this.hitmarker.style.opacity !== '0') { this.hitmarker.style.transition = ''; this.hitmarker.style.opacity = '0'; }

    const spectating = !!d.spectate;
    show(this.spec, spectating);
    // our own bars, weapon and hotbar mean nothing once we're out
    for (const e of this.personal) show(e, !spectating);
    if (d.spectate) { setText(this.specWho, d.spectate.name); setText(this.specHint, d.spectate.hint); }

    this.drawCompass(d.yaw, d);
    setText(this.aliveEl, String(d.alive));
    setText(this.killsEl, String(d.kills));
    this.drawMinimap(d);
    const st = d.stormShrinking ? `Storm closing · ${fmtTime(d.stormTimer)}` : `Storm ${d.stormStage === 0 ? 'forms' : 'moves'} in ${fmtTime(d.stormTimer)}`;
    setText(this.stormBox, d.outsideStorm ? `⚠ OUTSIDE SAFE ZONE (−${d.stormDmg.toFixed(1)}/s) · ${Math.round(d.distToZone)} m` : `${st} · ${d.distToZone < 1 ? 'inside next zone' : `next zone ${Math.round(d.distToZone)} m`}`);
    this.stormBox.className = d.outsideStorm ? 'stormbox warn' : 'stormbox';
    this.stormTint.style.opacity = d.outsideStorm ? '1' : '0';

    // bars
    const b = this.bars;
    setWidth(b.hp.fill, d.health / 100);
    setWidth(b.hp.extra!, Math.min(1, d.health / 100 + d.boost / 100));
    b.hp.extra!.style.display = d.boost > 0 ? 'block' : 'none';
    setText(b.hp.txt, `${Math.ceil(d.health)} HEALTH${d.boost > 0 ? ` · ADRENALINE ${Math.ceil(d.boost)}s` : ''}`);
    b.hp.el.classList.toggle('low', d.health < 30);
    show(b.armor.el, d.vestMax > 0); setWidth(b.armor.fill, d.vestDur / Math.max(1, d.vestMax)); setText(b.armor.txt, `VEST ${Math.round(d.vestDur)}`);
    show(b.helm.el, d.helmetMax > 0); setWidth(b.helm.fill, d.helmetDur / Math.max(1, d.helmetMax)); setText(b.helm.txt, `HELMET ${Math.round(d.helmetDur)}`);
    setWidth(b.stam.fill, d.stamina / d.staminaMax); setText(b.stam.txt, `STAMINA ${Math.round(d.stamina)}`);
    const encR = d.carry / Math.max(1, d.carryLimit);
    setWidth(b.enc.fill, encR / 1.5);
    b.enc.fill.style.background = encR > 1 ? '#e74c3c' : '#e67e22';
    setText(b.enc.txt, `WEIGHT ${d.carry.toFixed(1)} / ${d.carryLimit} kg${encR > 1 ? ' · OVERLOADED' : ''}`);
    show(b.breath.el, d.underwater || d.breath < d.breathMax - 0.05);
    setWidth(b.breath.fill, d.breath / d.breathMax);
    this.vignette.style.opacity = String(d.health < 35 ? (1 - d.health / 35) * 0.9 : 0);
    this.flashEl.style.opacity = String(Math.min(1, d.flash / 2));
    d.xp.forEach((x, i) => {
      const l = traitLevel(x);
      const next = TRAIT_THRESHOLDS[l] ?? null;
      const name = TRAIT_NAMES[TRAITS[i]!];
      const s = `${name.split('/')[0]} ${'★'.repeat(l)}${next !== null ? ` ${Math.round((x / next) * 100)}%` : ' MAX'}`;
      setText(this.traits[i]!, s);
    });

    // weapon & hotbar
    const held = d.inv?.hotbar[d.slot] ?? null;
    const def = held ? itemDef(held.item) : null;
    show(this.weapon, !!def && !d.vehicle?.seat.startsWith('Driver'));
    if (def) {
      setText(this.wName, def.name);
      if (def.weapon && def.weapon.class !== 'melee') {
        this.wAmmo.innerHTML = `${d.ammo}<small> / ${d.reserve}</small>`;
        const cal = def.weapon.caliber ? CALIBERS[def.weapon.caliber] : null;
        setText(this.wCal, `${cal ? cal.id : ''} · ${def.weapon.auto ? 'AUTO' : 'SEMI'} · ${def.weapon.muzzleVelocity} m/s`);
      } else if (def.kind === 'throwable') { this.wAmmo.innerHTML = `${held!.count}`; setText(this.wCal, 'Throwable · hold aim for a long throw'); }
      else { this.wAmmo.innerHTML = ''; setText(this.wCal, def.weapon?.class === 'melee' ? 'Melee' : def.kind); }
    }
    const key = d.inv ? `${d.slot}|${d.inv.hotbar.map((s) => (s ? `${s.item}:${s.count}` : '-')).join(',')}` : '';
    if (key !== this.hotKey) {
      this.hotKey = key;
      this.hot.forEach((el, i) => {
        const s = d.inv?.hotbar[i];
        const dd = s ? itemDef(s.item) : null;
        el.className = i === d.slot ? 'sel' : '';
        el.innerHTML = `<i>${i + 1}</i>${dd ? `<span class="nm">${dd.name}${s!.count > 1 ? ` ×${s!.count}` : ''}</span><span class="sw" style="background:${dd.color}"></span>` : `<span class="nm e">${HOTBAR[i]}</span>`}`;
        el.title = dd ? dd.name : HOTBAR[i]!;
      });
    }

    // centre widgets
    const ui = !spectating && !d.vehicle?.seat.startsWith('Driver');
    show(this.crosshair, ui && d.showCrosshair && !d.scope);
    show(this.scope, d.scope);
    const gap = 4 + d.spread * 6;
    this.ch[0]!.style.left = `${gap}px`; this.ch[1]!.style.left = `${-gap - 8}px`;
    this.ch[2]!.style.top = `${gap}px`; this.ch[3]!.style.top = `${-gap - 8}px`;
    show(this.prompt, !!d.prompt);
    if (d.prompt) { const p = d.prompt.split('|'); this.prompt.innerHTML = `<b>${p[0]}</b>${p[1] ?? ''}`; }
    show(this.progress, !!d.progress);
    if (d.progress) { setWidth(this.progFill, d.progress.frac); setText(this.progTxt, d.progress.label); }
    show(this.vhud, !!d.vehicle, 'flex');
    if (d.vehicle) {
      setText(this.vSpd, `${Math.round(d.vehicle.speed * 3.6)} km/h`);
      setText(this.vInfo, `${d.vehicle.name} · ${d.vehicle.seat} · Hull ${Math.round((d.vehicle.hull / d.vehicle.hullMax) * 100)}% · Fuel ${Math.round(d.vehicle.fuel * 100)}%`);
    }
    show(this.net, this.showNet);
    if (this.showNet) setText(this.net, d.net);
  }

  private drawCompass(yaw: number, d: HudData): void {
    const g = this.compassG, W = 460, H = 34;
    g.clearRect(0, 0, W, H);
    // heading in degrees, 0 = north (-z), clockwise
    const heading = ((-yaw * 180) / Math.PI + 360 * 4) % 360;
    const pxPerDeg = 3;
    g.font = 'bold 12px "Trebuchet MS", sans-serif';
    g.textAlign = 'center';
    for (let deg = Math.floor(heading - 80); deg <= heading + 80; deg++) {
      const x = W / 2 + (deg - heading) * pxPerDeg;
      const n = ((deg % 360) + 360) % 360;
      if (n % 15 !== 0) continue;
      const label = n % 90 === 0 ? ['N', 'E', 'S', 'W'][n / 90]! : n % 45 === 0 ? ['NE', 'SE', 'SW', 'NW'][(n - 45) / 90]! : String(n);
      g.fillStyle = n % 90 === 0 ? '#f1c40f' : '#dfe6e9';
      g.fillRect(x, 0, 1, n % 45 === 0 ? 8 : 5);
      g.fillText(label, x, 24);
    }
    const marker = (wx: number, wz: number, color: string) => {
      const bearing = ((Math.atan2(wx - d.x, -(wz - d.z)) * 180) / Math.PI + 360) % 360;
      let diff = bearing - heading;
      diff = ((diff + 540) % 360) - 180;
      if (Math.abs(diff) > 75) return;
      const x = W / 2 + diff * pxPerDeg;
      g.fillStyle = color;
      g.beginPath(); g.moveTo(x, H); g.lineTo(x - 5, H - 7); g.lineTo(x + 5, H - 7); g.closePath(); g.fill();
    };
    if (d.map.storm && d.outsideStorm) marker(d.map.storm.tx, d.map.storm.tz, '#b388ff');
    for (const a of d.map.airdrops) marker(a.x, a.z, '#e74c3c');
    if (d.ping) marker(d.ping.x, d.ping.z, '#f1c40f');
    g.fillStyle = '#fff';
    g.fillRect(W / 2 - 1, 0, 2, 12);
  }

  private drawMinimap(d: HudData): void {
    if (this.lastSeed < 0) return;
    const g = this.miniG, S = 210;
    const base = mapCanvas(this.lastSeed);
    const metres = 320; // visible width
    const scale = S / metres;
    const pxPerBlock = MAP_PX / (MAP_HALF * 2);
    g.fillStyle = '#123'; g.fillRect(0, 0, S, S);
    g.imageSmoothingEnabled = false;
    const sx = (d.x + MAP_HALF - metres / 2) * pxPerBlock, sz = (d.z + MAP_HALF - metres / 2) * pxPerBlock;
    g.drawImage(base, sx, sz, metres * pxPerBlock, metres * pxPerBlock, 0, 0, S, S);
    const toPx = (x: number, z: number): [number, number] => [S / 2 + (x - d.x) * scale, S / 2 + (z - d.z) * scale];
    drawMarkers(g, { ...d.map, ping: d.ping }, toPx, scale, S);
  }
}

/** Reserve ammo for the held weapon. */
export function reserveFor(inv: Inventory | null, slot: number): number {
  const s = inv?.hotbar[slot];
  if (!s) return 0;
  const def = itemDef(s.item);
  const cal = def.weapon?.caliber;
  if (!cal) return 0;
  const ammoId = CALIBERS[cal].ammoItem;
  let n = 0;
  for (const b of inv!.bag) if (b.item === ammoId) n += b.count;
  return n;
}

export const ITEM_BY_INDEX = (i: number) => ITEMS[i];
