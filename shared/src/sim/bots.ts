import { WATER_LEVEL } from '../constants';
import { IS_LIQUID, IS_SOLID } from '../data/blocks';
import { CALIBERS, itemDef } from '../data/items';
import { clamp } from '../math';
import { BTN, OBJ, type InputFrame } from '../net/protocol';
import { ammoItemFor, carryLimit, carryWeight, countItem, weaponMods, type ItemStack } from './inventory';
import type { Match, SPlayer } from './match';
import { findPath, type NavPoint } from './nav';
import { STORM_STAGES } from './storm';

export interface Brain {
  threat: number;
  enemy: number;
  perceiveT: number;
  trackT: number;
  aimErr: number;
  strafe: number;
  strafeT: number;
  loot: number;
  lootT: number;
  ignore: Set<number>;
  wx: number; wz: number; wanderT: number;
  stuckT: number; lastX: number; lastZ: number; checkT: number;
  seq: number;
  fireToggle: boolean;
  yaw: number; pitch: number;
  glideX: number; glideZ: number; glidePicked: boolean;
  throwT: number;
  detourT: number;
  steerT: number;
  steerOff: number;
  steerHold: number;
  crouchT: number;
  rng: number;
  /** progress watchdog: best distance to the current goal and time since it last improved */
  progD: number; progT: number; goalKey: number;
  /** time the ledge guard has been holding us back */
  ledgeT: number;
  /** A* path to the current goal */
  path: NavPoint[] | null; pathI: number; pathKey: number; pathT: number;
}

export function newBrain(): Brain {
  return {
    threat: 0, enemy: 0, perceiveT: 0, trackT: 0, aimErr: 4, strafe: 1, strafeT: 0, loot: 0, lootT: 0, ignore: new Set(),
    wx: 0, wz: 0, wanderT: 0, stuckT: 0, lastX: 0, lastZ: 0, checkT: 0, seq: 0, fireToggle: false, yaw: 0, pitch: 0,
    glideX: 0, glideZ: 0, glidePicked: false, throwT: 3, detourT: 0, steerT: 0, steerOff: 0, steerHold: 0, crouchT: 0, rng: 1, progD: Infinity, progT: 0, goalKey: 0, ledgeT: 0, path: null, pathI: 0, pathKey: 0, pathT: 0,
  };
}

const wrapAngle = (a: number) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
/** yaw that faces (dx, dz) with the player's convention (forward = -z at yaw 0) */
const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);

function turnTowards(b: Brain, yaw: number, pitch: number, rate: number, dt: number): void {
  const d = wrapAngle(yaw - b.yaw);
  b.yaw = wrapAngle(b.yaw + clamp(d, -rate * dt, rate * dt));
  b.pitch += clamp(pitch - b.pitch, -rate * dt, rate * dt);
}

/** Usable gun score: prefer loaded long guns, then anything with ammo. */
function weaponScore(p: SPlayer, s: ItemStack | null, dist: number): number {
  if (!s) return -1;
  const d = itemDef(s.item);
  const w = d.weapon;
  if (!w) return d.throwable ? -1 : -1;
  if (w.class === 'melee') return dist < 2.5 ? 50 : 0.5;
  const ammo = ammoItemFor(w);
  const total = (s.ammo ?? 0) + (ammo ? countItem(p.inv, ammo) : 0);
  if (total <= 0) return 0;
  const ideal = { pistol: 20, smg: 22, ar: 60, shotgun: 10, dmr: 90, sniper: 140, launcher: 60, melee: 2 }[w.class];
  const fit = 1 / (1 + Math.abs(dist - ideal) / Math.max(15, ideal));
  return 10 + w.damage * (w.auto ? 1.4 : 1) * fit + (w.class === 'launcher' && dist < 12 ? -30 : 0);
}

function bestSlot(p: SPlayer, dist: number): number {
  let best = p.slot, bs = -1;
  for (let i = 0; i < 4; i++) {
    const s = weaponScore(p, p.inv.hotbar[i] ?? null, dist);
    if (s > bs) { bs = s; best = i; }
  }
  return best;
}

export function wantsItem(p: SPlayer, s: ItemStack): boolean {
  const d = itemDef(s.item);
  if (d.kind === 'tool' || d.kind === 'fuel' || d.kind === 'deployable') return false;
  if (carryWeight(p.inv) + d.weight * s.count > carryLimit(p.inv) * 1.05) return false;
  if (d.kind === 'ammo') {
    return p.inv.hotbar.some((h) => h && itemDef(h.item).weapon && ammoItemFor(itemDef(h.item).weapon!) === s.item) && countItem(p.inv, s.item) < 200;
  }
  if (d.kind === 'weapon') {
    const w = d.weapon!;
    if (w.class === 'melee') return false;
    const have = p.inv.hotbar.filter((h, i) => i < 3 && h).map((h) => itemDef(h!.item));
    if (have.some((h) => h.id === d.id)) return false;
    if (have.length < 2) return true;
    const order = ['common', 'uncommon', 'rare', 'epic', 'legendary'];
    return have.some((h) => order.indexOf(h.rarity) < order.indexOf(d.rarity));
  }
  if (d.kind === 'armor') return !p.inv.vest || (p.inv.vest.item < s.item);
  if (d.kind === 'helmet') return !p.inv.helmet || (p.inv.helmet.item < s.item);
  if (d.kind === 'backpack') return !p.inv.backpack || (p.inv.backpack.item < s.item);
  if (d.kind === 'medical') return countItem(p.inv, s.item) < (s.item === 'med_bandage' ? 10 : 3);
  if (d.kind === 'throwable') return countItem(p.inv, s.item) < 3 && !p.inv.hotbar[4];
  if (d.kind === 'attachment') {
    return p.inv.hotbar.some((h, i) => {
      if (i > 2 || !h) return false;
      const w = itemDef(h.item).weapon;
      return !!w && d.attachment!.fits.includes(w.class) && w.slots.includes(d.attachment!.slot) && !h.att?.[d.attachment!.slot];
    });
  }
  return true;
}

function visible(m: Match, p: SPlayer, q: SPlayer, range: number): boolean {
  const [ex, ey, ez] = p.eye();
  const tx = q.ms.x, ty = q.ms.y + 1.2, tz = q.ms.z;
  const d = Math.hypot(tx - ex, ty - ey, tz - ez);
  if (d > range) return false;
  // smoke screens break line of sight
  for (const o of m.objects.values()) {
    if (o.kind !== OBJ.smoke) continue;
    const r = 6.5;
    const ax = tx - ex, ay = ty - ey, az = tz - ez;
    const t = clamp(((o.x - ex) * ax + (o.y + 2 - ey) * ay + (o.z - ez) * az) / (d * d), 0, 1);
    if (Math.hypot(ex + ax * t - o.x, ey + ay * t - o.y - 2, ez + az * t - o.z) < r) return false;
  }
  return m.world.lineOfSight(ex, ey, ez, tx, ty, tz);
}

function hostile(p: SPlayer, q: SPlayer): boolean {
  if (q === p || !q.alive) return false;
  if (p.npc && q.npc) return false;
  return true;
}

/**
 * The AI shared by bots, faction guards, convoy crews and the human "autopilot" used in
 * automated play-tests. Returns one input frame per tick, exactly as a client would send.
 */
export function botThink(m: Match, p: SPlayer, dt: number): InputFrame {
  const b = p.brain!;
  const rnd = m.rng;
  b.seq++;
  let mx = 0, mz = 0, buttons = 0, slot = p.slot;
  if (!b.seq || b.seq === 1) { b.yaw = p.ms.yaw; b.pitch = 0; b.lastX = p.ms.x; b.lastZ = p.ms.z; }
  const ms = p.ms;
  const frame = (): InputFrame => ({ seq: b.seq, dt, mx, mz, yaw: b.yaw, pitch: b.pitch, buttons, slot, cx: 0, cy: 0, cz: 0 });

  // ---------------- gliding in
  if (ms.mode === 'glide') {
    if (!b.glidePicked) {
      b.glidePicked = true;
      // aim for the busiest loot area within gliding range (glide ratio ~4:1 at neutral pitch)
      const reach = Math.max(40, (ms.y - 75) * 3.6);
      // skip faction strongholds while unarmed: guards cover the ground around their posts
      const guards = m.cfg.guards ? m.world.gen.layout.guards : [];
      const guarded = (x: number, z: number) => guards.some((g) => Math.abs(g.x - x) < 70 && Math.abs(g.z - z) < 70);
      const spots = m.world.gen.layout.loot.filter((l) => Math.hypot(l.x - ms.x, l.z - ms.z) < reach && !guarded(l.x, l.z));
      if (spots.length) {
        let best = spots[0]!, bs = -1;
        for (let k = 0; k < 24; k++) {
          const c = spots[Math.floor(rnd() * spots.length)]!;
          let n = 0;
          for (const o of spots) if (Math.abs(o.x - c.x) < 30 && Math.abs(o.z - c.z) < 30) n++;
          if (n > bs) { bs = n; best = c; }
        }
        b.glideX = best.x + 0.5; b.glideZ = best.z + 0.5;
      } else {
        const a = rnd() * Math.PI * 2;
        b.glideX = ms.x * 0.75 + Math.cos(a) * 60;
        b.glideZ = ms.z * 0.75 + Math.sin(a) * 60;
      }
    }
    turnTowards(b, yawTo(b.glideX - ms.x, b.glideZ - ms.z), -0.3, 1.5, dt);
    // neutral pitch glides furthest; once overhead, dive steeply onto the spot
    const gd = Math.hypot(b.glideX - ms.x, b.glideZ - ms.z);
    mz = gd > 12 ? 0 : -1;
    if (gd < 12 && ms.y - m.world.surfaceY(ms.x, ms.z) > 6) mz = -1;
    return frame();
  }
  b.glidePicked = false;

  // ---------------- perception
  b.perceiveT -= dt;
  const fogMul = 1 - m.fog * 0.55;
  const night = m.dayTime() < 0.22 || m.dayTime() > 0.8 ? 0.65 : 1;
  const range = (p.npc ? 70 : 130) * fogMul * night;
  if (b.perceiveT <= 0) {
    b.perceiveT = 0.25 + rnd() * 0.15;
    let best: SPlayer | null = null, bd = Infinity;
    for (const q of m.players.values()) {
      if (!hostile(p, q)) continue;
      if (q.ms.mode === 'glide' && (p.npc || Math.abs(q.ms.y - ms.y) > 25)) continue;
      const d = Math.hypot(q.ms.x - ms.x, q.ms.z - ms.z);
      const lim = q.id === b.threat ? range * 1.4 : q.npc ? Math.min(range, 45) : range * (q.ms.crouch ? 0.6 : 1);
      if (d > lim || d >= bd) continue;
      if (p.npc && p.home && !q.npc && Math.hypot(q.ms.x - p.home.x, q.ms.z - p.home.z) > 60 && q.id !== b.threat) continue;
      if (!visible(m, p, q, lim)) continue;
      best = q; bd = d;
    }
    const prev = b.enemy;
    b.enemy = best ? best.id : 0;
    // faction guards start wide and need longer to settle, so a player landing at a fort has a moment to react
    if (b.enemy !== prev) { b.trackT = 0; b.aimErr = p.npc ? 8 + rnd() * 3 : 3.5 + rnd() * 2; }
  }
  const enemy = b.enemy ? m.players.get(b.enemy) : undefined;
  if (!enemy || !enemy.alive) b.enemy = 0;
  if (b.threat && !m.players.get(b.threat)?.alive) b.threat = 0;

  // ---------------- in a vehicle: gunners shoot, drivers are steered by the match (convoy)
  if (ms.mode === 'vehicle') {
    if (enemy && enemy.alive) aimAndFire(m, p, enemy, dt, (bt) => (buttons |= bt), (s) => (slot = s));
    return frame();
  }

  // ---------------- healing when safe
  if (!enemy && !p.use && p.reload <= 0) {
    if (p.health < 65 && (countItem(p.inv, 'med_kit') || countItem(p.inv, 'med_bandage'))) m.quickAction(p, 'heal');
    else if (p.health < 85 && p.boost <= 0 && countItem(p.inv, 'med_adrenaline') && !p.npc) m.quickAction(p, 'adrenaline');
  }
  if (p.use && enemy && Math.hypot(enemy.ms.x - ms.x, enemy.ms.z - ms.z) < 35) p.use = null;

  // ---------------- combat
  if (enemy && enemy.alive) {
    const dx = enemy.ms.x - ms.x, dz = enemy.ms.z - ms.z;
    const dist = Math.hypot(dx, dz);
    aimAndFire(m, p, enemy, dt, (bt) => (buttons |= bt), (s) => (slot = s));
    // grenades at medium range now and then
    b.throwT -= dt;
    const nade = p.inv.hotbar[4];
    if (nade && b.throwT <= 0 && dist > 10 && dist < 28 && rnd() < 0.3 && itemDef(nade.item).throwable?.type !== 'smoke') {
      b.throwT = 8 + rnd() * 8;
      slot = 4;
      const t = dist / 17;
      b.pitch = clamp(Math.atan2(0.5 * 9.81 * t * t + (enemy.ms.y - ms.y), dist) - 0.12, -0.4, 1.2);
      buttons |= BTN.fire;
      b.fireToggle = false;
    }
    // movement: strafe, keep a range that suits the weapon
    b.strafeT -= dt;
    if (b.strafeT <= 0) { b.strafeT = 0.7 + rnd() * 1.3; b.strafe = rnd() < 0.5 ? -1 : 1; if (rnd() < 0.15) b.strafe = 0; }
    const w = p.heldDef()?.weapon;
    const ideal = w ? { pistol: 15, smg: 16, ar: 35, shotgun: 6, dmr: 60, sniper: 90, launcher: 40, melee: 1 }[w.class] : 1;
    mx = b.strafe;
    mz = dist > ideal * 1.4 ? 1 : dist < ideal * 0.5 ? -0.7 : 0;
    if (mz > 0 && cliffAhead(m, p, b.yaw)) mz = 0;
    if (p.npc && p.home && Math.hypot(ms.x - p.home.x, ms.z - p.home.z) > 25) mz = 0.3; // guards hold their post
    b.crouchT -= dt;
    if (b.crouchT <= 0) b.crouchT = 1 + rnd() * 3;
    if (b.crouchT < 0.8 && dist > 30 && !p.npc) buttons |= BTN.crouch;
    if (ms.stamina > 40 && mz > 0 && dist > 60) buttons |= BTN.sprint;
    unstick(m, p, dt, mx !== 0 || mz !== 0, (bt) => (buttons |= bt));
    if (ms.mode === 'swim') buttons |= BTN.jump;
    return frame();
  }

  // ---------------- out of combat: weapon ready, reload
  const s = bestSlot(p, 40);
  if (s !== p.slot) slot = s;
  const held = p.held();
  if (held && itemDef(held.item).weapon && itemDef(held.item).weapon!.class !== 'melee' && (held.ammo ?? 0) < weaponMods(held).mag * 0.6 && p.reload <= 0 && b.seq % 20 === 0) buttons |= BTN.reload;

  // ---------------- NPC guards: patrol around their post
  if (p.npc) {
    const h = p.home;
    if (!h) return frame();
    b.wanderT -= dt;
    if (b.wanderT <= 0) { b.wanderT = 3 + rnd() * 5; const a = rnd() * Math.PI * 2; const r = rnd() * 8; b.wx = h.x + Math.cos(a) * r; b.wz = h.z + Math.sin(a) * r; }
    const d = Math.hypot(b.wx - ms.x, b.wz - ms.z);
    if (d > 1.5) { turnTowards(b, yawTo(b.wx - ms.x, b.wz - ms.z), 0, 3, dt); mz = 0.5; }
    unstick(m, p, dt, mz !== 0, (bt) => (buttons |= bt));
    return frame();
  }

  // ---------------- storm: move inside the next safe zone
  const st = m.storm;
  const dCur = Math.hypot(ms.x - st.x, ms.z - st.z);
  const dNext = Math.hypot(ms.x - st.tx, ms.z - st.tz);
  // time-based: how long a walk into the next circle takes vs how long until the wall gets here
  const need = Math.max(0, dNext - st.tr * 0.75) / 4.2;
  const stage = STORM_STAGES[Math.min(st.stage, STORM_STAGES.length - 1)]!;
  const avail = st.shrinking ? st.timer : st.timer + stage.shrink * m.cfg.stormScale * 0.6;
  const urgent = dCur > st.r - 8 || (dNext > st.tr * 0.8 && need > avail - 20);
  let goalX = NaN, goalZ = NaN, goalY = NaN;
  if (urgent) {
    goalX = st.tx; goalZ = st.tz;
    b.loot = 0;
  } else {
    // ---------------- looting
    b.lootT -= dt;
    let target = b.loot ? m.objects.get(b.loot) : undefined;
    if (!target || b.lootT < 0) { if (target) b.ignore.add(target.id); b.loot = 0; target = undefined; }
    // rescan now and then while walking to something far away: grab what's closer on the way
    const curD = target ? Math.hypot(target.x - ms.x, target.z - ms.z) : 0;
    if (!target ? b.seq % 6 === 0 : curD > 12 && b.seq % 45 === 0) {
      const armed = p.inv.hotbar.some((h, i) => i < 3 && h);
      let bd = target ? curD * 0.6 : armed ? 85 : 130;
      const prevTarget = target;
      for (const o of m.objects.values()) {
        if (b.ignore.has(o.id) || Math.abs(o.y - ms.y) > 22) continue;
        const hd = Math.hypot(o.x - ms.x, o.z - ms.z);
        if (hd > 130) continue;
        // a different floor right above or below us: no direct way there
        if (hd < 3 && Math.abs(o.y - (ms.y + 0.3)) > 2.2) continue;
        let d = hd + Math.max(0, Math.abs(o.y - ms.y) - 3) * 4;
        if (!armed && o.kind === OBJ.loot && o.stacks[0] && itemDef(o.stacks[0].item).weapon) d *= 0.5;
        if (d >= bd) continue;
        if (o.kind === OBJ.loot) { const st0 = o.stacks[0]; if (!st0 || !wantsItem(p, st0)) continue; }
        else if (o.kind === OBJ.deathcrate || (o.kind === OBJ.airdrop && o.landed)) { if (!o.stacks.some((x) => wantsItem(p, x))) continue; }
        else continue;
        if (o.y < WATER_LEVEL && m.world.getBlock(o.x, o.y + 0.5, o.z) !== 0) { /* underwater loot is fine but slow */ }
        bd = d; target = o;
      }
      if (target && target !== prevTarget) { b.loot = target.id; b.lootT = 8 + bd / 2.5; }
    }
    if (target) {
      const d3 = Math.hypot(target.x - ms.x, target.y - (ms.y + 0.9), target.z - ms.z);
      if (d3 < 2.6) {
        if (target.kind === OBJ.loot) {
          if (target.stacks[0] && wantsItem(p, target.stacks[0])) m.interact(p, 'loot', target.id);
          if (m.objects.has(target.id)) b.ignore.add(target.id);
        } else {
          const idx = target.stacks.findIndex((x) => wantsItem(p, x));
          if (idx >= 0 && b.seq % 3 === 0) m.takeFromContainer(p, target.id, idx);
          if (idx < 0) b.ignore.add(target.id);
        }
        b.loot = 0;
      } else {
        goalX = target.x; goalZ = target.z; goalY = target.y;
        // right above or below it but can't reach (different floor, underground): give up soon
        if (Math.hypot(target.x - ms.x, target.z - ms.z) < 1.2 && Math.abs(target.y - ms.y) > 2.2 && !b.path) { b.ignore.add(target.id); b.loot = 0; }
      }
    }
  }
  b.detourT -= dt;
  if (b.detourT > 0) { goalX = b.wx; goalZ = b.wz; goalY = NaN; }
  if (isNaN(goalX)) {
    b.wanderT -= dt;
    if (b.wanderT <= 0 || Math.hypot(b.wx - ms.x, b.wz - ms.z) < 4) {
      b.wanderT = 8 + rnd() * 10;
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * st.tr * 0.8;
      b.wx = st.tx + Math.cos(a) * r; b.wz = st.tz + Math.sin(a) * r;
      // prefer heading for buildings (loot spots) inside the next safe zone
      const L = m.world.gen.layout.loot;
      for (let k = 0; k < 30; k++) {
        const l = L[Math.floor(rnd() * L.length)]!;
        if (Math.hypot(l.x - st.tx, l.z - st.tz) < st.tr * 0.85 && Math.hypot(l.x - ms.x, l.z - ms.z) < 320) { b.wx = l.x; b.wz = l.z; break; }
      }
    }
    goalX = b.wx; goalZ = b.wz;
  }
  const gd = Math.hypot(goalX - ms.x, goalZ - ms.z);
  if (gd > 0.8 && (ms.mode === 'walk' || ms.mode === 'swim')) {
    // progress watchdog: circling in a hollow or against a wall without getting closer
    const key = Math.round(goalX) * 4096 + Math.round(goalZ);
    if (key !== b.goalKey) { b.goalKey = key; b.progD = gd; b.progT = 0; }
    else if ((b.progT += dt) > 8) {
      // net progress over the window, not the best moment: wandering in a hollow doesn't count
      if (gd > 6 && b.progD - gd < 6) { giveUpGoal(m, p); b.path = null; }
      b.progD = gd; b.progT = 0;
    }
    // ---- plan with A* (stairs, doors, ramps); fall back to local steering when there's no path
    b.pathT -= dt;
    const wp0 = b.path?.[b.pathI];
    const offPath = wp0 && Math.hypot(wp0.x - ms.x, wp0.z - ms.z) > 5;
    const finished = b.path && b.pathI >= b.path.length;
    if ((b.pathKey !== b.goalKey || b.pathT <= 0 || offPath || (finished && b.pathT < 2)) && navBudget(m)) {
      const gy = !isNaN(goalY) ? goalY : m.world.surfaceY(goalX, goalZ) + 1;
      b.path = findPath(m.world, ms.x, ms.y, ms.z, goalX, gy, goalZ, { maxNodes: gd > 40 ? 3500 : 2500 });
      b.pathI = 0; b.pathKey = b.goalKey; b.pathT = 3 + rnd() * 2;
      const end = b.path?.[b.path.length - 1];
      const reaches = !!end && Math.hypot(end.x - goalX, end.z - goalZ) < 2 && Math.abs(end.y - gy) < 2;
      // nothing better than where we stand: the goal is walled off from here
      if (!reaches && (!b.path || b.path.length < 3) && gd < 40) { giveUpGoal(m, p); b.path = null; }
    }
    let tx = goalX, tz = goalZ, following = false;
    if (b.path && b.pathI < b.path.length) {
      let wp = b.path[b.pathI]!;
      while (Math.hypot(wp.x - ms.x, wp.z - ms.z) < 0.6 && Math.abs(wp.y - ms.y) < 1.3 && b.pathI < b.path.length - 1) wp = b.path[++b.pathI]!;
      if (Math.hypot(wp.x - ms.x, wp.z - ms.z) < 0.6 && Math.abs(wp.y - ms.y) < 1.3) b.pathI++;
      tx = wp.x; tz = wp.z; following = true;
    }
    const want = yawTo(tx - ms.x, tz - ms.z);
    const dropOk = b.ledgeT > 1.5 && p.health > 45 ? 8.5 : 3;
    if (following) b.steerOff = 0;
    else {
      b.steerT -= dt;
      if (b.steerT <= 0 && ms.mode === 'walk') {
        b.steerT = 0.3;
        b.steerHold -= 0.3;
        const prev = b.steerOff;
        b.steerOff = gd < 3 ? 0 : pickHeading(m, p, want, b.steerOff, b.steerHold > 0, dropOk);
        if (Math.abs(b.steerOff) > Math.abs(prev) + 0.1) b.steerHold = 2.5;
        // never walk off a ledge to reach something right next to us
        if (gd < 3 && ms.onGround && !walkable(m, p, want)) giveUpGoal(m, p);
      }
      if (ms.mode !== 'walk') b.steerOff = 0;
    }
    turnTowards(b, want + b.steerOff, 0, following ? 6 : 4, dt);
    const facing = Math.abs(wrapAngle(want + b.steerOff - b.yaw));
    mz = facing < 0.9 ? 1 : facing < 1.6 ? 0.25 : 0;
    // sprint on long straight stretches only, so corners near ledges are taken at walking pace
    const leg = following ? Math.hypot(tx - ms.x, tz - ms.z) : gd;
    if (gd > 15 && leg > 4 && facing < 0.3 && ms.stamina > (urgent ? 5 : 45)) buttons |= BTN.sprint;
    // ledge guard for free steering (a planned path already avoids drops)
    if (!following && ms.mode === 'walk' && ms.onGround && !walkable(m, p, b.yaw, dropOk)) {
      mz = 0; buttons &= ~BTN.sprint; b.steerT = 0;
      const was = b.ledgeT;
      b.ledgeT += dt;
      if (gd < 3 || (was < 1.2 && b.ledgeT >= 1.2)) giveUpGoal(m, p);
    } else if (ms.onGround && mz > 0) b.ledgeT = Math.max(0, b.ledgeT - dt * 0.25);
    // a one-block step on the path: hop if the auto step-up didn't take it
    if (following && ms.onGround && b.path![b.pathI] && b.path![b.pathI]!.y > Math.floor(ms.y + 0.01) && Math.hypot(tx - ms.x, tz - ms.z) < 1.4) buttons |= BTN.jump;
  }
  if (ms.mode === 'swim') buttons |= BTN.jump;
  unstick(m, p, dt, mz !== 0, (bt) => (buttons |= bt));
  return frame();
}

function aimAndFire(_m: Match, p: SPlayer, e: SPlayer, dt: number, press: (b: number) => void, setSlot: (s: number) => void): void {
  const b = p.brain!;
  const [ex, ey, ez] = p.eye();
  const dist = Math.hypot(e.ms.x - ex, e.ms.z - ez);
  const want = bestSlot(p, dist);
  if (want !== p.slot && p.reload <= 0) { setSlot(want); return; }
  const held = p.held();
  const def = held ? itemDef(held.item) : null;
  const w = def?.weapon;
  if (!held || !w) return;
  const mv = w.muzzleVelocity || 400;
  const t = dist / mv;
  const aimHead = p.npc ? false : (b.rng = (b.rng * 16807) % 2147483647) % 4 === 0;
  const tx = e.ms.x + e.ms.vx * t, tz = e.ms.z + e.ms.vz * t;
  const ty = e.ms.y + (aimHead ? 1.6 : 1.15) + e.ms.vy * t * 0.5;
  const g = w.caliber ? CALIBERS[w.caliber].gravityScale * 9.81 : 9.81;
  const drop = 0.5 * g * t * t;
  const yaw = yawTo(tx - ex, tz - ez);
  const pitch = Math.atan2(ty - ey + drop * 0.6, Math.hypot(tx - ex, tz - ez));
  b.trackT += dt;
  const skill = p.npc ? 1.3 : p.bot ? 1 : 0.8;
  b.aimErr = Math.max(0.5 * skill, b.aimErr - dt * 2.2);
  const err = (b.aimErr * Math.PI) / 180;
  const jitter = (Math.sin(b.seq * 0.37 + p.id) + Math.sin(b.seq * 0.11)) * 0.5;
  turnTowards(b, yaw + err * jitter, pitch + err * 0.5 * Math.cos(b.seq * 0.23 + p.id), 5.5, dt);
  if (w.class === 'melee') { if (dist < 2.4) press(BTN.fire); return; }
  if ((held.ammo ?? 0) <= 0) { press(BTN.reload); return; }
  const onTarget = Math.abs(wrapAngle(yaw - b.yaw)) < 0.12 + 1.2 / Math.max(4, dist) && b.trackT > (p.npc ? 1.3 : 0.35);
  const inRange = dist < ({ pistol: 60, smg: 70, ar: 180, shotgun: 25, dmr: 250, sniper: 350, launcher: 150, melee: 2 }[w.class]);
  if (dist > 25 && (w.class === 'ar' || w.class === 'dmr' || w.class === 'sniper')) press(BTN.aim);
  if (onTarget && inRange) {
    if (w.auto) {
      // burst fire
      if ((b.seq % 14) < 9) press(BTN.fire);
    } else {
      b.fireToggle = !b.fireToggle;
      if (b.fireToggle) press(BTN.fire);
    }
  }
}

function unstick(m: Match, p: SPlayer, dt: number, moving: boolean, press: (b: number) => void): void {
  const b = p.brain!;
  b.checkT += dt;
  if (b.checkT < 0.8) { if (b.stuckT > 0.8) press(BTN.jump); return; }
  const moved = Math.hypot(p.ms.x - b.lastX, p.ms.z - b.lastZ);
  b.lastX = p.ms.x; b.lastZ = p.ms.z; b.checkT = 0;
  if (moving && moved < 0.6) b.stuckT += 0.8; else b.stuckT = 0;
  if (b.stuckT > 0.8) press(BTN.jump);
  if (b.stuckT > 2.4) {
    // give up on whatever we were walking to and detour sideways
    if (b.loot && b.stuckT > 4) { b.ignore.add(b.loot); b.loot = 0; }
    const side = m.rng() < 0.5 ? -1 : 1;
    const a = b.yaw + side * (1.2 + m.rng() * 0.8);
    b.yaw = a;
    b.wx = p.ms.x - Math.sin(a) * 14; b.wz = p.ms.z - Math.cos(a) * 14; b.wanderT = 3.5;
    b.detourT = 2.2;
    b.stuckT = 0;
  }
}

/** At most a few A* searches per server tick across all bots. */
let navTick = -1, navLeft = 0;
function navBudget(m: Match): boolean {
  if (navTick !== m.tick) { navTick = m.tick; navLeft = 3; }
  return navLeft-- > 0;
}

/** Drop the current loot target or wander point and take a sideways detour. */
function giveUpGoal(m: Match, p: SPlayer): void {
  const b = p.brain!;
  if (b.loot) { b.ignore.add(b.loot); b.loot = 0; }
  const a = b.yaw + (m.rng() < 0.5 ? -1 : 1) * (1.4 + m.rng() * 1.2);
  b.wx = p.ms.x - Math.sin(a) * 18; b.wz = p.ms.z - Math.cos(a) * 18; b.wanderT = 4;
  b.detourT = 3;
}

/** True when walking on would drop the bot more than ~4 m (not into water). */
function cliffAhead(m: Match, p: SPlayer, yaw: number): boolean {
  if (p.ms.mode !== 'walk' || !p.ms.onGround) return false;
  const x = p.ms.x - Math.sin(yaw) * 1.3, z = p.ms.z - Math.cos(yaw) * 1.3;
  const y0 = Math.floor(p.ms.y);
  for (let dy = 1; dy <= 2; dy++) if (IS_SOLID[m.world.getBlock(x, y0 - dy + 1, z)] || IS_SOLID[m.world.getBlock(x, y0 - dy, z)]) return false;
  for (let dy = 3; dy <= 5; dy++) {
    const b = m.world.getBlock(x, y0 - dy, z);
    if (IS_SOLID[b] || IS_LIQUID[b]) return false;
  }
  return true;
}

/** Can the bot walk ~2.5 m in this direction? (steps of at most one block up, three down, head room) */
function walkable(m: Match, p: SPlayer, yaw: number, maxDrop = 3): boolean {
  let fy = Math.floor(p.ms.y + 0.01);
  const y0 = fy;
  const sx = -Math.sin(yaw), sz = -Math.cos(yaw);
  const reach = Math.hypot(p.ms.vx, p.ms.vz) > 5 ? 3.6 : 2.7;
  for (let d = 0.9; d <= reach; d += 0.9) {
    const x = p.ms.x + sx * d, z = p.ms.z + sz * d;
    let ok = false;
    for (let dy = 1; dy >= -maxDrop; dy--) {
      const y = fy + dy;
      const below = m.world.getBlock(x, y - 1, z);
      if ((IS_SOLID[below] || IS_LIQUID[below]) && !IS_SOLID[m.world.getBlock(x, y, z)] && !IS_SOLID[m.world.getBlock(x, y + 1, z)]) {
        if (dy === 1 && IS_SOLID[m.world.getBlock(p.ms.x, fy + 2, p.ms.z)]) break; // no head room to step up
        fy = y; ok = true; break;
      }
      if (IS_SOLID[m.world.getBlock(x, y, z)] && dy < 1) break;
    }
    if (!ok || y0 - fy > maxDrop) return false;
  }
  return true;
}

/** Steer around trees, walls and cliffs: the walkable heading offset closest to the goal direction. */
function pickHeading(m: Match, p: SPlayer, want: number, prev: number, hold: boolean, maxDrop = 3): number {
  // follow a wall for a while once we had to turn away, so we don't bounce back into the same dead end
  if (hold && walkable(m, p, want + prev, maxDrop)) return prev;
  if (walkable(m, p, want + prev, maxDrop) && Math.abs(prev) < 0.5) return prev;
  const offs = [0, 0.45, -0.45, 0.9, -0.9, 1.35, -1.35, 1.8, -1.8, 2.4, -2.4, Math.PI];
  // keep turning the same way as before to avoid dithering
  if (prev < 0) for (let i = 1; i < offs.length - 1; i += 2) { const t = offs[i]!; offs[i] = offs[i + 1]!; offs[i + 1] = t; }
  for (const o of offs) if (walkable(m, p, want + o, maxDrop)) return o;
  return prev;
}
