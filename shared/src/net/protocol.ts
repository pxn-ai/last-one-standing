import { Reader, Writer } from './codec';
import type { Inventory, InvLoc } from '../sim/inventory';

export const MSG_INPUT = 1;
export const MSG_SNAPSHOT = 2;

// ---- input
export const BTN = {
  jump: 1, sprint: 2, crouch: 4, fire: 8, aim: 16, reload: 32, interact: 64, use: 128, melee: 256, light: 512,
} as const;

export interface InputFrame {
  seq: number;
  dt: number;
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  buttons: number;
  slot: number;
  /** spectator free-cam position (for interest management) */
  cx: number; cy: number; cz: number;
}

export function encodeInput(f: InputFrame): ArrayBuffer {
  const w = new Writer();
  w.u8(MSG_INPUT);
  w.u32(f.seq);
  w.u16(Math.round(f.dt * 10000));
  w.i8(f.mx * 127);
  w.i8(f.mz * 127);
  w.f32(f.yaw);
  w.f32(f.pitch);
  w.u16(f.buttons);
  w.u8(f.slot);
  w.f32(f.cx); w.f32(f.cy); w.f32(f.cz);
  return w.finish();
}
export function decodeInput(buf: ArrayBuffer): InputFrame {
  const r = new Reader(buf);
  r.u8();
  return {
    seq: r.u32(), dt: r.u16() / 10000, mx: r.i8() / 127, mz: r.i8() / 127, yaw: r.f32(), pitch: r.f32(), buttons: r.u16(), slot: r.u8(),
    cx: r.f32(), cy: r.f32(), cz: r.f32(),
  };
}

// ---- snapshot
export const PF = {
  crouch: 1, aim: 2, firing: 4, reloading: 8, using: 16, bot: 32, npc: 64, sprint: 128, light: 256, flashed: 512, ground: 1024,
} as const;

export interface NetPlayer {
  id: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  mode: number;
  flags: number;
  held: number; // item index or -1
  vehicle: number;
  seat: number;
  vest: number; // tier 0..3
  helmet: number;
  health: number;
}

export const VF = { destroyed: 1, smoking: 2, burning: 4, tire0: 8, tire1: 16, tire2: 32, tire3: 64, engine: 128 } as const;
export interface NetVehicle {
  id: number;
  type: number;
  x: number; y: number; z: number;
  qx: number; qy: number; qz: number; qw: number;
  vx: number; vy: number; vz: number;
  steer: number;
  hull: number;
  fuel: number; // 0..1
  flags: number;
  seats: number[];
  rpm: number; // 0..1 engine load for audio
}

export const OBJ = { loot: 0, deathcrate: 1, airdrop: 2, grenade: 3, rocket: 4, smoke: 5, fire: 6 } as const;
export interface NetObject {
  id: number;
  kind: number;
  item: number;
  count: number;
  x: number; y: number; z: number;
  extra: number;
}

export interface NetSelf {
  seq: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  mode: number;
  onGround: boolean;
  crouch: boolean;
  stamina: number;
  staminaDelay: number;
  breath: number;
  dist: number;
  health: number;
  vestDur: number;
  helmetDur: number;
  boost: number;
  flash: number;
  useItem: number;
  useProg: number;
  reloadProg: number;
  slot: number;
  ammo: number;
  invVersion: number;
  spectate: number;
  kills: number;
  xp: number[];
}

export interface NetGlobal {
  tick: number;
  time: number;
  phase: number;
  alive: number;
  total: number;
  stormX: number; stormZ: number; stormR: number;
  stormTX: number; stormTZ: number; stormTR: number;
  stormTimer: number; stormStage: number; stormShrinking: number; stormDmg: number;
  weather: number; weatherIntensity: number; windX: number; windZ: number; fog: number;
  dayTime: number;
}

export interface Snapshot {
  g: NetGlobal;
  self: NetSelf;
  players: NetPlayer[];
  vehicles: NetVehicle[];
  objects: NetObject[];
  events: GameEvent[];
}

export type GameEvent = { t: string; [k: string]: unknown };

export function encodeSnapshot(s: Snapshot): ArrayBuffer {
  const w = new Writer();
  w.u8(MSG_SNAPSHOT);
  const g = s.g;
  w.u32(g.tick); w.f32(g.time); w.u8(g.phase); w.u8(g.alive); w.u8(g.total);
  w.f32(g.stormX); w.f32(g.stormZ); w.f32(g.stormR); w.f32(g.stormTX); w.f32(g.stormTZ); w.f32(g.stormTR);
  w.f32(g.stormTimer); w.u8(g.stormStage); w.u8(g.stormShrinking); w.f32(g.stormDmg);
  w.u8(g.weather); w.f32(g.weatherIntensity); w.f32(g.windX); w.f32(g.windZ); w.f32(g.fog); w.f32(g.dayTime);
  const m = s.self;
  w.u32(m.seq); w.f32(m.x); w.f32(m.y); w.f32(m.z); w.f32(m.vx); w.f32(m.vy); w.f32(m.vz); w.f32(m.yaw); w.f32(m.pitch);
  w.u8(m.mode); w.u8((m.onGround ? 1 : 0) | (m.crouch ? 2 : 0)); w.f32(m.stamina); w.f32(m.staminaDelay); w.f32(m.breath); w.f32(m.dist);
  w.f32(m.health); w.u16(m.vestDur); w.u16(m.helmetDur); w.f32(m.boost); w.f32(m.flash); w.i16(m.useItem); w.f32(m.useProg); w.f32(m.reloadProg);
  w.u8(m.slot); w.u16(m.ammo); w.u16(m.invVersion); w.u16(m.spectate); w.u16(m.kills);
  for (let i = 0; i < 5; i++) w.u16(m.xp[i] ?? 0);
  w.u16(s.players.length);
  for (const p of s.players) {
    w.u16(p.id); w.f32(p.x); w.f32(p.y); w.f32(p.z);
    w.i16(p.vx * 100); w.i16(p.vy * 100); w.i16(p.vz * 100);
    w.i16(p.yaw * 10000 / Math.PI); w.i16(p.pitch * 10000);
    w.u8(p.mode); w.u16(p.flags); w.i16(p.held); w.u16(p.vehicle); w.u8(p.seat); w.u8(p.vest | (p.helmet << 4)); w.u8(p.health);
  }
  w.u16(s.vehicles.length);
  for (const v of s.vehicles) {
    w.u16(v.id); w.u8(v.type); w.f32(v.x); w.f32(v.y); w.f32(v.z);
    w.i16(v.qx * 32767); w.i16(v.qy * 32767); w.i16(v.qz * 32767); w.i16(v.qw * 32767);
    w.i16(v.vx * 100); w.i16(v.vy * 100); w.i16(v.vz * 100);
    w.i8(v.steer * 127); w.u16(v.hull); w.u8(v.fuel * 255); w.u8(v.flags); w.u8(v.rpm * 255);
    w.u8(v.seats.length);
    for (const st of v.seats) w.u16(st);
  }
  w.u16(s.objects.length);
  for (const o of s.objects) { w.u32(o.id); w.u8(o.kind); w.i16(o.item); w.u16(o.count); w.f32(o.x); w.f32(o.y); w.f32(o.z); w.u8(o.extra); }
  w.str(s.events.length ? JSON.stringify(s.events) : '');
  return w.finish();
}

export function decodeSnapshot(buf: ArrayBuffer): Snapshot {
  const r = new Reader(buf);
  r.u8();
  const g: NetGlobal = {
    tick: r.u32(), time: r.f32(), phase: r.u8(), alive: r.u8(), total: r.u8(),
    stormX: r.f32(), stormZ: r.f32(), stormR: r.f32(), stormTX: r.f32(), stormTZ: r.f32(), stormTR: r.f32(),
    stormTimer: r.f32(), stormStage: r.u8(), stormShrinking: r.u8(), stormDmg: r.f32(),
    weather: r.u8(), weatherIntensity: r.f32(), windX: r.f32(), windZ: r.f32(), fog: r.f32(), dayTime: r.f32(),
  };
  const self: NetSelf = {
    seq: r.u32(), x: r.f32(), y: r.f32(), z: r.f32(), vx: r.f32(), vy: r.f32(), vz: r.f32(), yaw: r.f32(), pitch: r.f32(),
    mode: r.u8(), onGround: false, crouch: false, stamina: 0, staminaDelay: 0, breath: 0, dist: 0, health: 0, vestDur: 0, helmetDur: 0,
    boost: 0, flash: 0, useItem: -1, useProg: 0, reloadProg: 0, slot: 0, ammo: 0, invVersion: 0, spectate: 0, kills: 0, xp: [],
  };
  const fl = r.u8();
  self.onGround = (fl & 1) !== 0; self.crouch = (fl & 2) !== 0;
  self.stamina = r.f32(); self.staminaDelay = r.f32(); self.breath = r.f32(); self.dist = r.f32();
  self.health = r.f32(); self.vestDur = r.u16(); self.helmetDur = r.u16(); self.boost = r.f32(); self.flash = r.f32(); self.useItem = r.i16(); self.useProg = r.f32(); self.reloadProg = r.f32();
  self.slot = r.u8(); self.ammo = r.u16(); self.invVersion = r.u16(); self.spectate = r.u16(); self.kills = r.u16();
  for (let i = 0; i < 5; i++) self.xp.push(r.u16());
  const players: NetPlayer[] = [];
  for (let n = r.u16(); n > 0; n--) {
    const p: NetPlayer = {
      id: r.u16(), x: r.f32(), y: r.f32(), z: r.f32(), vx: r.i16() / 100, vy: r.i16() / 100, vz: r.i16() / 100,
      yaw: (r.i16() * Math.PI) / 10000, pitch: r.i16() / 10000, mode: r.u8(), flags: r.u16(), held: r.i16(), vehicle: r.u16(), seat: r.u8(), vest: 0, helmet: 0, health: 0,
    };
    const arm = r.u8();
    p.vest = arm & 15; p.helmet = arm >> 4; p.health = r.u8();
    players.push(p);
  }
  const vehicles: NetVehicle[] = [];
  for (let n = r.u16(); n > 0; n--) {
    const v: NetVehicle = {
      id: r.u16(), type: r.u8(), x: r.f32(), y: r.f32(), z: r.f32(), qx: r.i16() / 32767, qy: r.i16() / 32767, qz: r.i16() / 32767, qw: r.i16() / 32767,
      vx: r.i16() / 100, vy: r.i16() / 100, vz: r.i16() / 100, steer: r.i8() / 127, hull: r.u16(), fuel: r.u8() / 255, flags: r.u8(), rpm: r.u8() / 255, seats: [],
    };
    for (let k = r.u8(); k > 0; k--) v.seats.push(r.u16());
    vehicles.push(v);
  }
  const objects: NetObject[] = [];
  for (let n = r.u16(); n > 0; n--) objects.push({ id: r.u32(), kind: r.u8(), item: r.i16(), count: r.u16(), x: r.f32(), y: r.f32(), z: r.f32(), extra: r.u8() });
  const ev = r.str();
  return { g, self, players, vehicles, objects, events: ev ? JSON.parse(ev) : [] };
}

// ---- JSON messages
export type Phase = 'lobby' | 'countdown' | 'playing' | 'ended';
export const PHASES: Phase[] = ['lobby', 'countdown', 'playing', 'ended'];
export const WEATHERS = ['clear', 'cloudy', 'rain', 'fog', 'storm'] as const;
export type Weather = (typeof WEATHERS)[number];
export const TRAITS = ['stamina', 'handling', 'engineering', 'medicine', 'stealth'] as const;
export type Trait = (typeof TRAITS)[number];
export const TRAIT_NAMES: Record<Trait, string> = { stamina: 'Stamina', handling: 'Weapon Handling', engineering: 'Engineering/Repair', medicine: 'Field Medicine', stealth: 'Stealth' };
export const TRAIT_THRESHOLDS = [0, 80, 220, 450, 800];
export const traitLevel = (xp: number) => { let l = 1; for (let i = 1; i < TRAIT_THRESHOLDS.length; i++) if (xp >= TRAIT_THRESHOLDS[i]!) l = i + 1; return l; };

export interface LobbyPlayer { id: number; name: string; bot: boolean; ready: boolean }
export interface PlayerStats { id: number; name: string; bot: boolean; place: number; kills: number; damage: number; survival: number; distance: number; headshots: number; levels: number[] }

export type ServerMessage =
  | { t: 'welcome'; id: number; seed: number; phase: Phase; config: MatchConfigWire }
  | { t: 'lobby'; players: LobbyPlayer[]; host: number; countdown: number; phase: Phase; seed: number }
  | { t: 'start'; seed: number; edits: number[] }
  | { t: 'inv'; inv: Inventory; version: number }
  | { t: 'roster'; players: { id: number; name: string; bot: boolean; npc: boolean }[] }
  | { t: 'end'; winner: number; winnerName: string; stats: PlayerStats[] }
  | { t: 'container'; id: number; items: import('../sim/inventory').ItemStack[]; title: string }
  | { t: 'notice'; msg: string };

export interface MatchConfigWire { dayLength: number; stormScale: number; maxPlayers: number; minPlayers: number }

export type InvAction =
  | { a: 'move'; from: InvLoc; to: InvLoc }
  | { a: 'drop'; from: InvLoc }
  | { a: 'use'; from: InvLoc }
  | { a: 'take'; id: number; idx: number };

export type QuickAction = 'heal' | 'adrenaline' | 'tool' | 'barricade';

export type ClientMessage =
  | { t: 'join'; name: string; autopilot?: boolean }
  | { t: 'cmd'; c: 'start' | 'addBot' | 'removeBot' | 'rematch' | 'autopilot' | 'specNext' | 'specPrev' | 'specFree' | 'leaveVehicle' | 'seat'; n?: number }
  | { t: 'inv'; act: InvAction }
  | { t: 'quick'; a: QuickAction }
  | { t: 'interact'; kind: 'loot' | 'vehicle' | 'container'; id: number }
  | { t: 'closeContainer' };
