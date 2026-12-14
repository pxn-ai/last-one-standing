import { DAY_LENGTH_SECONDS, MAP_HALF, PLAYER, WATER_LEVEL } from '../constants';
import { B, BLOCKS, IS_SOLID } from '../data/blocks';
import { CALIBERS, HOTBAR, ITEMS, ITEM_INDEX, itemDef, type ItemDef } from '../data/items';
import { VEHICLE_INDEX, VEHICLES } from '../data/vehicles';
import { clamp } from '../math';
import { mulberry32 } from '../noise';
import {
  BTN, encodeSnapshot, OBJ, PF, PHASES, TRAITS, TRAIT_THRESHOLDS, traitLevel, VF, WEATHERS,
  type ClientMessage, type GameEvent, type InputFrame, type InvAction, type NetObject, type NetPlayer, type NetVehicle, type Phase,
  type PlayerStats, type QuickAction, type ServerMessage, type Weather,
} from '../net/protocol';
import { VoxelWorld } from '../world/VoxelWorld';
import { segmentAabb, stepProjectile, type BallisticHooks, type Projectile, type SegmentHit } from './ballistics';
import {
  ammoItemFor, autoPlace, carryLimit, carryWeight, countItem, hardCap, newInventory, newStack, stackWeight, takeItem, weaponMods,
  addToBag, type Inventory, type InvLoc, type ItemStack,
} from './inventory';
import { guardLoadout, rollCache, rollLoot } from './loot';
import { eyeHeight, MOVE_MODES, newMoveState, playerHeight, simulateMove, type MoveInput, type MoveState } from './player';
import { Storm } from './storm';
import { Vehicle, VehicleSystem } from './vehicles';
import { botThink, newBrain, type Brain } from './bots';

export interface ClientConn {
  sendJson(m: ServerMessage): void;
  sendBin(b: ArrayBuffer): void;
}

export interface MatchConfig {
  seed: number;
  /** multiplies every storm timer (0.1 = ten times faster matches, used by tests) */
  stormScale: number;
  maxPlayers: number;
  /** bots are added until this many contestants are in the match */
  fillBots: number;
  dayLength: number;
  countdown: number;
  airdropInterval: number;
  weatherInterval: number;
  guards: boolean;
  convoy: boolean;
  lootDensity: number;
  /** seconds a finished match waits before returning to the lobby automatically (0 = never) */
  autoRematch: number;
  /** radius (m) of the ring the drop-in spreads players over */
  dropRadius: number;
}

export const DEFAULT_CONFIG: MatchConfig = {
  seed: 1337, stormScale: 1, maxPlayers: 24, fillBots: 8, dayLength: DAY_LENGTH_SECONDS, countdown: 5,
  airdropInterval: 150, weatherInterval: 170, guards: true, convoy: true, lootDensity: 1, autoRematch: 0, dropRadius: 740,
};

export type UseKind = 'med' | 'wrench' | 'fuel';
export interface UseAction { kind: UseKind; item: string; t: number; total: number; vehicle?: number }

export class SPlayer {
  ms: MoveState;
  inv: Inventory = newInventory();
  invDirty = true;
  invVersion = 0;
  health: number = PLAYER.maxHealth;
  alive = true;
  slot = 0;
  inputs: InputFrame[] = [];
  last: InputFrame;
  lastSeq = 0;
  prevButtons = 0;
  fireCd = 0;
  reload = 0;
  reloadTotal = 0;
  use: UseAction | null = null;
  boost = 0;
  flash = 0;
  xp = [0, 0, 0, 0, 0];
  kills = 0;
  damage = 0;
  headshots = 0;
  spawnTime = 0;
  deathTime = 0;
  place = 0;
  vehicle = 0;
  seat = 0;
  spectate = 0;
  deadTimer = 0;
  lastHitBy = 0;
  brain: Brain | null = null;
  autopilot = false;
  home: { x: number; y: number; z: number } | null = null;
  openContainer = 0;
  personal: GameEvent[] = [];
  firing = false;
  stormTick = 0;
  /** seconds of fall-damage immunity after the glider lands (tree canopies) */
  glideGrace = 0;
  constructor(readonly id: number, public name: string, readonly bot: boolean, readonly npc: boolean, public conn: ClientConn | null) {
    this.ms = newMoveState(0, 100, 0);
    this.last = { seq: 0, dt: 1 / 30, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, slot: 0, cx: 0, cy: 0, cz: 0 };
    if (bot || npc) this.brain = newBrain();
  }
  get contestant(): boolean { return !this.npc; }
  level(i: number): number { return traitLevel(this.xp[i] ?? 0); }
  held(): ItemStack | null { return this.inv.hotbar[this.slot] ?? null; }
  heldDef(): ItemDef | null { const h = this.held(); return h ? itemDef(h.item) : null; }
  eye(): [number, number, number] { return [this.ms.x, this.ms.y + eyeHeight(this.ms), this.ms.z]; }
  addXp(trait: number, n: number): void {
    const before = this.level(trait);
    this.xp[trait] = (this.xp[trait] ?? 0) + n;
    const after = this.level(trait);
    if (after > before) this.personal.push({ t: 'levelup', trait: TRAITS[trait], level: after });
  }
}

export interface WObject {
  id: number;
  kind: number;
  stacks: ItemStack[];
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  timer: number;
  owner: number;
  item: string;
  extra: number;
  title?: string;
  landed?: boolean;
}

interface FireCell { x: number; y: number; z: number; t: number; consume: boolean; owner: number }

const T_STAMINA = 0, T_HANDLING = 1, T_ENGINEERING = 2, T_MEDICINE = 3, T_STEALTH = 4;
const BOT_NAMES = ['Ash', 'Blaze', 'Cobalt', 'Dune', 'Echo', 'Flint', 'Gale', 'Hex', 'Ion', 'Jinx', 'Kestrel', 'Lynx', 'Moss', 'Nova', 'Onyx', 'Pike', 'Quill', 'Rook', 'Sable', 'Talon', 'Umber', 'Vex', 'Wren', 'Yarrow', 'Zephyr'];

export const forward = (yaw: number, pitch: number): [number, number, number] => [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];

/**
 * The authoritative match simulation. It runs unchanged inside the Node server and inside the
 * browser for solo play, and headless in tests. Fixed tick (30 Hz), deterministic player
 * movement shared with the client for prediction, Rapier for vehicles.
 */
export class Match {
  cfg: MatchConfig;
  phase: Phase = 'lobby';
  world!: VoxelWorld;
  vs!: VehicleSystem;
  storm!: Storm;
  players = new Map<number, SPlayer>();
  objects = new Map<number, WObject>();
  projectiles: Projectile[] = [];
  fires = new Map<string, FireCell>();
  blockDamage = new Map<string, number>();
  events: GameEvent[] = [];
  pendingEdits: number[] = [];
  tick = 0;
  time = 0;
  countdown = 0;
  endTimer = 0;
  hostId = 0;
  rng: () => number;
  nextId = 1;
  nextObj = 1;
  nextProj = 1;
  weather: Weather = 'clear';
  weatherIntensity = 0;
  wind = { x: 1, z: 0.5 };
  fog = 0;
  weatherTimer = 0;
  airdropTimer = 0;
  dayStart = 0.3;
  contestantsAtStart = 0;
  winner = 0;
  results: PlayerStats[] = [];
  convoyIds: number[] = [];
  dt = 1 / 30;
  /** observer hook (tests, server logs): every global event of a tick */
  onEvents?: (evs: GameEvent[]) => void;

  constructor(cfg: Partial<MatchConfig> = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...cfg };
    this.rng = mulberry32(this.cfg.seed ^ 0x5bd1e995);
    this.resetWorld(this.cfg.seed);
  }

  private resetWorld(seed: number): void {
    if (this.vs) this.vs.rw.free();
    this.cfg.seed = seed;
    this.world = new VoxelWorld(seed, true);
    this.world.onChange = (x, y, z, id) => {
      this.pendingEdits.push(x, y, z, id);
      this.vs?.blockChanged(x, z);
    };
    this.vs = new VehicleSystem(this.world);
    this.vs.onImpact = (v, dv) => this.vehicleImpact(v, dv);
    this.objects.clear();
    this.projectiles = [];
    this.fires.clear();
    this.blockDamage.clear();
    this.pendingEdits = [];
  }

  // ---------------------------------------------------------------- lobby & connections
  addPlayer(name: string, conn: ClientConn | null, bot = false, npc = false): SPlayer {
    const p = new SPlayer(this.nextId++, name.slice(0, 18) || 'Survivor', bot, npc, conn);
    this.players.set(p.id, p);
    if (!bot && !npc && !this.hostId) this.hostId = p.id;
    if (conn) {
      conn.sendJson({ t: 'welcome', id: p.id, seed: this.cfg.seed, phase: this.phase, config: { dayLength: this.cfg.dayLength, stormScale: this.cfg.stormScale, maxPlayers: this.cfg.maxPlayers, minPlayers: 2 } });
      if (this.phase === 'playing' || this.phase === 'ended') {
        // late joiners spectate the running match
        p.alive = false;
        p.ms.mode = 'spectate';
        p.ms.x = this.storm.x; p.ms.y = 110; p.ms.z = this.storm.z;
        conn.sendJson({ t: 'start', seed: this.cfg.seed, edits: this.world.editLog.slice() });
        this.sendRoster();
      }
    }
    this.broadcastLobby();
    return p;
  }

  removePlayer(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    if (this.phase === 'playing' && p.alive) this.kill(p, 0, 'disconnect', false);
    this.leaveVehicle(p);
    this.players.delete(id);
    if (this.hostId === id) this.hostId = [...this.players.values()].find((q) => !q.bot && !q.npc)?.id ?? 0;
    this.broadcastLobby();
  }

  humans(): SPlayer[] { return [...this.players.values()].filter((p) => !p.bot && !p.npc); }

  broadcastLobby(): void {
    const players = [...this.players.values()].filter((p) => !p.npc).map((p) => ({ id: p.id, name: p.name, bot: p.bot, ready: true }));
    const msg: ServerMessage = { t: 'lobby', players, host: this.hostId, countdown: this.countdown, phase: this.phase, seed: this.cfg.seed };
    for (const p of this.players.values()) p.conn?.sendJson(msg);
  }

  sendRoster(): void {
    const msg: ServerMessage = { t: 'roster', players: [...this.players.values()].map((p) => ({ id: p.id, name: p.name, bot: p.bot, npc: p.npc })) };
    for (const p of this.players.values()) p.conn?.sendJson(msg);
  }

  handleMessage(p: SPlayer, m: ClientMessage): void {
    switch (m.t) {
      case 'cmd':
        if (m.c === 'start' && this.phase === 'lobby' && p.id === this.hostId) this.beginCountdown();
        else if (m.c === 'addBot' && this.phase === 'lobby' && p.id === this.hostId) this.addBot();
        else if (m.c === 'removeBot' && this.phase === 'lobby' && p.id === this.hostId) {
          const b = [...this.players.values()].reverse().find((q) => q.bot);
          if (b) this.removePlayer(b.id);
        } else if (m.c === 'rematch' && this.phase === 'ended') this.rematch();
        else if (m.c === 'autopilot') {
          p.autopilot = !p.autopilot; p.brain = p.autopilot ? newBrain() : null;
          // bot frames advance lastSeq on their own counter; reset it so the player's own inputs are accepted again
          if (!p.autopilot) { p.lastSeq = 0; p.inputs = []; }
        }
        else if (m.c === 'specNext' || m.c === 'specPrev') this.cycleSpectate(p, m.c === 'specNext' ? 1 : -1);
        else if (m.c === 'specFree') p.spectate = 0;
        else if (m.c === 'leaveVehicle') this.leaveVehicle(p);
        else if (m.c === 'seat') this.switchSeat(p);
        break;
      case 'inv': if (this.phase === 'playing' && p.alive) this.invAction(p, m.act); break;
      case 'quick': if (this.phase === 'playing' && p.alive) this.quickAction(p, m.a); break;
      case 'interact': if (this.phase === 'playing' && p.alive) this.interact(p, m.kind, m.id); break;
      case 'closeContainer': p.openContainer = 0; break;
      default: break;
    }
  }

  pushInput(p: SPlayer, f: InputFrame): void {
    if (f.seq <= p.lastSeq) return;
    // dead/spectating players only steer the free camera (used for interest management)
    if (!p.alive) { p.last = f; p.lastSeq = f.seq; return; }
    p.inputs.push(f);
    if (p.inputs.length > 12) p.inputs.splice(0, p.inputs.length - 12);
  }

  addBot(): SPlayer | null {
    if (this.players.size >= this.cfg.maxPlayers) return null;
    const used = new Set([...this.players.values()].map((p) => p.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) ?? `Bot${this.nextId}`;
    return this.addPlayer(name, null, true);
  }

  beginCountdown(): void {
    if (this.phase !== 'lobby') return;
    this.phase = 'countdown';
    this.countdown = this.cfg.countdown;
    this.broadcastLobby();
  }

  rematch(): void {
    for (const p of [...this.players.values()]) if (p.npc) this.players.delete(p.id);
    this.resetWorld((this.cfg.seed * 1103515245 + 12345) >>> 8 & 0xffffff);
    this.phase = 'lobby';
    this.beginCountdown();
    this.countdown = Math.min(3, this.cfg.countdown);
  }

  // ---------------------------------------------------------------- match start
  startMatch(): void {
    this.phase = 'playing';
    this.time = 0;
    this.winner = 0;
    this.results = [];
    this.rng = mulberry32(this.cfg.seed ^ 0x9e3779b9);
    const layout = this.world.gen.layout;
    const contestants = () => [...this.players.values()].filter((p) => p.contestant);
    while (contestants().length < Math.max(2, this.cfg.fillBots) && this.players.size < this.cfg.maxPlayers) this.addBot();

    // loot
    for (const s of layout.loot) {
      if (this.rng() > 0.85 * this.cfg.lootDensity) continue;
      const stacks = rollLoot(this.rng, s.tier);
      stacks.forEach((st, i) => this.spawnLoot(st, s.x + 0.5 + (i % 2) * 0.5 - 0.25, s.y + 0.3, s.z + 0.5 + Math.floor(i / 2) * 0.5 - 0.25));
    }
    // vehicles
    let vid = 1;
    for (const s of layout.vehicles) this.vs.add(new Vehicle(vid++, s.type, s.x, s.y + VEHICLES[s.type].half[1] + 0.6, s.z, s.yaw));
    // AI faction strongholds
    if (this.cfg.guards) {
      for (const g of layout.guards) {
        const n = this.addPlayer('Faction Guard', null, false, true);
        this.equip(n, guardLoadout(this.rng));
        n.ms = newMoveState(g.x + 0.5, g.y + 0.1, g.z + 0.5);
        n.home = { x: g.x + 0.5, y: g.y, z: g.z + 0.5 };
        n.ms.yaw = this.rng() * Math.PI * 2;
      }
    }
    if (this.cfg.convoy) this.spawnConvoy(vid++);

    this.storm = new Storm(this.rng, this.cfg.stormScale, (x, z) => this.world.gen.base.natural(x, z).h > WATER_LEVEL + 1);
    this.airdropTimer = this.cfg.airdropInterval * Math.max(0.15, this.cfg.stormScale) * 0.6;
    this.weatherTimer = this.cfg.weatherInterval * Math.max(0.2, this.cfg.stormScale);
    this.dayStart = 0.26 + this.rng() * 0.2;
    this.setWeather('clear');

    // aerial drop-in: contestants start gliding, spread over land
    const cs = contestants();
    const spots = this.dropSpots(cs.length);
    cs.forEach((p, i) => {
      const [x, z] = spots[i]!;
      p.ms = newMoveState(x, 122, z);
      p.ms.mode = 'glide';
      p.ms.yaw = Math.atan2(x, z); // face the centre
      p.inv = newInventory();
      p.invDirty = true;
      p.health = PLAYER.maxHealth;
      p.alive = true;
      p.slot = 0;
      p.kills = 0; p.damage = 0; p.headshots = 0; p.place = 0; p.deathTime = 0;
      p.xp = [0, 0, 0, 0, 0];
      p.vehicle = 0; p.spectate = 0; p.use = null; p.reload = 0; p.boost = 0; p.flash = 0;
      p.spawnTime = 0; p.inputs = [];
      if (p.bot || p.autopilot) p.brain = newBrain();
      // everyone starts with a machete
      p.inv.hotbar[3] = newStack('melee_machete');
    });
    this.contestantsAtStart = cs.length;
    const start: ServerMessage = { t: 'start', seed: this.cfg.seed, edits: [] };
    for (const p of this.players.values()) p.conn?.sendJson(start);
    this.sendRoster();
    this.events.push({ t: 'notice', msg: 'Drop in! Steer your glider with W A S D.' });
  }

  private dropSpots(n: number): [number, number][] {
    const out: [number, number][] = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    const rot = this.rng() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      let best: [number, number] = [0, 0];
      for (let k = 0; k < 20; k++) {
        const R = this.cfg.dropRadius;
        const r = R * 0.24 + Math.sqrt((i + 0.5 + k * 0.37) / Math.max(1, n)) * R * 0.76;
        const a = rot + i * golden + k * 0.7;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        best = [x, z];
        if (this.world.gen.base.natural(x, z).h > WATER_LEVEL + 2) break;
      }
      out.push(best);
    }
    return out;
  }

  private spawnConvoy(id: number): void {
    const roads = this.world.gen.layout.roads.filter((r) => Math.hypot(r.bx - r.ax, r.bz - r.az) > 20);
    if (!roads.length) return;
    // walk the road graph from a random segment to build a patrol route
    const route: number[] = [];
    let cur = roads[Math.floor(this.rng() * roads.length)]!;
    route.push(cur.ax, cur.az, cur.bx, cur.bz);
    for (let i = 0; i < 14; i++) {
      const ex = route[route.length - 2]!, ez = route[route.length - 1]!;
      const next = roads.filter((r) => r !== cur && (Math.hypot(r.ax - ex, r.az - ez) < 4 || Math.hypot(r.bx - ex, r.bz - ez) < 4));
      if (!next.length) break;
      cur = next[Math.floor(this.rng() * next.length)]!;
      if (Math.hypot(cur.ax - ex, cur.az - ez) < 4) route.push(cur.bx, cur.bz); else route.push(cur.ax, cur.az);
    }
    if (route.length < 6) return;
    const x = route[0]!, z = route[1]!;
    const y = this.world.surfaceY(x, z) + 2;
    const v = this.vs.add(new Vehicle(id, 'armored', x, y, z, Math.atan2(route[2]! - x, route[3]! - z)));
    v.route = route;
    v.fuel = v.def.fuelCapacity;
    v.cargo = rollCache(this.rng);
    for (let s = 0; s < 3; s++) {
      const n = this.addPlayer('Convoy Guard', null, false, true);
      this.equip(n, guardLoadout(this.rng));
      n.ms = newMoveState(x, y, z);
      this.enterVehicle(n, v, s === 1 ? 2 : s);
      this.convoyIds.push(n.id);
    }
  }

  private equip(p: SPlayer, stacks: ItemStack[]): void {
    for (const s of stacks) for (const d of autoPlace(p.inv, s, p.slot)) addToBag(p.inv, d);
    p.slot = p.inv.hotbar.findIndex((s) => s && itemDef(s.item).weapon && itemDef(s.item).weapon!.class !== 'melee');
    if (p.slot < 0) p.slot = 3;
    p.invDirty = true;
  }

  // ---------------------------------------------------------------- main loop
  step(): void {
    const dt = this.dt;
    this.tick++;
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      if (Math.floor(this.countdown + dt) !== Math.floor(this.countdown)) this.broadcastLobby();
      if (this.countdown <= 0) this.startMatch();
    } else if (this.phase === 'playing') {
      this.time += dt;
      this.simulate(dt);
    } else if (this.phase === 'ended') {
      this.time += dt;
      this.endTimer += dt;
      // keep the world alive behind the post-match screen
      for (const p of this.players.values()) p.inputs = [];
      if (this.cfg.autoRematch > 0 && this.endTimer > this.cfg.autoRematch) this.rematch();
    }
    if (this.phase === 'playing' || this.phase === 'ended') this.sendSnapshots();
  }

  private simulate(dt: number): void {
    const traction = this.weather === 'rain' ? 0.82 : this.weather === 'storm' ? 0.7 : 1;
    this.vs.traction = traction;
    this.vs.wind = this.wind;
    for (const p of this.players.values()) this.updatePlayer(p, dt, traction);
    this.updateVehicles(dt);
    this.updateProjectiles(dt);
    this.updateObjects(dt);
    this.updateFires(dt);
    this.updateStorm(dt);
    this.updateWorldEvents(dt);
    this.checkVictory();
  }

  // ---------------------------------------------------------------- players
  private updatePlayer(p: SPlayer, dt: number, traction: number): void {
    if (!p.alive) {
      p.inputs.length = 0;
      if (p.ms.mode === 'dead') {
        p.deadTimer += dt;
        if (p.deadTimer > 3 && !p.npc) {
          p.ms.mode = 'spectate';
          const k = this.players.get(p.lastHitBy);
          p.spectate = k && k.alive && k.contestant ? k.id : this.nextAlive(0, 1);
        }
      } else if (p.ms.mode === 'spectate' && p.spectate) {
        const t = this.players.get(p.spectate);
        if (!t || !t.alive) p.spectate = this.nextAlive(p.spectate, 1);
      }
      return;
    }
    p.boost = Math.max(0, p.boost - dt);
    p.flash = Math.max(0, p.flash - dt);
    if (p.boost > 0) p.health = Math.min(PLAYER.maxHealth, p.health + dt * 1.2);

    let frames: InputFrame[];
    if (p.brain && (p.bot || p.npc || p.autopilot)) {
      p.inputs.length = 0;
      const f = botThink(this, p, dt);
      frames = [f];
    } else {
      frames = p.inputs.splice(0, 6);
      if (!frames.length) {
        // no input this tick: keep physics running with neutral input so nobody floats
        if (p.ms.mode === 'walk' || p.ms.mode === 'swim' || p.ms.mode === 'glide') frames = [{ ...p.last, seq: p.lastSeq, mx: 0, mz: p.ms.mode === 'glide' ? p.last.mz : 0, buttons: 0, dt }];
      }
    }
    for (const f of frames) {
      if (!p.alive) break;
      this.applyFrame(p, f, traction);
    }
  }

  private applyFrame(p: SPlayer, f: InputFrame, traction: number): void {
    const dt = clamp(f.dt, 0.001, 0.05);
    if (f.seq > p.lastSeq) p.lastSeq = f.seq;
    p.last = f;
    const pressed = f.buttons & ~p.prevButtons;
    p.prevButtons = f.buttons;
    if (f.slot !== p.slot && f.slot >= 0 && f.slot < 5) { p.slot = f.slot; p.reload = 0; p.fireCd = Math.max(p.fireCd, 0.25); if (p.use?.kind === 'med') p.use = null; }

    if (p.vehicle) {
      const v = this.vs.list.get(p.vehicle);
      p.ms.yaw = f.yaw; p.ms.pitch = f.pitch;
      if (v && p.seat === 0) v.input = { throttle: f.mz, steer: f.mx, handbrake: !!(f.buttons & BTN.jump) && v.def.domain === 'land', up: !!(f.buttons & BTN.jump), down: !!(f.buttons & BTN.crouch) };
      if (v && v.def.seats[p.seat]?.canShoot) this.weaponLogic(p, f, pressed, dt);
      return;
    }

    const crouch = !!(f.buttons & BTN.crouch);
    const sprint = !!(f.buttons & BTN.sprint) && !p.use;
    const input: MoveInput = { mx: f.mx, mz: f.mz, yaw: f.yaw, pitch: f.pitch, jump: !!(f.buttons & BTN.jump), sprint, crouch };
    const before = p.ms.dist;
    const wasGlide = p.ms.mode === 'glide';
    const ev = simulateMove(this.world, p.ms, input, dt, {
      carryKg: carryWeight(p.inv), carryLimit: carryLimit(p.inv), staminaLevel: p.level(T_STAMINA), stealthLevel: p.level(T_STEALTH), boost: p.boost, traction,
    });
    const moved = p.ms.dist - before;
    if (sprint && moved > 0) p.addXp(T_STAMINA, moved / 12);
    if (crouch && moved > 0) p.addXp(T_STEALTH, moved / 6);
    if (wasGlide && p.ms.mode !== 'glide') p.glideGrace = 4;
    p.glideGrace = Math.max(0, p.glideGrace - dt);
    if (wasGlide && p.ms.mode !== 'glide') this.events.push({ t: 'land', id: p.id, x: p.ms.x, y: p.ms.y, z: p.ms.z });
    if (ev.fallDamage > 0 && (p.glideGrace <= 0 || p.ms.y < -20)) this.damage(p, ev.fallDamage, 0, 'fall', false, null);
    if (ev.drown > 0) this.damage(p, ev.drown, 0, 'drown', false, null);
    if (ev.splash) this.events.push({ t: 'splash', x: p.ms.x, y: p.ms.y, z: p.ms.z });
    if (ev.step >= 0) this.events.push({ t: 'step', id: p.id, b: ev.step, x: p.ms.x, y: p.ms.y, z: p.ms.z, q: crouch ? 1 : 0, s: p.level(T_STEALTH) });
    if (ev.jumped) this.events.push({ t: 'jump', id: p.id, x: p.ms.x, y: p.ms.y, z: p.ms.z });
    if (!p.alive) return;

    // item use (medical, wrench, jerry can) – moving cancels nothing, firing does
    if (p.use) {
      if (p.use.kind !== 'med' && sprint) p.use = null;
      else {
        p.use.t += dt;
        if (p.use.t >= p.use.total) this.finishUse(p);
      }
    }
    if (p.ms.mode === 'glide') return;
    this.weaponLogic(p, f, pressed, dt);
  }

  private weaponLogic(p: SPlayer, f: InputFrame, pressed: number, dt: number): void {
    p.fireCd = Math.max(0, p.fireCd - dt);
    const held = p.held();
    const def = held ? itemDef(held.item) : null;
    if (p.reload > 0) {
      p.reload -= dt;
      if (p.reload <= 0 && held && def?.weapon) this.finishReload(p, held, def);
    }
    if (pressed & BTN.reload && held && def?.weapon && def.weapon.class !== 'melee') this.startReload(p);
    const fireDown = !!(f.buttons & BTN.fire);
    p.firing = false;
    if (!held || !def || !fireDown || p.flash > 2.5) return;
    if (p.use) { if (pressed & BTN.fire) p.use = null; return; }
    if (def.kind === 'throwable') { if (pressed & BTN.fire) this.throwItem(p, held, def, f); return; }
    const w = def.weapon;
    if (!w || p.fireCd > 0 || p.reload > 0) return;
    if (!w.auto && !(pressed & BTN.fire)) return;
    if (w.class === 'melee') { this.melee(p, def, f); p.fireCd = 60 / w.rpm; return; }
    if ((held.ammo ?? 0) <= 0) {
      if (pressed & BTN.fire) { this.startReload(p); if (p.reload <= 0) p.personal.push({ t: 'dry' }); }
      return;
    }
    p.fireCd = 60 / w.rpm;
    held.ammo = (held.ammo ?? 1) - 1;
    p.firing = true;
    this.fireWeapon(p, held, def, f);
  }

  private startReload(p: SPlayer): void {
    const held = p.held();
    if (!held || p.reload > 0) return;
    const def = itemDef(held.item);
    const w = def.weapon;
    if (!w || w.class === 'melee') return;
    const mods = weaponMods(held);
    if ((held.ammo ?? 0) >= mods.mag) return;
    const ammo = ammoItemFor(w);
    if (!ammo || countItem(p.inv, ammo) <= 0) return;
    p.reloadTotal = w.reloadTime * mods.reload * (1 - 0.06 * (p.level(T_HANDLING) - 1));
    p.reload = p.reloadTotal;
    p.use = null;
    this.events.push({ t: 'reload', id: p.id, w: ITEM_INDEX[held.item], x: p.ms.x, y: p.ms.y + 1, z: p.ms.z });
  }

  private finishReload(p: SPlayer, held: ItemStack, def: ItemDef): void {
    const mods = weaponMods(held);
    const ammo = ammoItemFor(def.weapon!);
    if (!ammo) return;
    const need = mods.mag - (held.ammo ?? 0);
    held.ammo = (held.ammo ?? 0) + takeItem(p.inv, ammo, need);
    p.invDirty = true;
  }

  private fireWeapon(p: SPlayer, held: ItemStack, def: ItemDef, f: InputFrame): void {
    const w = def.weapon!;
    const mods = weaponMods(held);
    const aim = !!(f.buttons & BTN.aim);
    const moving = Math.hypot(p.ms.vx, p.ms.vz) > 1.5;
    let spread = (aim ? w.spread.ads : w.spread.hip) * mods.spread * (1 - 0.06 * (p.level(T_HANDLING) - 1));
    if (moving) spread *= 1.6;
    if (!p.ms.onGround && p.ms.mode === 'walk') spread *= 2.2;
    if (p.ms.crouch) spread *= 0.8;
    if (p.vehicle) spread *= 1.5;
    const origin = this.muzzleOrigin(p);
    const cal = CALIBERS[w.caliber!];
    const dirs: number[] = [];
    // sights are zeroed: raise the bore slightly so bullets cross the line of sight at `zero` m
    const zeroLift = (9.81 * w.zero) / (2 * w.muzzleVelocity * w.muzzleVelocity) * cal.gravityScale;
    for (let i = 0; i < w.pellets; i++) {
      const a = this.rng() * Math.PI * 2, r = Math.sqrt(this.rng()) * (spread * Math.PI) / 180;
      const yaw = f.yaw + Math.cos(a) * r / Math.max(0.2, Math.cos(f.pitch));
      const pitch = f.pitch + Math.sin(a) * r + zeroLift;
      const d = forward(yaw, pitch);
      dirs.push(d[0], d[1], d[2]);
      const mv = w.muzzleVelocity;
      this.projectiles.push({
        id: this.nextProj++, owner: p.id, weapon: held.item, cal: w.caliber!, x: origin[0], y: origin[1], z: origin[2],
        vx: d[0] * mv, vy: d[1] * mv, vz: d[2] * mv, e0: 0.5 * cal.mass * mv * mv, baseDamage: w.damage, headMul: w.headshot, age: 0, alive: true, dist: 0, ricochets: 0,
      });
    }
    this.events.push({ t: 'shot', id: p.id, w: ITEM_INDEX[held.item], x: origin[0], y: origin[1], z: origin[2], d: dirs.map((n) => Math.round(n * 1000) / 1000), sup: mods.suppressed ? 1 : 0 });
  }

  private muzzleOrigin(p: SPlayer): [number, number, number] {
    if (p.vehicle) {
      const v = this.vs.list.get(p.vehicle);
      if (v) { const s = v.seatPos(p.seat); return [s[0], s[1] + 1.0, s[2]]; }
    }
    return p.eye();
  }

  private melee(p: SPlayer, def: ItemDef, f: InputFrame): void {
    const w = def.weapon!;
    const [ex, ey, ez] = p.eye();
    const d = forward(f.yaw, f.pitch);
    let best: SPlayer | null = null, bestD = w.meleeRange ?? 2;
    for (const q of this.players.values()) {
      if (q === p || !q.alive || q.vehicle) continue;
      const cx = q.ms.x - ex, cy = q.ms.y + 1 - ey, cz = q.ms.z - ez;
      const dist = Math.hypot(cx, cy, cz);
      if (dist > bestD + 0.4) continue;
      const dot = (cx * d[0] + cy * d[1] + cz * d[2]) / (dist || 1);
      if (dot < 0.7) continue;
      best = q; bestD = dist;
    }
    this.events.push({ t: 'melee', id: p.id, x: ex, y: ey, z: ez });
    if (best) {
      const head = ey + d[1] * bestD > best.ms.y + playerHeight(best.ms) - 0.35;
      this.damage(best, w.damage * (head ? w.headshot : 1), p.id, def.id, head, [d[0], d[2]]);
      return;
    }
    // chop soft blocks (planks, glass, leaves, fences)
    const hit = this.world.raycast(ex, ey, ez, d[0], d[1], d[2], w.meleeRange ?? 2);
    if (hit) {
      const bd = BLOCKS[hit.block]!;
      this.events.push({ t: 'impact', x: hit.x + 0.5, y: hit.y + 0.5, z: hit.z + 0.5, b: hit.block });
      if (bd.hardness > 0 && bd.hardness <= 120) this.damageBlock(hit.x, hit.y, hit.z, w.damage * 1.2);
    }
  }

  private throwItem(p: SPlayer, held: ItemStack, def: ItemDef, f: InputFrame): void {
    held.count--;
    if (held.count <= 0) p.inv.hotbar[p.slot] = null;
    p.invDirty = true;
    const [ex, ey, ez] = p.eye();
    const d = forward(f.yaw, f.pitch + 0.12);
    const speed = 17;
    const o = this.newObject(OBJ.grenade, [], ex + d[0] * 0.6, ey + d[1] * 0.6, ez + d[2] * 0.6, def.id);
    o.vx = d[0] * speed + p.ms.vx * 0.5; o.vy = d[1] * speed + p.ms.vy * 0.3; o.vz = d[2] * speed + p.ms.vz * 0.5;
    o.timer = def.throwable!.fuse || 8;
    o.owner = p.id;
    this.events.push({ t: 'throw', id: p.id, x: ex, y: ey, z: ez });
  }

  // ---------------------------------------------------------------- damage
  damage(p: SPlayer, amount: number, attacker: number, cause: string, head: boolean, dir: [number, number] | null, armorApplies = true): void {
    if (!p.alive || amount <= 0 || this.phase !== 'playing') return;
    const a = this.players.get(attacker);
    if (a && a.npc && p.npc) return; // factions don't fight each other
    if (armorApplies && cause !== 'fall' && cause !== 'drown' && cause !== 'storm' && cause !== 'fire') {
      const slot = head ? p.inv.helmet : p.inv.vest;
      if (slot && slot.dur && slot.dur > 0) {
        const red = itemDef(slot.item).armor!.reduction;
        const absorbed = amount * red;
        slot.dur -= absorbed * 1.2;
        amount -= absorbed;
        if (slot.dur <= 0) { if (head) p.inv.helmet = null; else p.inv.vest = null; p.personal.push({ t: 'armorbreak', head }); }
        p.invDirty = true;
      }
    }
    p.health -= amount;
    if (p.use?.kind === 'med' && attacker) p.use = null;
    if (a && a !== p) {
      a.damage += amount;
      a.personal.push({ t: 'hitm', head, kill: p.health <= 0 });
      a.addXp(T_HANDLING, 3);
      if (head) a.headshots++;
      p.lastHitBy = a.id;
    }
    p.personal.push({ t: 'hurt', amt: Math.round(amount), dx: dir ? dir[0] : 0, dz: dir ? dir[1] : 0, cause });
    if (p.brain && a) p.brain.threat = a.id;
    if (p.health <= 0) this.kill(p, attacker || p.lastHitBy, cause, head);
  }

  kill(p: SPlayer, killer: number, cause: string, head: boolean): void {
    if (!p.alive) return;
    const aliveBefore = this.aliveContestants().length;
    p.alive = false;
    p.health = 0;
    p.deathTime = this.time;
    p.deadTimer = 0;
    if (p.contestant) p.place = aliveBefore;
    p.use = null;
    p.reload = 0;
    const vehicle = p.vehicle;
    this.leaveVehicle(p, true);
    p.ms.mode = 'dead';
    // drop everything in a lootable crate
    const stacks: ItemStack[] = [];
    for (let i = 0; i < 5; i++) { const s = p.inv.hotbar[i]; if (s) stacks.push(s); }
    for (const s of [p.inv.vest, p.inv.helmet, p.inv.backpack]) if (s) stacks.push(s);
    stacks.push(...p.inv.bag);
    p.inv = newInventory();
    p.invDirty = true;
    if (stacks.length) {
      const o = this.newObject(OBJ.deathcrate, stacks, p.ms.x, p.ms.y + 0.2, p.ms.z, '');
      o.title = `${p.name}'s crate`;
    }
    const k = this.players.get(killer);
    if (k && k !== p) {
      k.kills++;
      k.addXp(T_HANDLING, 25);
      const held = k.held();
      if (held && itemDef(held.item).weapon && weaponMods(held).suppressed) k.addXp(T_STEALTH, 30);
    }
    this.events.push({ t: 'kill', k: k && k !== p ? k.id : 0, v: p.id, w: cause, hs: head ? 1 : 0, n: aliveBefore - (p.contestant ? 1 : 0) });
    this.events.push({ t: 'death', id: p.id, x: p.ms.x, y: p.ms.y, z: p.ms.z, vx: p.ms.vx, vy: p.ms.vy, vz: p.ms.vz, veh: vehicle });
    if (p.npc) this.players.delete(p.id);
  }

  aliveContestants(): SPlayer[] { return [...this.players.values()].filter((p) => p.alive && p.contestant); }

  private nextAlive(from: number, dir: number): number {
    const alive = this.aliveContestants().sort((a, b) => a.id - b.id);
    if (!alive.length) return 0;
    const i = alive.findIndex((a) => a.id === from);
    return alive[(i + dir + alive.length) % alive.length]!.id;
  }

  private cycleSpectate(p: SPlayer, dir: number): void {
    if (p.alive) return;
    p.spectate = this.nextAlive(p.spectate, dir);
  }

  private checkVictory(): void {
    if (this.contestantsAtStart < 2) return;
    const alive = this.aliveContestants();
    if (alive.length > 1) return;
    let winner = alive[0];
    if (!winner) {
      // everyone died in the same moment: the last one to fall wins
      winner = [...this.players.values()].filter((p) => p.contestant).sort((a, b) => b.deathTime - a.deathTime)[0];
    }
    this.endMatch(winner ?? null);
  }

  endMatch(winner: SPlayer | null): void {
    this.phase = 'ended';
    this.endTimer = 0;
    if (winner) { winner.place = 1; this.winner = winner.id; }
    this.results = [...this.players.values()].filter((p) => p.contestant).map((p) => ({
      id: p.id, name: p.name, bot: p.bot, place: p.place || 1, kills: p.kills, damage: Math.round(p.damage),
      survival: Math.round(p.alive ? this.time : p.deathTime), distance: Math.round(p.ms.dist), headshots: p.headshots, levels: TRAITS.map((_, i) => p.level(i)),
    })).sort((a, b) => a.place - b.place);
    const msg: ServerMessage = { t: 'end', winner: this.winner, winnerName: winner?.name ?? 'Nobody', stats: this.results };
    for (const p of this.players.values()) p.conn?.sendJson(msg);
  }

  // ---------------------------------------------------------------- items & inventory
  spawnLoot(s: ItemStack, x: number, y: number, z: number): WObject {
    return this.newObject(OBJ.loot, [s], x, y, z, s.item);
  }

  newObject(kind: number, stacks: ItemStack[], x: number, y: number, z: number, item: string): WObject {
    const o: WObject = { id: this.nextObj++, kind, stacks, x, y, z, vx: 0, vy: 0, vz: 0, timer: 0, owner: 0, item, extra: 0 };
    this.objects.set(o.id, o);
    return o;
  }

  private canCarry(p: SPlayer, s: ItemStack): boolean {
    return carryWeight(p.inv) + stackWeight(s) <= hardCap(p.inv);
  }

  /** Pick up a single stack with automatic placement; displaced gear drops on the ground. */
  pickup(p: SPlayer, s: ItemStack): boolean {
    if (!this.canCarry(p, s)) { p.personal.push({ t: 'full' }); return false; }
    const dropped = autoPlace(p.inv, s, p.slot);
    for (const d of dropped) this.dropStack(p, d);
    // auto-select a newly picked primary when holding only the machete
    const cur = p.held();
    if (!cur || itemDef(cur.item).weapon?.class === 'melee') {
      const gun = p.inv.hotbar.findIndex((h, i) => i < 3 && h);
      if (gun >= 0) p.slot = gun;
    }
    p.invDirty = true;
    p.personal.push({ t: 'pickup', item: s.item, n: s.count });
    this.events.push({ t: 'pickupfx', id: p.id, x: p.ms.x, y: p.ms.y, z: p.ms.z });
    return true;
  }

  dropStack(p: SPlayer, s: ItemStack): void {
    const d = forward(p.ms.yaw, 0);
    this.spawnLoot(s, p.ms.x + d[0] * 0.8, p.ms.y + 0.5, p.ms.z + d[2] * 0.8);
  }

  interact(p: SPlayer, kind: 'loot' | 'vehicle' | 'container', id: number): void {
    if (kind === 'vehicle') {
      const v = this.vs.list.get(id);
      if (!v || v.destroyed || p.vehicle) return;
      if (Math.hypot(v.pose.x - p.ms.x, v.pose.y - p.ms.y, v.pose.z - p.ms.z) > Math.max(...v.def.half) + 3) return;
      const seat = v.seats.findIndex((s) => s === 0);
      if (seat >= 0) this.enterVehicle(p, v, seat);
      return;
    }
    const o = this.objects.get(id);
    if (!o) return;
    const [ex, ey, ez] = p.eye();
    if (Math.hypot(o.x - ex, o.y - ey, o.z - ez) > 4) return;
    if (kind === 'loot' && o.kind === OBJ.loot) {
      const s = o.stacks[0];
      if (s && this.pickup(p, s)) this.objects.delete(o.id);
    } else if (kind === 'container' && (o.kind === OBJ.deathcrate || o.kind === OBJ.airdrop)) {
      p.openContainer = o.id;
      this.sendContainer(p, o);
    }
  }

  private sendContainer(p: SPlayer, o: WObject): void {
    p.conn?.sendJson({ t: 'container', id: o.id, items: o.stacks, title: o.title ?? 'Supply Crate' });
  }

  takeFromContainer(p: SPlayer, id: number, idx: number): void {
    const o = this.objects.get(id);
    if (!o || (o.kind !== OBJ.deathcrate && o.kind !== OBJ.airdrop)) return;
    if (Math.hypot(o.x - p.ms.x, o.y - p.ms.y, o.z - p.ms.z) > 4.5) return;
    const s = o.stacks[idx];
    if (!s) return;
    if (this.pickup(p, s)) o.stacks.splice(idx, 1);
    for (const q of this.players.values()) if (q.openContainer === o.id) this.sendContainer(q, o);
    if (!o.stacks.length && o.kind === OBJ.deathcrate) this.objects.delete(o.id);
  }

  private getAt(p: SPlayer, l: InvLoc): ItemStack | null {
    switch (l.loc) {
      case 'hot': return p.inv.hotbar[l.idx] ?? null;
      case 'bag': return p.inv.bag[l.idx] ?? null;
      case 'eq': return p.inv[l.slot];
      case 'att': { const w = p.inv.hotbar[l.hot]; const a = w?.att?.[l.slot]; return a ? newStack(a) : null; }
      case 'ground': { const o = this.objects.get(l.id); return o?.kind === OBJ.loot ? o.stacks[0] ?? null : o ? o.stacks[l.idx ?? 0] ?? null : null; }
    }
  }

  private fits(l: InvLoc, s: ItemStack, p: SPlayer): boolean {
    const d = itemDef(s.item);
    switch (l.loc) {
      case 'hot': {
        const slotName = HOTBAR[l.idx]!;
        if (d.kind === 'throwable') return slotName === 'throwable';
        if (!d.weapon) return false;
        if (d.weapon.class === 'melee') return slotName === 'melee';
        if (d.weapon.class === 'pistol') return slotName === 'sidearm' || slotName === 'primary' || slotName === 'secondary';
        return slotName === 'primary' || slotName === 'secondary';
      }
      case 'bag': return true;
      case 'eq': return (l.slot === 'vest' && d.kind === 'armor') || (l.slot === 'helmet' && d.kind === 'helmet') || (l.slot === 'backpack' && d.kind === 'backpack');
      case 'att': {
        const w = p.inv.hotbar[l.hot];
        const wd = w ? itemDef(w.item).weapon : undefined;
        return !!(d.attachment && wd && d.attachment.slot === l.slot && wd.slots.includes(l.slot) && d.attachment.fits.includes(wd.class));
      }
      case 'ground': return true;
    }
  }

  /** Remove the stack at a location; returns it. */
  private takeAt(p: SPlayer, l: InvLoc): ItemStack | null {
    const s = this.getAt(p, l);
    if (!s) return null;
    switch (l.loc) {
      case 'hot': p.inv.hotbar[l.idx] = null; break;
      case 'bag': p.inv.bag.splice(l.idx, 1); break;
      case 'eq': p.inv[l.slot] = null; break;
      case 'att': { const w = p.inv.hotbar[l.hot]!; delete w.att![l.slot]; const m = weaponMods(w); if ((w.ammo ?? 0) > m.mag) { const extra = (w.ammo ?? 0) - m.mag; w.ammo = m.mag; const a = ammoItemFor(itemDef(w.item).weapon!); if (a) addToBag(p.inv, newStack(a, extra)); } break; }
      case 'ground': {
        const o = this.objects.get(l.id);
        if (!o || Math.hypot(o.x - p.ms.x, o.y - p.ms.y, o.z - p.ms.z) > 4.5) return null;
        if (!this.canCarry(p, s)) { p.personal.push({ t: 'full' }); return null; }
        if (o.kind === OBJ.loot) this.objects.delete(o.id); else { o.stacks.splice(l.idx ?? 0, 1); for (const q of this.players.values()) if (q.openContainer === o.id) this.sendContainer(q, o); }
        break;
      }
    }
    return s;
  }

  private putAt(p: SPlayer, l: InvLoc, s: ItemStack): void {
    switch (l.loc) {
      case 'hot': p.inv.hotbar[l.idx] = s; break;
      case 'bag': addToBag(p.inv, s); break;
      case 'eq': p.inv[l.slot] = s; break;
      case 'att': { const w = p.inv.hotbar[l.hot]!; w.att = w.att ?? {}; w.att[l.slot] = s.item; break; }
      case 'ground': this.dropStack(p, s); break;
    }
  }

  invAction(p: SPlayer, a: InvAction): void {
    p.invDirty = true;
    if (a.a === 'take') { this.takeFromContainer(p, a.id, a.idx); return; }
    if (a.a === 'drop') { const s = this.takeAt(p, a.from); if (s) this.dropStack(p, s); return; }
    if (a.a === 'use') {
      const s = this.getAt(p, a.from);
      if (!s) return;
      const d = itemDef(s.item);
      if (d.kind === 'medical') this.startUse(p, 'med', s.item);
      else if (d.kind === 'tool' || d.kind === 'fuel') this.quickAction(p, 'tool', s.item);
      else if (d.kind === 'deployable') this.deployBarricade(p);
      else if (a.from.loc === 'ground') { const t = this.takeAt(p, a.from); if (t) this.pickup(p, t); }
      else if (d.kind === 'armor' || d.kind === 'helmet' || d.kind === 'backpack' || d.kind === 'weapon' || d.kind === 'attachment' || d.kind === 'throwable') {
        const t = this.takeAt(p, a.from);
        if (t) for (const x of autoPlace(p.inv, t, p.slot)) this.dropStack(p, x);
      }
      return;
    }
    // move
    const src = this.getAt(p, a.from);
    if (!src || !this.fits(a.to, src, p)) return;
    if (a.to.loc === 'att' && a.from.loc === 'att' && a.to.hot === a.from.hot) return;
    const s = this.takeAt(p, a.from);
    if (!s) return;
    const existing = a.to.loc === 'bag' || a.to.loc === 'ground' ? null : this.getAt(p, a.to);
    if (existing) {
      this.takeAt(p, a.to);
      if (this.fits(a.from, existing, p) && a.from.loc !== 'ground') this.putAt(p, a.from, existing);
      else addToBag(p.inv, existing);
    }
    this.putAt(p, a.to, s);
  }

  quickAction(p: SPlayer, a: QuickAction, preferItem?: string): void {
    if (a === 'heal') {
      const best = p.health < 75 && countItem(p.inv, 'med_bandage') && p.health > 40 ? 'med_bandage' : countItem(p.inv, 'med_kit') ? 'med_kit' : countItem(p.inv, 'med_bandage') ? 'med_bandage' : null;
      if (best) this.startUse(p, 'med', best);
      else p.personal.push({ t: 'msg', msg: 'No medical supplies' });
    } else if (a === 'adrenaline') {
      if (countItem(p.inv, 'med_adrenaline')) this.startUse(p, 'med', 'med_adrenaline');
    } else if (a === 'barricade') this.deployBarricade(p);
    else if (a === 'tool') {
      const v = this.nearestVehicle(p, 5);
      if (!v) { p.personal.push({ t: 'msg', msg: 'Stand next to a vehicle to repair or refuel it' }); return; }
      const want = preferItem ?? (v.hull < v.def.hull * 0.98 || v.tyres ? 'tool_wrench' : 'tool_fuel');
      const has = (id: string) => countItem(p.inv, id) > 0;
      const item = has(want) ? want : has('tool_wrench') && (v.hull < v.def.hull || v.tyres) ? 'tool_wrench' : has('tool_fuel') ? 'tool_fuel' : null;
      if (!item) { p.personal.push({ t: 'msg', msg: 'You need a repair wrench or a jerry can' }); return; }
      const t = itemDef(item).tool!;
      p.use = { kind: item === 'tool_wrench' ? 'wrench' : 'fuel', item, t: 0, total: t.useTime * (1 - 0.08 * (p.level(T_ENGINEERING) - 1)), vehicle: v.id };
    }
  }

  private startUse(p: SPlayer, kind: UseKind, item: string): void {
    const d = itemDef(item).medical!;
    if (!d.boost && p.health >= d.maxTo) { p.personal.push({ t: 'msg', msg: 'Health already full' }); return; }
    if (p.reload > 0) p.reload = 0;
    p.use = { kind, item, t: 0, total: d.useTime * (1 - 0.1 * (p.level(T_MEDICINE) - 1)) };
  }

  private finishUse(p: SPlayer): void {
    const u = p.use!;
    p.use = null;
    if (u.kind === 'med') {
      if (takeItem(p.inv, u.item, 1) < 1) return;
      const d = itemDef(u.item).medical!;
      const mul = 1 + 0.1 * (p.level(T_MEDICINE) - 1);
      if (d.heal) p.health = Math.min(Math.max(p.health, d.maxTo === 100 ? 100 : Math.min(d.maxTo, p.health + d.heal * mul)), p.health + d.heal * mul, 100);
      if (d.boost) p.boost = d.boost;
      p.addXp(T_MEDICINE, 12);
      this.events.push({ t: 'heal', id: p.id, x: p.ms.x, y: p.ms.y, z: p.ms.z });
    } else {
      const v = this.vs.list.get(u.vehicle ?? 0);
      if (!v || v.destroyed || Math.hypot(v.pose.x - p.ms.x, v.pose.z - p.ms.z) > 6) return;
      if (takeItem(p.inv, u.item, u.kind === 'fuel' ? 1 : 0) < (u.kind === 'fuel' ? 1 : 0)) return;
      const t = itemDef(u.item).tool!;
      const mul = 1 + 0.15 * (p.level(T_ENGINEERING) - 1);
      if (u.kind === 'wrench') { v.hull = Math.min(v.def.hull, v.hull + t.amount * mul); v.tyres = 0; }
      else v.fuel = Math.min(v.def.fuelCapacity, v.fuel + t.amount * mul);
      p.addXp(T_ENGINEERING, u.kind === 'wrench' ? 20 : 10);
      this.events.push({ t: 'repair', id: p.id, x: v.pose.x, y: v.pose.y, z: v.pose.z });
    }
    p.invDirty = true;
  }

  private deployBarricade(p: SPlayer): void {
    if (!countItem(p.inv, 'deploy_barricade') || p.vehicle) return;
    const f = forward(p.ms.yaw, 0);
    const cx = p.ms.x + f[0] * 2.2, cz = p.ms.z + f[2] * 2.2;
    const rx = -f[2], rz = f[0];
    const y0 = Math.floor(p.ms.y);
    let placed = 0;
    for (let i = -1; i <= 1; i++) for (let h = 0; h < 2; h++) {
      const x = Math.floor(cx + rx * i), z = Math.floor(cz + rz * i), y = y0 + h;
      if (this.world.getBlock(x, y, z) !== B.air) continue;
      if (this.playerAt(x, y, z)) continue;
      this.world.setBlock(x, y, z, B.barricade);
      placed++;
    }
    if (!placed) return;
    takeItem(p.inv, 'deploy_barricade', 1);
    p.invDirty = true;
    p.addXp(T_ENGINEERING, 10);
    this.events.push({ t: 'build', x: cx, y: y0 + 1, z: cz });
  }

  private playerAt(x: number, y: number, z: number): boolean {
    for (const q of this.players.values()) {
      if (!q.alive) continue;
      if (Math.abs(q.ms.x - (x + 0.5)) < 0.85 && Math.abs(q.ms.z - (z + 0.5)) < 0.85 && y + 1 > q.ms.y && y < q.ms.y + 1.9) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- vehicles
  nearestVehicle(p: SPlayer, r: number): Vehicle | null {
    let best: Vehicle | null = null, bd = r;
    for (const v of this.vs.list.values()) {
      if (v.destroyed) continue;
      const d = Math.hypot(v.pose.x - p.ms.x, v.pose.y - p.ms.y, v.pose.z - p.ms.z) - Math.max(v.def.half[0], v.def.half[2]);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  enterVehicle(p: SPlayer, v: Vehicle, seat: number): void {
    if (v.seats[seat]) return;
    if (!v.body) this.vs.activate(v);
    if (this.vs.isFlipped(v) && seat === 0) this.vs.rightUp(v);
    v.seats[seat] = p.id;
    p.vehicle = v.id;
    p.seat = seat;
    p.ms.mode = 'vehicle';
    p.ms.vx = p.ms.vy = p.ms.vz = 0;
    p.use = null;
    p.reload = 0;
    this.events.push({ t: 'enter', id: p.id, v: v.id });
  }

  leaveVehicle(p: SPlayer, dead = false): void {
    if (!p.vehicle) return;
    const v = this.vs.list.get(p.vehicle);
    p.vehicle = 0;
    if (!v) { p.ms.mode = 'walk'; return; }
    v.seats[p.seat] = 0;
    if (p.seat === 0) v.input = { throttle: 0, steer: 0, handbrake: true, up: false, down: false };
    if (dead) return;
    // find a free spot beside the vehicle
    const side = v.def.seats[p.seat]!.offset[0] >= 0 ? 1 : -1;
    const tries: [number, number, number][] = [[side * (v.def.half[0] + 0.9), 0, 0], [-side * (v.def.half[0] + 0.9), 0, 0], [0, 0, v.def.half[2] + 1], [0, 0, -v.def.half[2] - 1], [0, v.def.half[1] + 1.2, 0]];
    let pos = v.toWorld(0, v.def.half[1] + 1.5, 0);
    for (const t of tries) {
      const w = v.toWorld(t[0], t[1], t[2]);
      const y = Math.floor(w[1]);
      if (!IS_SOLID[this.world.getBlock(w[0], y, w[2])] && !IS_SOLID[this.world.getBlock(w[0], y + 1, w[2])]) { pos = [w[0], y + 0.05, w[2]]; break; }
    }
    p.ms.x = pos[0]; p.ms.y = pos[1]; p.ms.z = pos[2];
    p.ms.vx = v.vel.x * 0.4; p.ms.vy = 0; p.ms.vz = v.vel.z * 0.4;
    p.ms.mode = 'walk';
    p.ms.onGround = false;
    this.events.push({ t: 'exit', id: p.id, v: v.id });
  }

  private switchSeat(p: SPlayer): void {
    const v = this.vs.list.get(p.vehicle);
    if (!v) return;
    for (let k = 1; k < v.seats.length; k++) {
      const s = (p.seat + k) % v.seats.length;
      if (!v.seats[s]) { v.seats[p.seat] = 0; v.seats[s] = p.id; if (p.seat === 0) v.input = { throttle: 0, steer: 0, handbrake: true, up: false, down: false }; p.seat = s; return; }
    }
  }

  private vehicleImpact(v: Vehicle, dv: number): void {
    const dmg = (dv - 7) * (v.def.mass / 300 + 4);
    this.damageVehicle(v, dmg, v.driver, 'crash');
    if (dv > 13) for (const id of v.seats) { const q = this.players.get(id); if (q) this.damage(q, (dv - 13) * 4, 0, 'crash', false, null, false); }
    this.events.push({ t: 'crash', x: v.pose.x, y: v.pose.y, z: v.pose.z, s: dv });
  }

  damageVehicle(v: Vehicle, amount: number, attacker: number, cause: string): void {
    if (v.destroyed) return;
    v.hull -= amount;
    if (attacker) v.lastDamager = attacker;
    if (v.hull <= 0) this.destroyVehicle(v, cause);
  }

  private destroyVehicle(v: Vehicle, cause: string): void {
    v.hull = 0;
    v.destroyed = true;
    v.wreckTimer = 60;
    for (const id of [...v.seats]) {
      const q = this.players.get(id);
      if (q) { this.leaveVehicle(q); this.damage(q, 85, v.lastDamager, cause === 'crash' ? 'vehicle' : 'explosion', false, null, false); }
    }
    this.explode(v.pose.x, v.pose.y, v.pose.z, 6, 70, 160, v.lastDamager, 'vehicle');
    if (v.cargo) {
      const o = this.newObject(OBJ.deathcrate, v.cargo, v.pose.x + 2, v.pose.y + 1, v.pose.z, '');
      o.title = 'Convoy cargo';
      v.cargo = null;
      this.events.push({ t: 'notice', msg: 'The convoy has been destroyed. Its cargo is up for grabs!' });
    }
  }

  private updateVehicles(dt: number): void {
    const focus = [...this.players.values()].filter((p) => p.alive && !p.npc).map((p) => ({ x: p.ms.x, z: p.ms.z }));
    for (const v of this.vs.list.values()) if (v.route) focus.push({ x: v.pose.x, z: v.pose.z });
    this.vs.manage(focus);
    for (const v of this.vs.list.values()) {
      if (v.route && v.driver) this.convoyDrive(v, dt);
      if (v.driver === 0 && !v.route) v.input = { throttle: 0, steer: 0, handbrake: true, up: false, down: false };
    }
    this.vs.step(dt);
    for (const v of [...this.vs.list.values()]) {
      if (v.destroyed) {
        v.wreckTimer -= dt;
        if (v.wreckTimer <= 0) this.vs.remove(v);
        continue;
      }
      if (v.burning) this.damageVehicle(v, v.def.hull * 0.04 * dt, v.lastDamager, 'fire');
      if (v.pose.y < -10) this.destroyVehicle(v, 'crash');
      // occupants ride along
      for (let s = 0; s < v.seats.length; s++) {
        const q = this.players.get(v.seats[s]!);
        if (!q) continue;
        const sp = v.seatPos(s);
        q.ms.x = sp[0]; q.ms.y = sp[1] - 0.6; q.ms.z = sp[2];
        q.ms.vx = v.vel.x; q.ms.vy = v.vel.y; q.ms.vz = v.vel.z;
        if (s === 0 && v.input.throttle !== 0 && v.speed > 2) q.addXp(T_ENGINEERING, v.speed * dt / 60);
      }
      // running people over
      const sp = v.speed;
      if (sp > 6 && v.def.domain !== 'air') {
        for (const q of this.players.values()) {
          if (!q.alive || q.vehicle) continue;
          const l = v.toLocal(q.ms.x, q.ms.y + 0.9, q.ms.z);
          if (Math.abs(l[0]) < v.def.half[0] + 0.4 && Math.abs(l[1]) < v.def.half[1] + 1.1 && Math.abs(l[2]) < v.def.half[2] + 0.4) {
            this.damage(q, sp * 4.2, v.driver, 'vehicle', false, [v.vel.x / sp, v.vel.z / sp], false);
            q.ms.vx = v.vel.x * 0.8; q.ms.vy = 4; q.ms.vz = v.vel.z * 0.8;
          }
        }
      }
    }
  }

  private convoyDrive(v: Vehicle, dt: number): void {
    const r = v.route!;
    let tx = r[v.routeIdx * 2]!, tz = r[v.routeIdx * 2 + 1]!;
    if (Math.hypot(tx - v.pose.x, tz - v.pose.z) < 9) {
      v.routeIdx = (v.routeIdx + 1) % (r.length / 2);
      if (v.routeIdx === 0) { const pts: number[] = []; for (let i = r.length - 2; i >= 0; i -= 2) pts.push(r[i]!, r[i + 1]!); v.route = pts; }
      tx = v.route![v.routeIdx * 2]!; tz = v.route![v.routeIdx * 2 + 1]!;
    }
    const f = v.dir(0, 0, 1);
    const want = Math.atan2(tx - v.pose.x, tz - v.pose.z);
    const cur = Math.atan2(f[0], f[2]);
    let diff = want - cur;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    // positive diff = target to the left (towards +x when facing +z)
    const steer = clamp(-diff * 1.8, -1, 1);
    const alarmed = this.convoyIds.some((id) => this.players.get(id)?.brain?.threat);
    let throttle = clamp(1 - Math.abs(diff) * 0.9, 0.25, 0.75) * (alarmed ? 1.25 : 1);
    if (v.speed < 0.8 && Math.abs(throttle) > 0.2) v.idleTime += dt; else v.idleTime = 0;
    if (v.idleTime > 4) { throttle = -0.7; if (v.idleTime > 6.5) v.idleTime = 0; }
    if (this.vs.isFlipped(v) && v.speed < 1) this.vs.rightUp(v);
    v.input = { throttle, steer: throttle < 0 ? -steer : steer, handbrake: false, up: false, down: false };
  }

  // ---------------------------------------------------------------- projectiles
  private hooks: BallisticHooks = {
    hitTest: (pr, ax, ay, az, bx, by, bz) => {
      let best: SegmentHit | null = null;
      const minX = Math.min(ax, bx) - 3, maxX = Math.max(ax, bx) + 3, minZ = Math.min(az, bz) - 3, maxZ = Math.max(az, bz) + 3;
      for (const q of this.players.values()) {
        if (!q.alive || q.id === pr.owner) continue;
        if (q.ms.x < minX || q.ms.x > maxX || q.ms.z < minZ || q.ms.z > maxZ) continue;
        if (q.vehicle) { const v = this.vs.list.get(q.vehicle); if (v && !v.def.seats[q.seat]?.canShoot) continue; }
        const h = playerHeight(q.ms);
        const t = segmentAabb(ax, ay, az, bx, by, bz, q.ms.x - 0.35, q.ms.y, q.ms.z - 0.35, q.ms.x + 0.35, q.ms.y + h, q.ms.z + 0.35);
        if (t < 0 || (best && t >= best.t)) continue;
        const hy = ay + (by - ay) * t;
        best = { t, kind: 'player', id: q.id, head: hy > q.ms.y + h - 0.33 };
      }
      for (const v of this.vs.list.values()) {
        if (v.destroyed) continue;
        const R = Math.max(...v.def.half) + 1;
        if (v.pose.x < minX - R || v.pose.x > maxX + R || v.pose.z < minZ - R || v.pose.z > maxZ + R) continue;
        const [lax, lay, laz] = v.toLocal(ax, ay, az);
        const [lbx, lby, lbz] = v.toLocal(bx, by, bz);
        const h = v.def.half;
        const yOff = v.def.domain === 'land' ? 0.25 : 0;
        const t = segmentAabb(lax, lay, laz, lbx, lby, lbz, -h[0], -h[1] + yOff, -h[2], h[0], h[1] + yOff, h[2]);
        if (t < 0 || (best && t >= best.t)) continue;
        const hx = lax + (lbx - lax) * t, hy = lay + (lby - lay) * t, hz = laz + (lbz - laz) * t;
        let part = -1;
        v.def.wheels.forEach((w, i) => { if (Math.abs(hz - w.z) < w.radius + 0.25 && Math.sign(hx) === Math.sign(w.x) && hy < -h[1] * 0.2) part = i; });
        best = { t, kind: 'vehicle', id: v.id, part };
      }
      return best;
    },
    onEntityHit: (pr, hit, x, y, z, ef) => {
      if (pr.cal === 'rocket') { this.rocketBoom(pr, x, y, z); return; }
      const sp = Math.hypot(pr.vx, pr.vy, pr.vz) || 1;
      if (hit.kind === 'player') {
        const q = this.players.get(hit.id);
        if (!q) return;
        const dmg = pr.baseDamage * Math.pow(clamp(ef, 0.05, 1), 0.75) * (hit.head ? pr.headMul : 1);
        this.events.push({ t: 'blood', x, y, z });
        this.damage(q, dmg, pr.owner, pr.weapon, !!hit.head, [pr.vx / sp, pr.vz / sp]);
      } else {
        const v = this.vs.list.get(hit.id);
        if (!v) return;
        this.events.push({ t: 'impact', x, y, z, b: B.steel });
        this.damageVehicle(v, pr.baseDamage * ef * (1 - v.def.armor * 0.6), pr.owner, pr.weapon);
        if (hit.part !== undefined && hit.part >= 0 && !(v.tyres >> hit.part & 1) && v.def.armor < 0.5) { v.tyres |= 1 << hit.part; this.events.push({ t: 'tyre', v: v.id }); }
        // passengers in exposed seats sometimes catch the round through the hull
        if (v.def.armor < 0.3 && this.rng() < 0.25) {
          const occ = v.seats.filter((s) => s).map((s) => this.players.get(s)!).filter(Boolean);
          const q = occ[Math.floor(this.rng() * occ.length)];
          if (q) this.damage(q, pr.baseDamage * ef * (1 - v.def.armor) * 0.6, pr.owner, pr.weapon, false, null);
        }
      }
    },
    onBlock: (pr, x, y, z, block, outcome, hx, hy, hz, nx, ny, nz) => {
      if (pr.cal === 'rocket' && outcome !== 'pen') { this.rocketBoom(pr, hx + nx * 0.3, hy + ny * 0.3, hz + nz * 0.3); return; }
      const def = BLOCKS[block]!;
      if (def.liquid) { if (outcome !== 'pen' || this.rng() < 0.3) this.events.push({ t: 'splash', x: hx, y: hy, z: hz, s: 1 }); return; }
      if (outcome !== 'pen' || def.material === 'glass' || this.rng() < 0.3) this.events.push({ t: 'impact', x: hx, y: hy, z: hz, b: block, nx, ny, nz, r: outcome === 'ricochet' ? 1 : 0 });
      if (def.hardness <= 0) return;
      const E = 0.5 * CALIBERS[pr.cal].mass * (pr.vx * pr.vx + pr.vy * pr.vy + pr.vz * pr.vz);
      const dmg = CALIBERS[pr.cal].blockDamage * clamp(E / pr.e0, 0.2, 1);
      if (def.material === 'glass') this.damageBlock(x, y, z, 1000);
      else if (dmg > def.hardness * 0.04) this.damageBlock(x, y, z, dmg);
    },
  };

  private updateProjectiles(dt: number): void {
    for (const p of this.projectiles) stepProjectile(this.world, p, dt, this.wind, this.hooks);
    this.projectiles = this.projectiles.filter((p) => p.alive);
  }

  private rocketBoom(pr: Projectile, x: number, y: number, z: number): void {
    pr.alive = false;
    const ex = itemDef(pr.weapon).weapon!.explosive!;
    this.explode(x, y, z, ex.radius, ex.damage, ex.blockPower, pr.owner, pr.weapon);
  }

  damageBlock(x: number, y: number, z: number, amount: number): void {
    const b = this.world.getBlock(x, y, z);
    const def = BLOCKS[b];
    if (!def || def.hardness <= 0 || def.liquid) return;
    const key = `${x},${y},${z}`;
    const acc = (this.blockDamage.get(key) ?? 0) + amount;
    if (acc >= def.hardness) {
      this.blockDamage.delete(key);
      this.breakBlock(x, y, z, b);
    } else this.blockDamage.set(key, acc);
  }

  private breakBlock(x: number, y: number, z: number, b: number): void {
    this.world.setBlock(x, y, z, B.air);
    this.events.push({ t: 'break', x, y, z, b });
  }

  explode(x: number, y: number, z: number, radius: number, damage: number, blockPower: number, owner: number, cause: string): void {
    this.events.push({ t: 'boom', x, y, z, r: radius });
    for (const q of this.players.values()) {
      if (!q.alive) continue;
      const cy = q.ms.y + 0.9;
      const d = Math.hypot(q.ms.x - x, cy - y, q.ms.z - z);
      if (d > radius) continue;
      let f = Math.pow(1 - d / radius, 1.1);
      if (!this.world.lineOfSight(x, y, z, q.ms.x, cy, q.ms.z)) f *= 0.35;
      if (q.vehicle) { const v = this.vs.list.get(q.vehicle); if (v) f *= 1 - v.def.armor; }
      const l = d || 1;
      this.damage(q, damage * f, owner, cause, false, [(q.ms.x - x) / l, (q.ms.z - z) / l]);
      if (q.alive && !q.vehicle) { q.ms.vx += ((q.ms.x - x) / l) * f * 8; q.ms.vy += f * 6; q.ms.vz += ((q.ms.z - z) / l) * f * 8; }
    }
    for (const v of this.vs.list.values()) {
      const d = Math.hypot(v.pose.x - x, v.pose.y - y, v.pose.z - z);
      if (d > radius * 1.4) continue;
      const f = 1 - d / (radius * 1.4);
      this.damageVehicle(v, damage * 4 * f * (1 - v.def.armor * 0.5), owner, cause);
      const l = d || 1;
      if (!v.destroyed || v.body) this.vs.impulse(v, ((v.pose.x - x) / l) * v.def.mass * 6 * f, v.def.mass * 5 * f, ((v.pose.z - z) / l) * v.def.mass * 6 * f, x, y, z);
    }
    // carve the crater
    const br = Math.min(radius * 0.75, Math.cbrt(blockPower) * 0.55);
    const r = Math.ceil(br);
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      const bx = Math.floor(x) + dx, by = Math.floor(y) + dy, bz = Math.floor(z) + dz;
      const d = Math.hypot(bx + 0.5 - x, by + 0.5 - y, bz + 0.5 - z);
      if (d > br) continue;
      const b = this.world.getBlock(bx, by, bz);
      const def = BLOCKS[b]!;
      if (b === B.air || def.hardness <= 0 || def.liquid) continue;
      const power = blockPower * (1 - d / (br + 0.5)) * (0.75 + this.rng() * 0.5);
      if (power > def.hardness) this.breakBlock(bx, by, bz, b);
      else this.damageBlock(bx, by, bz, power * 0.5);
    }
  }

  // ---------------------------------------------------------------- objects (loot settling, grenades, smoke, airdrops)
  private updateObjects(dt: number): void {
    for (const o of [...this.objects.values()]) {
      if (o.kind === OBJ.grenade) { this.updateGrenade(o, dt); continue; }
      if (o.kind === OBJ.smoke) { o.timer -= dt; o.extra = Math.max(0, Math.ceil(o.timer)); if (o.timer <= 0) this.objects.delete(o.id); continue; }
      if (o.kind === OBJ.airdrop && !o.landed) {
        o.y -= 5 * dt;
        o.x += this.wind.x * dt * 0.3; o.z += this.wind.z * dt * 0.3;
        if (IS_SOLID[this.world.getBlock(o.x, o.y - 0.05, o.z)] || IS_SOLID[this.world.getBlock(o.x, o.y + 0.2, o.z)] || o.y < WATER_LEVEL + 1.2) {
          o.y = Math.max(o.y, WATER_LEVEL + 1.2);
          while (IS_SOLID[this.world.getBlock(o.x, o.y, o.z)]) o.y += 1;
          o.y = Math.floor(o.y);
          o.landed = true; o.extra = 1;
          this.events.push({ t: 'airdropland', x: o.x, y: o.y, z: o.z, id: o.id });
        }
        continue;
      }
      // settle anything that lost its support (blocks blown away under it)
      if ((this.tick + o.id) % 10 === 0 || o.vy !== 0) {
        if (!IS_SOLID[this.world.getBlock(o.x, o.y - 0.12, o.z)] && o.y > 1) {
          o.vy = Math.max(-30, o.vy - 9.81 * dt);
          o.y += o.vy * dt;
          if (IS_SOLID[this.world.getBlock(o.x, o.y - 0.12, o.z)]) { o.y = Math.floor(o.y - 0.12) + 1.12; o.vy = 0; }
        } else o.vy = 0;
      }
    }
  }

  private updateGrenade(o: WObject, dt: number): void {
    const def = itemDef(o.item);
    const t = def.throwable!;
    const steps = 4, h = dt / steps;
    let impact = false;
    for (let i = 0; i < steps; i++) {
      o.vy -= 9.81 * h;
      const nx = o.x + o.vx * h, ny = o.y + o.vy * h, nz = o.z + o.vz * h;
      if (IS_SOLID[this.world.getBlock(nx, o.y, o.z)]) { o.vx *= -0.4; impact = true; } else o.x = nx;
      if (IS_SOLID[this.world.getBlock(o.x, o.y, nz)]) { o.vz *= -0.4; impact = true; } else o.z = nz;
      if (IS_SOLID[this.world.getBlock(o.x, ny, o.z)]) { if (Math.abs(o.vy) > 2) impact = true; o.vy *= -0.3; o.vx *= 0.7; o.vz *= 0.7; } else o.y = ny;
    }
    if (impact) this.events.push({ t: 'bounce', x: o.x, y: o.y, z: o.z });
    o.timer -= dt;
    if (t.type === 'molotov' ? impact || o.timer <= 0 : o.timer <= 0) {
      this.objects.delete(o.id);
      this.detonate(o, t.type, t.radius, t.damage);
    }
  }

  private detonate(o: WObject, type: 'frag' | 'smoke' | 'flash' | 'molotov', radius: number, damage: number): void {
    if (type === 'frag') this.explode(o.x, o.y + 0.2, o.z, radius, damage, 120, o.owner, o.item);
    else if (type === 'smoke') {
      const s = this.newObject(OBJ.smoke, [], o.x, o.y, o.z, o.item);
      s.timer = 26; s.extra = 26;
      this.events.push({ t: 'smokepop', x: o.x, y: o.y, z: o.z });
    } else if (type === 'flash') {
      this.events.push({ t: 'flashbang', x: o.x, y: o.y, z: o.z });
      for (const q of this.players.values()) {
        if (!q.alive) continue;
        const [ex, ey, ez] = q.eye();
        const d = Math.hypot(ex - o.x, ey - o.y, ez - o.z);
        if (d > radius || !this.world.lineOfSight(o.x, o.y + 0.2, o.z, ex, ey, ez)) continue;
        const f = forward(q.ms.yaw, q.ms.pitch);
        const facing = ((o.x - ex) * f[0] + (o.y - ey) * f[1] + (o.z - ez) * f[2]) / (d || 1);
        q.flash = Math.max(q.flash, (1 - d / radius) * (facing > 0.2 ? 5 : 2.2) + 0.5);
        q.personal.push({ t: 'flashed', s: q.flash });
      }
    } else {
      this.events.push({ t: 'molotov', x: o.x, y: o.y, z: o.z });
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
        if (Math.hypot(dx, dz) > radius) continue;
        this.ignite(Math.floor(o.x) + dx, Math.floor(o.y), Math.floor(o.z) + dz, o.owner, 7 + this.rng() * 4);
      }
    }
  }

  // ---------------------------------------------------------------- fire
  private ignite(x: number, y: number, z: number, owner: number, t: number): void {
    if (this.fires.size > 350) return;
    // find the air cell resting on ground in this column
    let yy = y;
    for (let i = 0; i < 4 && IS_SOLID[this.world.getBlock(x, yy, z)]; i++) yy++;
    for (let i = 0; i < 4 && !IS_SOLID[this.world.getBlock(x, yy - 1, z)]; i++) yy--;
    if (IS_SOLID[this.world.getBlock(x, yy, z)] || this.world.getBlock(x, yy, z) === B.water) return;
    const key = `${x},${yy},${z}`;
    if (this.fires.has(key)) return;
    this.fires.set(key, { x, y: yy, z, t, consume: false, owner });
    this.events.push({ t: 'fire', x, y: yy, z, on: 1 });
  }

  private updateFires(dt: number): void {
    if (!this.fires.size) return;
    const wet = this.weather === 'rain' || this.weather === 'storm';
    const spreadTick = this.tick % 15 === 0;
    for (const [key, f] of [...this.fires]) {
      f.t -= dt * (wet ? 1.8 : 1);
      if (spreadTick) {
        // burn and spread to flammable neighbours (wood, leaves, crates, fences)
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
          const bx = f.x + dx, by = f.y + dy, bz = f.z + dz;
          const b = this.world.getBlock(bx, by, bz);
          if (BLOCKS[b]?.flammable && this.rng() < (wet ? 0.04 : 0.12)) {
            const k2 = `${bx},${by},${bz}`;
            if (!this.fires.has(k2) && this.fires.size < 350) { this.fires.set(k2, { x: bx, y: by, z: bz, t: 5 + this.rng() * 5, consume: true, owner: f.owner }); this.events.push({ t: 'fire', x: bx, y: by, z: bz, on: 1 }); }
          } else if (b === B.air && dy === 0 && (dx !== 0 || dz !== 0) && this.world.getBlock(bx, by - 1, bz) === B.grass && this.rng() < (wet ? 0.005 : 0.03)) this.ignite(bx, by, bz, f.owner, 4 + this.rng() * 3);
        }
      }
      if (f.t <= 0) {
        this.fires.delete(key);
        this.events.push({ t: 'fire', x: f.x, y: f.y, z: f.z, on: 0 });
        if (f.consume && BLOCKS[this.world.getBlock(f.x, f.y, f.z)]?.flammable) this.breakBlock(f.x, f.y, f.z, this.world.getBlock(f.x, f.y, f.z));
      }
    }
    // fire damages anyone standing in it (checked twice a second)
    if (this.tick % 15 === 7) {
      for (const q of this.players.values()) {
        if (!q.alive || q.vehicle) continue;
        for (let dy = 0; dy < 2; dy++) {
          const f = this.fires.get(`${Math.floor(q.ms.x)},${Math.floor(q.ms.y) + dy},${Math.floor(q.ms.z)}`);
          if (f) { this.damage(q, 6, f.owner, 'fire', false, null, false); break; }
        }
      }
    }
  }

  // ---------------------------------------------------------------- storm, airdrops, weather
  private updateStorm(dt: number): void {
    const tr = this.storm.update(dt);
    if (tr === 'shrink') this.events.push({ t: 'storm', s: 'shrink', stage: this.storm.stage + 1 });
    else if (tr === 'wait') this.events.push({ t: 'storm', s: 'wait', stage: this.storm.stage + 1 });
    if (this.tick % 15 !== 0) return;
    for (const q of this.players.values()) {
      if (!q.alive) continue;
      if (this.storm.outside(q.ms.x, q.ms.z)) {
        if (q.npc) continue;
        this.damage(q, this.storm.dps * 0.5, 0, 'storm', false, null, false);
      }
    }
  }

  private updateWorldEvents(dt: number): void {
    this.airdropTimer -= dt;
    if (this.airdropTimer <= 0) {
      this.airdropTimer = this.cfg.airdropInterval * Math.max(0.15, this.cfg.stormScale) * (0.8 + this.rng() * 0.4);
      this.spawnAirdrop();
    }
    this.weatherTimer -= dt;
    if (this.weatherTimer <= 0) {
      this.weatherTimer = this.cfg.weatherInterval * Math.max(0.2, this.cfg.stormScale) * (0.7 + this.rng() * 0.6);
      const r = this.rng();
      this.setWeather(r < 0.3 ? 'clear' : r < 0.5 ? 'cloudy' : r < 0.72 ? 'rain' : r < 0.88 ? 'fog' : 'storm');
    }
    // NPC convoy guards jump out once their truck is dead
    for (const id of this.convoyIds) {
      const q = this.players.get(id);
      if (q && q.vehicle && q.brain?.threat && q.seat !== 0 && q.seat !== 2) {
        const v = this.vs.list.get(q.vehicle);
        if (v && v.speed < 1.5) this.leaveVehicle(q);
      }
    }
  }

  spawnAirdrop(): void {
    const s = this.storm;
    let x = s.tx, z = s.tz;
    for (let i = 0; i < 12; i++) {
      const a = this.rng() * Math.PI * 2, d = Math.sqrt(this.rng()) * Math.max(10, s.tr * 0.8);
      x = s.tx + Math.cos(a) * d; z = s.tz + Math.sin(a) * d;
      if (this.world.gen.base.natural(x, z).h > WATER_LEVEL + 1) break;
    }
    x = clamp(x, -MAP_HALF + 20, MAP_HALF - 20); z = clamp(z, -MAP_HALF + 20, MAP_HALF - 20);
    const o = this.newObject(OBJ.airdrop, rollCache(this.rng), x, 124, z, '');
    o.title = 'Airdrop';
    this.events.push({ t: 'airdrop', x, z, id: o.id });
    this.events.push({ t: 'notice', msg: 'An airdrop is falling. Look for the red smoke!' });
  }

  setWeather(w: Weather): void {
    this.weather = w;
    const strength = { clear: 2, cloudy: 4, rain: 7, fog: 1.5, storm: 13 }[w];
    const a = this.rng() * Math.PI * 2;
    const s = strength * (0.6 + this.rng() * 0.6);
    this.wind = { x: Math.cos(a) * s, z: Math.sin(a) * s };
    this.weatherIntensity = w === 'clear' ? 0 : w === 'cloudy' ? 0.3 : w === 'rain' ? 0.7 : w === 'fog' ? 0.6 : 1;
    this.fog = w === 'fog' ? 0.85 : w === 'storm' ? 0.45 : w === 'rain' ? 0.3 : w === 'cloudy' ? 0.1 : 0;
    this.events.push({ t: 'weather', w });
  }

  dayTime(): number { return (this.dayStart + this.time / this.cfg.dayLength) % 1; }

  // ---------------------------------------------------------------- snapshots
  private viewer(p: SPlayer): [number, number, number] {
    if (p.alive) return [p.ms.x, p.ms.y, p.ms.z];
    if (p.spectate) { const t = this.players.get(p.spectate); if (t) return [t.ms.x, t.ms.y, t.ms.z]; }
    if (p.ms.mode === 'spectate') return [p.last.cx || p.ms.x, p.last.cy || p.ms.y, p.last.cz || p.ms.z];
    return [p.ms.x, p.ms.y, p.ms.z];
  }

  private sendSnapshots(): void {
    const g = {
      tick: this.tick, time: this.time, phase: PHASES.indexOf(this.phase), alive: this.aliveContestants().length, total: this.contestantsAtStart,
      stormX: this.storm.x, stormZ: this.storm.z, stormR: this.storm.r, stormTX: this.storm.tx, stormTZ: this.storm.tz, stormTR: this.storm.tr,
      stormTimer: Math.max(0, this.storm.timer), stormStage: this.storm.stage, stormShrinking: this.storm.shrinking ? 1 : 0, stormDmg: this.storm.dps,
      weather: WEATHERS.indexOf(this.weather), weatherIntensity: this.weatherIntensity, windX: this.wind.x, windZ: this.wind.z, fog: this.fog, dayTime: this.dayTime(),
    };
    if (this.pendingEdits.length) { this.events.push({ t: 'blocks', e: this.pendingEdits }); this.pendingEdits = []; }
    const netPlayers = new Map<number, NetPlayer>();
    for (const q of this.players.values()) {
      if (!q.alive && q.ms.mode !== 'dead') continue;
      const held = q.held();
      let flags = 0;
      if (q.ms.crouch) flags |= PF.crouch;
      if (q.last.buttons & BTN.aim) flags |= PF.aim;
      if (q.firing) flags |= PF.firing;
      if (q.reload > 0) flags |= PF.reloading;
      if (q.use) flags |= PF.using;
      if (q.bot) flags |= PF.bot;
      if (q.npc) flags |= PF.npc;
      if (q.last.buttons & BTN.sprint) flags |= PF.sprint;
      if (q.ms.onGround) flags |= PF.ground;
      netPlayers.set(q.id, {
        id: q.id, x: q.ms.x, y: q.ms.y, z: q.ms.z, vx: q.ms.vx, vy: q.ms.vy, vz: q.ms.vz, yaw: q.ms.yaw, pitch: q.ms.pitch,
        mode: MOVE_MODES.indexOf(q.ms.mode), flags, held: held ? ITEM_INDEX[held.item]! : -1, vehicle: q.vehicle, seat: q.seat,
        vest: q.inv.vest ? Number(q.inv.vest.item.slice(-1)) : 0, helmet: q.inv.helmet ? Number(q.inv.helmet.item.slice(-1)) : 0, health: Math.max(0, Math.round(q.health)),
      });
    }
    const netVehicles: NetVehicle[] = [];
    for (const v of this.vs.list.values()) {
      let flags = 0;
      if (v.destroyed) flags |= VF.destroyed;
      if (v.smoking) flags |= VF.smoking;
      if (v.burning) flags |= VF.burning;
      flags |= (v.tyres & 15) << 3;
      netVehicles.push({
        id: v.id, type: VEHICLE_INDEX[v.type], x: v.pose.x, y: v.pose.y, z: v.pose.z, qx: v.pose.qx, qy: v.pose.qy, qz: v.pose.qz, qw: v.pose.qw,
        vx: v.vel.x, vy: v.vel.y, vz: v.vel.z, steer: v.steer / (v.def.steerAngle || 1), hull: Math.max(0, Math.round(v.hull)), fuel: v.fuel / v.def.fuelCapacity, flags, seats: v.seats, rpm: v.rpm,
      });
    }
    const objs = [...this.objects.values()];
    for (const p of this.players.values()) {
      if (!p.conn) continue;
      const [vx, vy, vz] = this.viewer(p);
      const players: NetPlayer[] = [];
      for (const np of netPlayers.values()) if (np.id !== p.id && Math.hypot(np.x - vx, np.z - vz) < 700) players.push(np);
      const vehicles = netVehicles.filter((v) => Math.hypot(v.x - vx, v.z - vz) < 600);
      const objects: NetObject[] = [];
      for (const o of objs) {
        const d = Math.hypot(o.x - vx, o.z - vz);
        const lim = o.kind === OBJ.loot ? 90 : o.kind === OBJ.airdrop ? 5000 : 350;
        if (d > lim || Math.abs(o.y - vy) > 80 && o.kind === OBJ.loot) continue;
        const s = o.stacks[0];
        objects.push({ id: o.id, kind: o.kind, item: o.kind === OBJ.loot && s ? ITEM_INDEX[s.item]! : o.item ? ITEM_INDEX[o.item] ?? -1 : -1, count: o.kind === OBJ.loot && s ? s.count : o.stacks.length, x: o.x, y: o.y, z: o.z, extra: o.extra });
      }
      for (const f of this.fires.values()) if (Math.hypot(f.x - vx, f.z - vz) < 200) objects.push({ id: 0x40000000 + (((f.x & 0x7ff) << 18 | (f.y & 0x7f) << 11 | (f.z & 0x7ff)) >>> 0) % 0x3fffffff, kind: OBJ.fire, item: -1, count: 0, x: f.x + 0.5, y: f.y, z: f.z + 0.5, extra: 0 });
      const evs: GameEvent[] = [];
      for (const e of this.events) {
        if (typeof e.x === 'number' && e.t !== 'kill' && e.t !== 'airdrop' && e.t !== 'blocks' && e.t !== 'break' && e.t !== 'death') {
          if (Math.hypot((e.x as number) - vx, (e.z as number) - vz) > 650) continue;
        }
        evs.push(e);
      }
      evs.push(...p.personal);
      const held = p.held();
      const self = {
        seq: p.lastSeq, x: p.ms.x, y: p.ms.y, z: p.ms.z, vx: p.ms.vx, vy: p.ms.vy, vz: p.ms.vz, yaw: p.ms.yaw, pitch: p.ms.pitch, mode: MOVE_MODES.indexOf(p.ms.mode), onGround: p.ms.onGround, crouch: p.ms.crouch,
        stamina: p.ms.stamina, staminaDelay: p.ms.staminaDelay, breath: p.ms.breath, dist: p.ms.dist, health: p.health,
        vestDur: Math.round(p.inv.vest?.dur ?? 0), helmetDur: Math.round(p.inv.helmet?.dur ?? 0), boost: p.boost, flash: p.flash,
        useItem: p.use ? ITEM_INDEX[p.use.item]! : -1, useProg: p.use ? p.use.t / p.use.total : p.reload > 0 ? 1 - p.reload / p.reloadTotal : 0, reloadProg: p.reload > 0 ? 1 - p.reload / p.reloadTotal : 0,
        slot: p.slot, ammo: held?.ammo ?? 0, invVersion: p.invVersion, spectate: p.spectate, kills: p.kills, xp: p.xp.map((x) => Math.min(65535, Math.round(x))),
      };
      if (p.invDirty) { p.invVersion++; self.invVersion = p.invVersion; p.conn.sendJson({ t: 'inv', inv: p.inv, version: p.invVersion }); }
      p.conn.sendBin(encodeSnapshot({ g, self, players, vehicles, objects, events: evs }));
    }
    this.onEvents?.(this.events);
    for (const p of this.players.values()) { p.personal = []; p.invDirty = false; }
    this.events = [];
  }
}

export { TRAIT_THRESHOLDS, ITEMS };
