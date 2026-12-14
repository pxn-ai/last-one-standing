import * as THREE from 'three';
import {
  BLOCKS, BTN, CALIBERS, initPhysics, carryLimit, carryWeight, clamp, headUnderwater, ITEM, ITEMS, itemDef, lerp, MAP_HALF,
  maxStamina, MOVE_MODES, NET, newMoveState, OBJ, PF, PHASES, PLAYER, RARITY_COLOR, simulateMove, tileIndex, TRAIT_NAMES, TRAITS,
  traitLevel, VEHICLE_TYPES, VEHICLES, VF, weaponMods, WEATHERS,
  type GameEvent, type InputFrame, type Inventory, type ItemStack, type MatchConfig, type MoveMode, type MoveState,
  type NetObject, type NetPlayer, type NetSelf, type NetVehicle, type PlayerStats, type ServerMessage, type Snapshot,
} from '@los/shared';
import { buildAtlas, TILE_COLORS } from '../gfx/atlas';
import { Effects } from '../gfx/effects';
import { Environment } from '../gfx/environment';
import { env } from '../gfx/materials';
import {
  animateCharacter, crateGeometry, createCharacter, createVehicle, grenadeGeometry, lootGeometry, MODEL_MAT, parachuteGeometry,
  playerColors, rocketGeometry, setArmor, setHeld, weaponGeometry, type CharacterRig, type VehicleModel,
} from '../gfx/models';
import { AudioEngine } from '../audio/audio';
import { LocalTransport, WsTransport, type Transport, type TransportHandlers } from '../net/transport';
import { ChunkManager } from '../world/ChunkManager';
import { Hud, reserveFor, type HudData } from '../ui/hud';
import { InventoryUI, type ContainerView, type GroundEntry } from '../ui/inventory';
import { MapView } from '../ui/map';
import { Screens, type Settings } from '../ui/screens';
import { h, show } from '../ui/dom';
import { Input, type Action } from './input';

const TICK = 1 / NET.tickRate;
const INTERP_DELAY = 0.1;
const MAX_FRAMES = 40;

interface Frame {
  time: number;
  s: Snapshot;
  players: Map<number, NetPlayer>;
  vehicles: Map<number, NetVehicle>;
  objects: Map<number, NetObject>;
}

interface PlayerView { rig: CharacterRig; seen: number; px: number; pz: number; speed: number; held: number }
interface VehicleView { model: VehicleModel; type: number; seen: number; dark: boolean; fxTimer: number; heli: boolean }
interface ObjectView { obj: THREE.Object3D; kind: number; seen: number; chute: THREE.Object3D | null; fxTimer: number; lx: number; ly: number; lz: number }

const DARK_MAT = new THREE.MeshLambertMaterial({ vertexColors: true, color: 0x2a2a2a });
const rarityMats = new Map<string, THREE.Material>();
function rarityMat(color: string): THREE.Material {
  let m = rarityMats.get(color);
  if (!m) { m = new THREE.MeshLambertMaterial({ vertexColors: true, color, emissive: new THREE.Color(color).multiplyScalar(0.25) }); rarityMats.set(color, m); }
  return m;
}
const BEAM_GEO = new THREE.BoxGeometry(0.05, 1.8, 0.05).translate(0, 0.9, 0);
const beamMats = new Map<string, THREE.Material>();
function beamMat(color: string): THREE.Material {
  let m = beamMats.get(color);
  if (!m) { m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, depthWrite: false }); beamMats.set(color, m); }
  return m;
}

const CAUSE_NAMES: Record<string, string> = {
  fall: 'fell to their death', drown: 'drowned', storm: 'was lost in the storm', fire: 'burned', explosion: 'blew up', crash: 'crashed', vehicle: 'was run over',
};
const SELF_CAUSE: Record<string, string> = {
  fall: 'fell to your death', drown: 'drowned', storm: 'were lost in the storm', fire: 'burned', explosion: 'blew up', crash: 'crashed', vehicle: 'were run over',
};
const CAUSE_TAGS: Record<string, string> = { fall: 'fall', drown: 'drowned', storm: 'storm', fire: 'fire', explosion: 'explosion', crash: 'crash', vehicle: 'roadkill' };
const THROW_KIND: Record<string, number> = { frag: 0, smoke: 1, flash: 2, molotov: 3 };

const angleLerp = (a: number, b: number, t: number) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};
const fwd = (yaw: number, pitch: number, out = new THREE.Vector3()) => out.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));

/** seated rigs: legs swing forward, so the feet origin drops until the hips sit on the seat */
const SEATED_DROP = 1.42;
const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpQ2 = new THREE.Quaternion();

export interface SoloOptions { bots: number; quick: boolean; seed?: number; autopilot?: boolean; cfg?: Partial<MatchConfig> }

/**
 * The client: owns the renderer, the world view, prediction, interpolation and every overlay.
 * It talks to an authoritative match through a Transport (WebSocket or in-tab solo match).
 */
export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private vmScene = new THREE.Scene();
  private vmCamera: THREE.PerspectiveCamera;
  private vmMesh = new THREE.Mesh(new THREE.BufferGeometry(), MODEL_MAT);
  private vmIdx = -2;
  private vmKick = 0;
  private vmBob = 0;
  readonly env = new Environment();
  readonly input: Input;
  readonly audio = new AudioEngine();
  readonly hud: Hud;
  readonly inventoryUI: InventoryUI;
  readonly mapView: MapView;
  readonly screens: Screens;
  private clickToPlay: HTMLElement;
  private flashlight = new THREE.SpotLight(0xfff2d0, 0, 45, 0.42, 0.5, 1.2);

  transport: Transport | null = null;
  chunks: ChunkManager | null = null;
  effects: Effects | null = null;
  private entities = new THREE.Group();

  myId = 0;
  seed = 0;
  phase = 'lobby';
  private online = false;
  private host = 0;
  private lastCount = -1;
  names = new Map<number, { name: string; bot: boolean; npc: boolean }>();
  inv: Inventory | null = null;
  private frames: Frame[] = [];
  latest: Frame | null = null;
  private clockOffset = 0;
  private clockInit = false;

  // prediction
  pred: MoveState = newMoveState(0, 0, 0);
  private predicting = false;
  private pending: InputFrame[] = [];
  private seq = 0;
  private acc = 0;
  private smooth = new THREE.Vector3();

  yaw = 0;
  pitch = 0;
  slot = 0;
  thirdPerson = false;
  autopilot = false;
  /** host starts the match as soon as the lobby arrives (solo play, automated tests) */
  autoStart = false;
  private light = false;
  private loading = false;
  private loadStart = 0;
  inGame = false;
  private expectUnlock = false;
  private paused = false;
  private container: ContainerView | null = null;
  private players = new Map<number, PlayerView>();
  private vehicles = new Map<number, VehicleView>();
  private objects = new Map<number, ObjectView>();
  private selfRig: CharacterRig;
  private freeCam = new THREE.Vector3();
  private freeCamInit = false;
  private shake = 0;
  private recoilPitch = 0;
  private recoilYaw = 0;
  private deathAt: THREE.Vector3 | null = null;
  private endTimer = -1;
  private endMsg: { stats: PlayerStats[]; winner: string } | null = null;
  private target: { kind: 'loot' | 'vehicle' | 'container'; id: number; label: string } | null = null;
  private prevLmb = false; private prevRmb = false; private prevSpace = false;
  private fps = 60;
  private lastTime = performance.now();
  private renderPos = new THREE.Vector3();
  private selfMode: MoveMode = 'walk';
  private selfVehicle = 0;
  private selfSeat = 0;
  private wasAlive = false;
  /** test hooks */
  readonly stats = { snapshots: 0, frames: 0, errors: 0 };

  constructor(readonly canvas: HTMLCanvasElement, readonly ui: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.camera = new THREE.PerspectiveCamera(75, 1, 0.08, 2000);
    this.camera.rotation.order = 'YXZ';
    this.vmCamera = new THREE.PerspectiveCamera(60, 1, 0.01, 10);
    env.uAtlas.value = buildAtlas();
    this.scene.add(this.env.group, this.entities, this.camera);
    this.scene.fog = this.env.fog;
    this.camera.add(this.flashlight, this.flashlight.target);
    this.flashlight.position.set(0.3, -0.2, 0);
    this.flashlight.target.position.set(0, 0, -10);
    this.vmScene.add(new THREE.HemisphereLight(0xdde8ff, 0x55493a, 1.4), this.vmMesh);
    const vmSun = new THREE.DirectionalLight(0xffffff, 1.2); vmSun.position.set(1, 2, 1); this.vmScene.add(vmSun);
    this.selfRig = createCharacter(1, false);
    this.selfRig.root.visible = false;
    this.entities.add(this.selfRig.root);

    this.input = new Input(canvas);
    this.hud = new Hud(ui);
    this.hud.setVisible(false);
    this.inventoryUI = new InventoryUI(ui);
    this.mapView = new MapView(ui);
    this.screens = new Screens(ui);
    this.clickToPlay = h('div', 'screen', ui);
    this.clickToPlay.innerHTML = '<div class="menu"><div class="title" style="font-size:34px">Click to play</div><div class="hint">Your mouse is captured while you play. Press Esc to pause.</div></div>';
    this.clickToPlay.style.cursor = 'pointer';
    this.clickToPlay.style.pointerEvents = 'auto';
    show(this.clickToPlay, false);
    this.clickToPlay.addEventListener('click', () => { this.audio.unlock(); this.input.lock(); });
    canvas.addEventListener('click', () => { this.audio.unlock(); if (this.inGame && !this.anyPanel()) this.input.lock(); });

    this.input.onAction = (a) => this.onAction(a);
    this.input.onUnlock = () => {
      if (this.expectUnlock) { this.expectUnlock = false; return; }
      if (this.inGame && !this.anyPanel() && !this.loading) this.openPause();
    };
    this.inventoryUI.send = (act) => this.transport?.send({ t: 'inv', act });
    this.inventoryUI.onClose = () => {
      if (this.container) { this.transport?.send({ t: 'closeContainer' }); this.container = null; }
      if (this.inGame) this.input.lock();
    };
    this.env.onThunder = (d) => this.audio.thunder(d);
    this.applySettings(this.screens.settings);
    window.addEventListener('resize', () => this.resize());
    this.resize();
    requestAnimationFrame((t) => this.loop(t));
  }

  // ------------------------------------------------------------------ session lifecycle
  private handlers(): TransportHandlers {
    return {
      onMessage: (m) => this.onMessage(m),
      onSnapshot: (s) => this.onSnapshot(s),
      onClose: (reason) => { if (this.transport) { this.leave(); this.screens.mainMenu(reason); } },
    };
  }

  async startSolo(name: string, o: SoloOptions): Promise<void> {
    this.screens.connecting('Building the island…');
    this.online = false;
    this.autoStart = true;
    this.autopilot = !!o.autopilot;
    const cfg: Partial<MatchConfig> = {
      fillBots: o.bots + 1, stormScale: o.quick ? 0.35 : 1, countdown: 3, autoRematch: 0,
      seed: o.seed ?? ((Math.random() * 0xffffff) | 0), ...o.cfg,
    };
    this.transport = await LocalTransport.create(name, cfg, this.handlers(), this.autopilot);
    this.tryAutoStart();
  }

  /** Host-only: start the match as soon as we know we're the host and have a transport. */
  private tryAutoStart(): void {
    if (!this.autoStart || !this.transport || this.myId === 0) return;
    if (this.phase !== 'lobby' || this.host !== this.myId) return;
    this.autoStart = false;
    this.transport.send({ t: 'cmd', c: 'start' });
  }

  async startOnline(url: string, name: string, autopilot = false): Promise<void> {
    this.screens.connecting(`Connecting to ${url}…`);
    this.online = true;
    this.autopilot = autopilot;
    await initPhysics(); // debris and effects use Rapier even when the server runs the match
    this.transport = await WsTransport.connect(url, name, this.handlers(), autopilot);
    this.tryAutoStart();
  }

  leave(): void {
    const t = this.transport;
    this.transport = null;
    t?.close();
    this.teardownWorld();
    this.inGame = false;
    this.phase = 'lobby';
    this.hud.setVisible(false);
    this.inventoryUI.toggle(false);
    this.mapView.toggle(false);
    show(this.clickToPlay, false);
    this.expectUnlock = true;
    this.input.unlock();
    this.audio.stopAll();
    this.names.clear();
  }

  private teardownWorld(): void {
    for (const p of this.players.values()) this.entities.remove(p.rig.root);
    for (const v of this.vehicles.values()) this.entities.remove(v.model.root);
    for (const o of this.objects.values()) this.entities.remove(o.obj);
    this.players.clear(); this.vehicles.clear(); this.objects.clear();
    if (this.chunks) { this.scene.remove(this.chunks.group); this.chunks.dispose(); this.chunks = null; }
    if (this.effects) { this.scene.remove(this.effects.group); this.effects.dispose(); this.effects = null; }
    this.frames = []; this.latest = null; this.clockInit = false;
    this.pending = []; this.predicting = false;
    this.selfRig.root.visible = false;
    this.hud.clearFeed();
  }

  applySettings(s: Settings): void {
    this.input.sensitivity = 0.0022 * s.sensitivity;
    this.input.invertY = s.invertY;
    this.audio.setVolume(s.volume);
    if (this.chunks) this.chunks.renderDistance = s.viewDistance;
    this.resize();
  }

  private anyPanel(): boolean { return this.inventoryUI.open || this.mapView.open || this.paused || this.screens.isOpen; }

  private openPause(): void {
    this.paused = true;
    this.screens.pause();
  }
  resume(): void {
    this.paused = false;
    this.screens.close();
    if (this.inGame) this.input.lock();
  }

  // ------------------------------------------------------------------ messages
  private onMessage(m: ServerMessage): void {
    switch (m.t) {
      case 'welcome':
        this.myId = m.id; this.seed = m.seed; this.phase = m.phase;
        break;
      case 'lobby': {
        this.host = m.host; this.seed = m.seed;
        if (!this.inGame) {
          this.phase = m.phase;
          this.tryAutoStart();
          if (!this.paused && (m.phase === 'lobby' || m.phase === 'countdown')) this.screens.lobby(m.players, m.host, this.myId, m.phase, m.countdown, this.online);
          const c = Math.ceil(m.countdown);
          if (m.phase === 'countdown' && c !== this.lastCount) { this.lastCount = c; this.audio.uiSound('count'); }
        }
        break;
      }
      case 'start': this.beginMatch(m.seed, m.edits); break;
      case 'inv': this.inv = m.inv; break;
      case 'roster': this.names.clear(); for (const p of m.players) this.names.set(p.id, { name: p.name, bot: p.bot, npc: p.npc }); break;
      case 'end': {
        this.phase = 'ended';
        this.endMsg = { stats: m.stats, winner: m.winnerName };
        this.endTimer = 2.5;
        const won = m.winner === this.myId;
        this.audio.uiSound(won ? 'win' : 'lose');
        this.hud.showNotice(won ? 'Winner! You are the last one standing' : `${m.winnerName} wins the match`, 3);
        break;
      }
      case 'container':
        this.container = { id: m.id, title: m.title, items: m.items };
        if (!this.inventoryUI.open) this.toggleInventory(true);
        break;
      case 'notice': this.hud.showNotice(m.msg); break;
      default: break;
    }
  }

  private beginMatch(seed: number, edits: number[]): void {
    this.teardownWorld();
    this.seed = seed;
    this.phase = 'playing';
    this.chunks = new ChunkManager(seed, edits);
    this.chunks.renderDistance = this.screens.settings.viewDistance;
    this.scene.add(this.chunks.group);
    this.effects = new Effects(this.chunks.world);
    this.scene.add(this.effects.group);
    this.resize();
    this.mapView.setSeed(seed);
    this.hud.setSeed(seed);
    this.inGame = true;
    this.loading = true;
    this.loadStart = performance.now();
    this.paused = false;
    this.endTimer = -1;
    this.endMsg = null;
    this.deathAt = null;
    this.freeCamInit = false;
    this.wasAlive = false;
    this.lastCount = -1;
    this.screens.loading(0, 'Generating terrain…');
    this.audio.uiSound('go');
  }

  // ------------------------------------------------------------------ snapshots
  private onSnapshot(s: Snapshot): void {
    this.stats.snapshots++;
    const now = performance.now() / 1000;
    if (this.latest && s.g.time < this.latest.time - 1) { this.frames = []; this.clockInit = false; }
    const f: Frame = {
      time: s.g.time, s,
      players: new Map(s.players.map((p) => [p.id, p])),
      vehicles: new Map(s.vehicles.map((v) => [v.id, v])),
      objects: new Map(s.objects.map((o) => [o.id, o])),
    };
    this.frames.push(f);
    if (this.frames.length > MAX_FRAMES) this.frames.shift();
    this.latest = f;
    const off = s.g.time - now;
    if (!this.clockInit || Math.abs(off - this.clockOffset) > 1) { this.clockOffset = off; this.clockInit = true; } else this.clockOffset += (off - this.clockOffset) * 0.05;
    const ph = PHASES[s.g.phase] ?? 'playing';
    if (this.inGame && ph !== 'ended') this.phase = ph;

    const self = s.self;
    const mode = MOVE_MODES[self.mode] ?? 'walk';
    this.selfMode = mode;
    if (this.autopilot || mode === 'vehicle' || mode === 'dead' || mode === 'spectate') { this.yaw = self.yaw; this.pitch = self.pitch; }
    if (this.autopilot) this.slot = self.slot;
    this.reconcile(self, mode);
    for (const e of s.events) {
      try { this.onEvent(e); } catch (err) { this.stats.errors++; console.error('event', e.t, err); }
    }
  }

  private canPredict(mode: MoveMode): boolean {
    return !this.autopilot && (mode === 'walk' || mode === 'swim' || mode === 'glide') && !!this.chunks && this.phase === 'playing'
      && this.chunks.world.isLoaded(this.pred.x, this.pred.z) && !this.loading;
  }

  private reconcile(self: NetSelf, mode: MoveMode): void {
    const p = this.pred;
    const oldX = p.x, oldY = p.y, oldZ = p.z;
    const was = this.predicting;
    Object.assign(p, {
      x: self.x, y: self.y, z: self.z, vx: self.vx, vy: self.vy, vz: self.vz, mode, onGround: self.onGround, crouch: self.crouch,
      stamina: self.stamina, staminaDelay: self.staminaDelay, breath: self.breath, dist: self.dist,
    });
    this.predicting = this.canPredict(mode);
    this.pending = this.pending.filter((f) => f.seq > self.seq);
    if (!this.predicting) { this.pending = []; this.smooth.set(0, 0, 0); return; }
    for (const f of this.pending) this.simulate(f);
    if (was) {
      this.smooth.x += oldX - p.x; this.smooth.y += oldY - p.y; this.smooth.z += oldZ - p.z;
      if (this.smooth.length() > 3) this.smooth.set(0, 0, 0);
    }
  }

  private moveMods() {
    const inv = this.inv;
    const s = this.latest?.s;
    const w = s ? WEATHERS[s.g.weather] : 'clear';
    return {
      carryKg: inv ? carryWeight(inv) : 0, carryLimit: inv ? carryLimit(inv) : PLAYER.baseCarryKg,
      staminaLevel: traitLevel(s?.self.xp[0] ?? 0), stealthLevel: traitLevel(s?.self.xp[4] ?? 0), boost: s?.self.boost ?? 0,
      traction: w === 'rain' ? 0.82 : w === 'storm' ? 0.7 : 1,
    };
  }

  private simulate(f: InputFrame): void {
    if (!this.chunks) return;
    const using = (this.latest?.s.self.useItem ?? -1) >= 0;
    simulateMove(this.chunks.world, this.pred, {
      mx: f.mx, mz: f.mz, yaw: f.yaw, pitch: f.pitch, jump: !!(f.buttons & BTN.jump), sprint: !!(f.buttons & BTN.sprint) && !using, crouch: !!(f.buttons & BTN.crouch),
    }, f.dt, this.moveMods());
  }

  // ------------------------------------------------------------------ events
  private name(id: number): string { return id === this.myId ? 'You' : this.names.get(id)?.name ?? `#${id}`; }

  private onEvent(e: GameEvent): void {
    const fx = this.effects;
    const n = (k: string) => (e[k] as number) ?? 0;
    const x = n('x'), y = n('y'), z = n('z');
    switch (e.t) {
      case 'shot': {
        const def = ITEMS[n('w')];
        const w = def?.weapon;
        const own = n('id') === this.myId;
        const d = e.d as number[];
        const sup = !!n('sup');
        let ox = x, oy = y, oz = z;
        if (own && !this.thirdPerson && this.selfMode !== 'vehicle') {
          const r = tmpV.set(0.18, -0.12, -0.5).applyQuaternion(this.camera.quaternion);
          ox = this.renderPos.x + r.x; oy = this.renderPos.y + r.y; oz = this.renderPos.z + r.z;
        }
        if (w && fx) {
          const cal = w.caliber ? CALIBERS[w.caliber] : null;
          for (let i = 0; i + 2 < d.length; i += 3) {
            if (cal && (i === 0 || Math.random() < 0.35)) fx.tracers.add(ox, oy, oz, d[i]!, d[i + 1]!, d[i + 2]!, w.muzzleVelocity, cal.gravityScale, cal.tracer);
            if (!own) this.audio.bulletPass(x, y, z, d[i]!, d[i + 1]!, d[i + 2]!, w.muzzleVelocity);
          }
          if (w.class !== 'melee') fx.muzzle(ox, oy, oz, d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, sup);
          this.audio.gunshot(w.class, x, y, z, w.loudness, sup, own);
        }
        if (own && w && def) {
          const held = this.inv?.hotbar[this.slot];
          const m = held && held.item === def.id ? weaponMods(held) : { recoilV: 1, recoilH: 1 };
          const aim = this.input.rmb ? 0.7 : 1;
          const kick = THREE.MathUtils.degToRad(w.recoil.v) * m.recoilV * aim;
          this.recoilPitch += kick;
          this.recoilYaw += THREE.MathUtils.degToRad(w.recoil.h) * m.recoilH * aim * (Math.random() * 2 - 1);
          this.vmKick = Math.min(1, this.vmKick + 0.6);
          this.shake = Math.max(this.shake, w.class === 'sniper' || w.class === 'shotgun' ? 0.25 : 0.08);
        }
        break;
      }
      case 'impact': {
        if (!fx) break;
        const b = BLOCKS[n('b')];
        const color = b ? TILE_COLORS[tileIndex(b.tiles.side)] ?? 0x888888 : 0x888888;
        const metal = b?.material === 'metal';
        fx.impact(x, y, z, color, n('nx'), n('ny') || 1, n('nz'), metal);
        this.audio.fx(n('r') ? 'ricochet' : metal ? 'metal' : b?.material === 'glass' ? 'glass' : 'impact', x, y, z);
        break;
      }
      case 'break': {
        const b = BLOCKS[n('b')];
        if (fx && b) {
          const c = TILE_COLORS[tileIndex(b.tiles.side)] ?? new THREE.Color(0x888888);
          for (let i = 0; i < 5; i++) fx.debris.spawn(x + Math.random(), y + Math.random(), z + Math.random(), (Math.random() - 0.5) * 4, Math.random() * 4, (Math.random() - 0.5) * 4, 0.22 + Math.random() * 0.15, c, 6);
          fx.dust(x + 0.5, y + 0.5, z + 0.5, c, 4);
        }
        this.audio.fx(b?.material === 'glass' ? 'glass' : 'break', x, y, z);
        break;
      }
      case 'blocks': {
        const ed = e.e as number[];
        this.chunks?.applyEdits(ed);
        if (fx) for (let i = 0; i + 3 < ed.length; i += 4) fx.debris.markDirty(ed[i]!, ed[i + 2]!);
        break;
      }
      case 'boom': {
        const r = n('r');
        if (fx) {
          fx.explosion(x, y, z, r);
          for (let i = 0; i < 10; i++) fx.debris.spawn(x, y + 0.5, z, (Math.random() - 0.5) * 12, 3 + Math.random() * 8, (Math.random() - 0.5) * 12, 0.2 + Math.random() * 0.2, i % 2 ? 0x4a4038 : 0x6b5a48, 5);
        }
        this.audio.explosion(x, y, z, r);
        const d = this.renderPos.distanceTo(tmpV.set(x, y, z));
        this.shake = Math.max(this.shake, clamp(1.2 - d / 60, 0, 1));
        break;
      }
      case 'step': {
        const b = BLOCKS[n('b')];
        this.audio.footstep(b?.material ?? 'stone', x, y, z, !!n('q'), n('s'), n('id') === this.myId);
        break;
      }
      case 'kill': {
        const k = n('k'), v = n('v');
        const cause = String(e.w ?? '');
        const wpn = ITEM[cause]?.name;
        const hs = n('hs') ? ' (headshot)' : '';
        const vn = this.name(v);
        const text = k && k !== v
          ? `${this.name(k)} [${wpn ?? CAUSE_TAGS[cause] ?? cause}${hs}] ${vn}`
          : `${vn} ${CAUSE_NAMES[cause] ?? 'died'}`;
        this.hud.killFeed(text, k === this.myId || v === this.myId);
        if (v === this.myId) this.hud.showNotice(k && k !== v ? `Eliminated by ${this.name(k)} · #${n('n') + 1}` : `You ${SELF_CAUSE[cause] ?? 'died'} · #${n('n') + 1}`, 4);
        else if (k === this.myId) this.hud.toastMsg(`Eliminated ${vn}${hs}`, '#f1c40f');
        break;
      }
      case 'death': {
        const id = n('id');
        if (fx) {
          const npc = this.names.get(id)?.npc ?? false;
          const c = playerColors(id, npc);
          const cols = [c.shirt, c.pants, c.skin, c.shirt];
          for (let i = 0; i < 14; i++) {
            fx.debris.spawn(x + (Math.random() - 0.5) * 0.5, y + 0.3 + Math.random() * 1.5, z + (Math.random() - 0.5) * 0.5,
              n('vx') * 0.6 + (Math.random() - 0.5) * 5, 2 + Math.random() * 4, n('vz') * 0.6 + (Math.random() - 0.5) * 5, 0.16 + Math.random() * 0.12, cols[i % 4]!, 8);
          }
          fx.blood(x, y + 1, z);
        }
        const pv = this.players.get(id);
        if (pv) pv.rig.root.visible = false;
        if (id === this.myId) { this.deathAt = new THREE.Vector3(x, y + 1.6, z); this.toggleInventory(false); this.mapView.toggle(false); }
        break;
      }
      case 'hitm': {
        const kill = !!e.kill, head = !!e.head;
        this.hud.hit(head, kill);
        this.audio.uiSound(kill ? 'kill' : head ? 'head' : 'hit');
        break;
      }
      case 'hurt': {
        const dx = n('dx'), dz = n('dz');
        if (dx || dz) {
          const sx = -dx, sz = -dz;
          const f = fwd(this.yaw, 0, tmpV);
          const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
          this.hud.damageFrom(Math.atan2(sx * rx + sz * rz, sx * f.x + sz * f.z));
        }
        this.audio.fx('hurt', this.renderPos.x, this.renderPos.y, this.renderPos.z);
        this.shake = Math.max(this.shake, Math.min(0.5, n('amt') / 60));
        break;
      }
      case 'levelup': {
        const t = String(e.trait) as (typeof TRAITS)[number];
        this.hud.toastMsg(`${TRAIT_NAMES[t] ?? t} reached level ${n('level')}`, '#7ee787');
        this.audio.uiSound('level');
        break;
      }
      case 'pickup': {
        const d = ITEM[String(e.item)];
        this.hud.toastMsg(`+${n('n')} ${d?.name ?? e.item}`);
        this.audio.uiSound('pickup');
        break;
      }
      case 'msg': this.hud.toastMsg(String(e.msg), '#ffb86b'); this.audio.uiSound('error'); break;
      case 'full': this.hud.toastMsg('Too heavy or no room in your backpack', '#ffb86b'); this.audio.uiSound('error'); break;
      case 'dry': this.audio.uiSound('dry'); break;
      case 'armorbreak': this.hud.toastMsg(e.head ? 'Helmet destroyed' : 'Vest destroyed', '#ff6b6b'); this.audio.uiSound('armorbreak'); break;
      case 'notice': this.hud.showNotice(String(e.msg)); break;
      case 'storm':
        this.hud.showNotice(e.s === 'shrink' ? 'The storm is closing in! Move to the safe zone.' : `Stage ${n('stage')}: the next safe zone is marked on your map`);
        break;
      case 'weather': {
        const w = String(e.w);
        const msg: Record<string, string> = { clear: 'The skies are clearing', cloudy: 'Clouds are rolling in', rain: 'Rain: roads are slippery', fog: 'Fog: visibility is low', storm: 'Thunderstorm: low traction and visibility' };
        this.hud.toastMsg(msg[w] ?? w, '#9ecbff');
        break;
      }
      case 'airdropland': this.audio.fx('airdrop', x, y, z); fx?.dust(x, y, z, 0xb8a68a, 14); break;
      case 'smokepop': this.audio.fx('smokepop', x, y, z); fx?.smokeCloud(x, y, z, 0xb8b8b8, 20, 1.5); break;
      case 'flashbang': this.audio.fx('flashbang', x, y, z); fx?.flashbang(x, y, z); break;
      case 'molotov': this.audio.fx('molotov', x, y, z); if (fx) for (let i = 0; i < 12; i++) fx.fire(x + (Math.random() - 0.5) * 3, y, z + (Math.random() - 0.5) * 3); break;
      case 'fire': if (n('on')) this.audio.fx('fire', x, y, z); break;
      case 'crash': this.audio.fx('crash', x, y, z); fx?.sparks(x, y + 0.5, z); this.shake = Math.max(this.shake, n('s') > 12 && this.selfVehicle ? 0.6 : 0); break;
      case 'tyre': { const v = this.latest?.vehicles.get(n('v')); if (v) this.audio.fx('tyre', v.x, v.y, v.z); break; }
      case 'enter': case 'exit': { const v = this.latest?.vehicles.get(n('v')); if (v) this.audio.fx('enter', v.x, v.y, v.z); break; }
      case 'reload': this.audio.fx('reload', x, y, z); break;
      case 'land': this.audio.fx('land', x, y, z); fx?.dust(x, y, z, 0x9a8a70, 5); break;
      case 'splash': this.audio.fx('splash', x, y, z); fx?.splash(x, y + 0.2, z, !n('s')); break;
      case 'jump': this.audio.fx('jump', x, y, z); break;
      case 'heal': this.audio.fx('heal', x, y, z); break;
      case 'repair': this.audio.fx('repair', x, y, z); fx?.sparks(x, y + 0.8, z); break;
      case 'build': this.audio.fx('build', x, y, z); fx?.dust(x, y, z, 0x8a7a5a, 8); break;
      case 'melee': this.audio.fx('melee', x, y, z); break;
      case 'throw': this.audio.fx('throw', x, y, z); break;
      case 'bounce': this.audio.fx('bounce', x, y, z); break;
      case 'blood': fx?.blood(x, y, z); break;
      case 'pickupfx': if (n('id') !== this.myId) this.audio.fx('pickup', x, y, z); break;
      default: break;
    }
  }

  // ------------------------------------------------------------------ actions
  private onAction(a: Action): void {
    if (!this.inGame || this.loading) return;
    const t = this.transport;
    if (!t) return;
    if (a === 'pause') {
      if (this.inventoryUI.open) { this.toggleInventory(false); return; }
      if (this.mapView.open) { this.toggleMap(false); return; }
      if (this.paused) this.resume(); else if (!this.screens.isOpen) { this.expectUnlock = true; this.input.unlock(); this.openPause(); }
      return;
    }
    if (a === 'inventory') { this.toggleInventory(); return; }
    if (a === 'map') { this.toggleMap(); return; }
    if (a === 'netinfo') { this.hud.showNet = !this.hud.showNet; return; }
    if (this.paused || this.screens.isOpen) return;
    const alive = this.selfMode !== 'dead' && this.selfMode !== 'spectate';
    switch (a) {
      case 'camera': this.thirdPerson = !this.thirdPerson; break;
      case 'light': this.light = !this.light; break;
      case 'autopilot': this.autopilot = !this.autopilot; t.send({ t: 'cmd', c: 'autopilot' }); this.hud.toastMsg(this.autopilot ? 'Autopilot on (F8 to take back control)' : 'Autopilot off'); break;
      case 'interact':
        if (!alive) break;
        if (this.selfMode === 'vehicle') t.send({ t: 'cmd', c: 'leaveVehicle' });
        else if (this.target) t.send({ t: 'interact', kind: this.target.kind, id: this.target.id });
        break;
      case 'exitVehicle': if (this.selfMode === 'vehicle') t.send({ t: 'cmd', c: 'leaveVehicle' }); break;
      case 'seat': if (this.selfMode === 'vehicle') t.send({ t: 'cmd', c: 'seat' }); break;
      case 'heal': t.send({ t: 'quick', a: 'heal' }); break;
      case 'adrenaline': t.send({ t: 'quick', a: 'adrenaline' }); break;
      case 'tool': t.send({ t: 'quick', a: 'tool' }); break;
      case 'barricade': t.send({ t: 'quick', a: 'barricade' }); break;
      case 'slot1': case 'slot2': case 'slot3': case 'slot4': case 'slot5': this.slot = Number(a.slice(4)) - 1; break;
      case 'slotNext': case 'slotPrev': {
        const dir = a === 'slotNext' ? 1 : -1;
        for (let i = 1; i <= 5; i++) {
          const s = (this.slot + dir * i + 10) % 5;
          if (!this.inv || this.inv.hotbar[s]) { this.slot = s; break; }
        }
        break;
      }
      default: break;
    }
  }

  toggleInventory(on = !this.inventoryUI.open): void {
    if (on === this.inventoryUI.open) return;
    if (on) {
      if (this.selfMode === 'dead' || this.selfMode === 'spectate') return;
      this.mapView.toggle(false);
      this.expectUnlock = this.input.locked;
      this.input.unlock();
      this.inventoryUI.toggle(true);
    } else this.inventoryUI.toggle(false);
  }

  toggleMap(on = !this.mapView.open): void {
    if (on === this.mapView.open) return;
    if (on) {
      this.inventoryUI.toggle(false);
      this.expectUnlock = this.input.locked;
      this.input.unlock();
      this.mapView.toggle(true);
    } else {
      this.mapView.toggle(false);
      if (this.inGame) this.input.lock();
    }
  }

  // ------------------------------------------------------------------ main loop
  private loop(t: number): void {
    requestAnimationFrame((tt) => this.loop(tt));
    const dt = Math.min(0.1, (t - this.lastTime) / 1000);
    this.lastTime = t;
    if (dt > 0) this.fps = lerp(this.fps, 1 / dt, 0.05);
    try {
      this.update(dt);
      this.render();
      this.stats.frames++;
    } catch (err) {
      this.stats.errors++;
      if (this.stats.errors < 5) console.error(err);
    }
  }

  private update(dt: number): void {
    env.uTime.value += dt;
    const s = this.latest?.s;
    if (!this.inGame || !this.chunks || !s) {
      return;
    }
    // look
    const [mdx, mdy] = this.input.consumeMouse();
    const zoom = this.zoom();
    if (!this.autopilot && !this.anyPanel()) {
      this.yaw -= mdx / zoom;
      this.pitch = clamp(this.pitch - mdy / zoom, -1.55, 1.55);
    }
    // recoil: kick applied smoothly, the server sees the result through our aim
    const rk = Math.min(1, dt * 18);
    const rp = this.recoilPitch * rk, ry = this.recoilYaw * rk;
    this.recoilPitch -= rp; this.recoilYaw -= ry;
    if (!this.autopilot) { this.pitch = clamp(this.pitch + rp, -1.55, 1.55); this.yaw += ry; }

    // fixed-rate input
    this.acc += dt;
    let steps = 0;
    while (this.acc >= TICK && steps < 5) { this.acc -= TICK; steps++; this.tickInput(); }
    if (steps === 5) this.acc = 0;
    this.smooth.multiplyScalar(Math.exp(-dt * 10));

    const now = performance.now() / 1000;
    const rt = now + this.clockOffset - INTERP_DELAY;
    const [fa, fb, k] = this.bracket(rt);

    // self position
    const self = s.self;
    const mode = this.selfMode;
    if (this.predicting) this.renderPos.set(this.pred.x + this.smooth.x, this.pred.y + this.smooth.y, this.pred.z + this.smooth.z);
    else if (fa && fb) {
      const a = fa.s.self, b = fb.s.self;
      this.renderPos.set(lerp(a.x, b.x, k), lerp(a.y, b.y, k), lerp(a.z, b.z, k));
    } else this.renderPos.set(self.x, self.y, self.z);

    const alive = mode !== 'dead' && mode !== 'spectate';
    if (alive && !this.wasAlive) { this.deathAt = null; this.freeCamInit = false; }
    this.wasAlive = alive;

    // which vehicle we're in
    this.selfVehicle = 0; this.selfSeat = 0;
    if (mode === 'vehicle') for (const v of s.vehicles) { const i = v.seats.indexOf(this.myId); if (i >= 0) { this.selfVehicle = v.id; this.selfSeat = i; } }

    // world streaming
    const view = this.viewPoint();
    this.chunks.update(view.x, view.z);
    if (this.loading) {
      const p = this.chunks.progress(view.x, view.z, 3);
      this.screens.loading(p, `${Math.round(p * 100)}% · ${this.chunks.loadedCount} chunks`);
      if (p >= 0.97 || performance.now() - this.loadStart > 15000) {
        this.loading = false;
        this.screens.close();
        this.hud.setVisible(true);
        this.input.lock();
        this.pred.x = self.x; this.pred.y = self.y; this.pred.z = self.z;
      }
    }

    // entities
    this.updatePlayers(fa, fb, k, dt);
    this.updateVehicles(fa, fb, k, dt);
    this.updateObjects(fa, fb, k, dt);
    this.updateCamera(dt, fa, fb, k);
    this.updateTarget();
    this.updateSpectatorInput();

    // environment
    const g = s.g;
    const camPos = this.camera.position;
    this.env.update(dt, {
      dayTime: g.dayTime, weather: g.weather, intensity: g.weatherIntensity, fog: g.fog, windX: g.windX, windZ: g.windZ,
      stormX: g.stormX, stormZ: g.stormZ, stormR: g.stormR, stormTX: g.stormTX, stormTZ: g.stormTZ, stormTR: g.stormTR,
      viewDistance: this.chunks.renderDistance * 16,
    }, camPos);
    if (this.effects) {
      this.effects.wind.x = g.windX; this.effects.wind.z = g.windZ;
      this.effects.update(dt, this.renderer.domElement.height);
    }
    if (this.predicting && headUnderwater(this.chunks.world, this.pred)) {
      this.env.fog.color.setRGB(0.12, 0.3, 0.45); this.env.fog.near = 1; this.env.fog.far = 18;
      env.uFogColor.value.setRGB(0.12, 0.3, 0.45); env.uFogNear.value = 1; env.uFogFar.value = 18;
    }
    this.flashlight.intensity = this.light && alive ? 40 : 0;

    // audio
    const f = fwd(this.camera.rotation.y, this.camera.rotation.x, tmpV2);
    this.audio.setListener(camPos.x, camPos.y, camPos.z, f.x, f.y, f.z);
    const w = WEATHERS[g.weather];
    this.audio.setWeather(w === 'rain' || w === 'storm' ? g.weatherIntensity : 0, Math.hypot(g.windX, g.windZ) / 12 + (w === 'storm' ? 0.4 : 0));
    this.audio.setStormHum(Math.abs(Math.hypot(camPos.x - g.stormX, camPos.z - g.stormZ) - g.stormR));
    this.audio.setRush(mode === 'glide' ? clamp(Math.hypot(self.vx, self.vy, self.vz) / 25, 0, 1) : 0);

    // panels
    if (this.inventoryUI.open) this.inventoryUI.render(this.inv, this.groundLoot(), this.container, this.slot);
    if (this.mapView.open) this.mapView.draw(this.markers());
    show(this.clickToPlay, this.inGame && !this.loading && !this.input.locked && !this.anyPanel() && !this.autopilot);
    this.hud.update(this.hudData(), dt);

    if (this.endTimer > 0) {
      this.endTimer -= dt;
      if (this.endTimer <= 0 && this.endMsg && this.phase === 'ended') {
        this.toggleInventory(false); this.toggleMap(false);
        this.expectUnlock = this.input.locked;
        this.input.unlock();
        this.paused = false;
        this.screens.results(this.endMsg.stats, this.endMsg.winner, this.myId, this.online, this.host === this.myId);
        this.inGame = false;
        this.hud.setVisible(false);
      }
    }
  }

  private bracket(rt: number): [Frame | null, Frame | null, number] {
    const fr = this.frames;
    if (!fr.length) return [null, null, 0];
    if (rt <= fr[0]!.time) return [fr[0]!, fr[0]!, 0];
    for (let i = fr.length - 1; i > 0; i--) {
      const a = fr[i - 1]!, b = fr[i]!;
      if (rt >= a.time && rt <= b.time) return [a, b, b.time > a.time ? (rt - a.time) / (b.time - a.time) : 1];
    }
    const l = fr[fr.length - 1]!;
    return [l, l, 0];
  }

  private zoom(): number {
    if (!this.input.rmb || this.thirdPerson || this.selfMode === 'glide' || this.selfMode === 'dead' || this.selfMode === 'spectate') return 1;
    const held = this.inv?.hotbar[this.slot];
    const d = held ? ITEM[held.item] : undefined;
    if (!held || !d?.weapon || d.weapon.class === 'melee') return 1;
    if (this.selfMode === 'vehicle' && this.selfSeat === 0) return 1;
    return Math.max(1.2, weaponMods(held).zoom);
  }

  private tickInput(): void {
    const t = this.transport;
    if (!t || !this.inGame || this.loading) return;
    const blocked = this.anyPanel();
    const { mx, mz } = blocked ? { mx: 0, mz: 0 } : this.input.axes();
    const d = (c: string) => !blocked && this.input.down(c);
    let buttons = 0;
    if (d('Space')) buttons |= BTN.jump;
    if (d('ShiftLeft') || d('ShiftRight')) buttons |= BTN.sprint;
    if (!blocked && (this.input.crouchToggled || this.input.down('ControlLeft'))) buttons |= BTN.crouch;
    if (!blocked && this.input.lmb && this.input.locked) buttons |= BTN.fire;
    if (!blocked && this.input.rmb) buttons |= BTN.aim;
    if (d('KeyR')) buttons |= BTN.reload;
    if (this.light) buttons |= BTN.light;
    const spect = this.selfMode === 'spectate' && !(this.latest?.s.self.spectate);
    const f: InputFrame = {
      seq: ++this.seq, dt: TICK, mx, mz, yaw: this.yaw, pitch: this.pitch, buttons, slot: this.slot,
      cx: spect ? this.freeCam.x : 0, cy: spect ? this.freeCam.y : 0, cz: spect ? this.freeCam.z : 0,
    };
    if (this.predicting) { this.simulate(f); this.pending.push(f); if (this.pending.length > 90) this.pending.shift(); }
    t.sendInput(f);
  }

  private viewPoint(): THREE.Vector3 {
    const s = this.latest!.s.self;
    if (this.selfMode === 'spectate' && !s.spectate && this.freeCamInit) return this.freeCam;
    if (s.spectate) { const p = this.players.get(s.spectate); if (p) return p.rig.root.position; }
    return this.renderPos;
  }

  // ------------------------------------------------------------------ entities
  private updatePlayers(fa: Frame | null, fb: Frame | null, k: number, dt: number): void {
    if (!fb) return;
    const stamp = this.stats.frames;
    for (const b of fb.players.values()) {
      const a = fa?.players.get(b.id) ?? b;
      let v = this.players.get(b.id);
      if (!v) {
        const npc = !!(b.flags & PF.npc);
        v = { rig: createCharacter(b.id, npc), seen: stamp, px: b.x, pz: b.z, speed: 0, held: -2 };
        this.players.set(b.id, v);
        this.entities.add(v.rig.root);
      }
      v.seen = stamp;
      const mode = MOVE_MODES[b.mode] ?? 'walk';
      const r = v.rig;
      const x = lerp(a.x, b.x, k), y = lerp(a.y, b.y, k), z = lerp(a.z, b.z, k);
      r.root.visible = mode !== 'dead' && mode !== 'spectate';
      if (!r.root.visible) continue;
      // seated players ride the interpolated vehicle
      if (b.vehicle) {
        const vv = this.vehicles.get(b.vehicle);
        const def = vv ? VEHICLES[VEHICLE_TYPES[vv.type]!] : null;
        const seat = def?.seats[b.seat];
        if (vv && seat) {
          tmpV.set(seat.offset[0], seat.offset[1] - SEATED_DROP, seat.offset[2]).applyQuaternion(vv.model.root.quaternion).add(vv.model.root.position);
          r.root.position.copy(tmpV);
        } else r.root.position.set(x, y, z);
      } else r.root.position.set(x, y, z);
      const sp = dt > 0 ? Math.hypot(x - v.px, z - v.pz) / dt : 0;
      v.speed = lerp(v.speed, Math.min(sp, 12), 0.3);
      v.px = x; v.pz = z;
      r.root.rotation.y = angleLerp(a.yaw, b.yaw, k);
      setArmor(r, b.vest, b.helmet);
      if (v.held !== b.held) { v.held = b.held; setHeld(r, b.held); }
      const pitch = lerp(a.pitch, b.pitch, k);
      animateCharacter(r, {
        speed: b.vehicle ? 0 : v.speed, crouch: !!(b.flags & PF.crouch), aim: !!(b.flags & PF.aim), pitch, mode, firing: !!(b.flags & PF.firing), dt,
        seated: !!b.vehicle, swim: mode === 'swim',
      });
    }
    for (const [id, v] of this.players) if (v.seen !== stamp) { this.entities.remove(v.rig.root); this.players.delete(id); }

    // our own body (third person / spectators of us)
    const self = this.latest!.s.self;
    const mode = this.selfMode;
    const r = this.selfRig;
    const vis = this.thirdPerson || mode === 'glide' || (mode === 'vehicle' && !this.firstPersonVehicle());
    r.root.visible = vis && mode !== 'dead' && mode !== 'spectate';
    if (r.root.visible) {
      if (mode === 'vehicle' && this.selfVehicle) {
        const vv = this.vehicles.get(this.selfVehicle);
        const seat = vv ? VEHICLES[VEHICLE_TYPES[vv.type]!].seats[this.selfSeat] : null;
        if (vv && seat) r.root.position.copy(tmpV.set(seat.offset[0], seat.offset[1] - SEATED_DROP, seat.offset[2]).applyQuaternion(vv.model.root.quaternion).add(vv.model.root.position));
      } else r.root.position.copy(this.renderPos);
      r.root.rotation.y = this.yaw;
      const held = this.inv?.hotbar[this.slot];
      setHeld(r, held ? ITEMS.findIndex((d) => d.id === held.item) : -1);
      const vest = this.inv?.vest ? Number(this.inv.vest.item.slice(-1)) : 0;
      const helm = this.inv?.helmet ? Number(this.inv.helmet.item.slice(-1)) : 0;
      setArmor(r, vest, helm);
      animateCharacter(r, {
        speed: Math.hypot(self.vx, self.vz), crouch: this.pred.crouch, aim: this.input.rmb, pitch: this.pitch, mode, firing: this.input.lmb, dt,
        seated: mode === 'vehicle', swim: mode === 'swim',
      });
    }
  }

  private firstPersonVehicle(): boolean { return !this.thirdPerson && this.selfSeat !== 0; }

  private updateVehicles(fa: Frame | null, fb: Frame | null, k: number, dt: number): void {
    if (!fb) return;
    const stamp = this.stats.frames;
    const fx = this.effects;
    for (const b of fb.vehicles.values()) {
      const a = fa?.vehicles.get(b.id) ?? b;
      let v = this.vehicles.get(b.id);
      if (!v || v.type !== b.type) {
        if (v) this.entities.remove(v.model.root);
        const type = VEHICLE_TYPES[b.type]!;
        v = { model: createVehicle(type), type: b.type, seen: stamp, dark: false, fxTimer: 0, heli: VEHICLES[type].domain === 'air' };
        this.vehicles.set(b.id, v);
        this.entities.add(v.model.root);
      }
      v.seen = stamp;
      const m = v.model;
      m.root.position.set(lerp(a.x, b.x, k), lerp(a.y, b.y, k), lerp(a.z, b.z, k));
      tmpQ.set(a.qx, a.qy, a.qz, a.qw); tmpQ2.set(b.qx, b.qy, b.qz, b.qw);
      m.root.quaternion.slerpQuaternions(tmpQ, tmpQ2, k);
      const def = VEHICLES[VEHICLE_TYPES[b.type]!];
      const speed = Math.hypot(b.vx, b.vy, b.vz);
      // wheels roll in the direction of travel
      tmpV.set(b.vx, b.vy, b.vz).applyQuaternion(tmpQ.copy(m.root.quaternion).invert());
      const roll = (tmpV.z >= 0 ? 1 : -1) * speed * dt / (def.wheels[0]?.radius ?? 0.4);
      for (const w of m.wheels) w.rotation.x += roll;
      for (const s of m.steerWheels) s.rotation.y = lerp(a.steer, b.steer, k) * def.steerAngle;
      const running = b.seats.some((s) => s !== 0) && !(b.flags & VF.destroyed) && b.fuel > 0;
      if (m.rotor) m.rotor.rotation.y += (running ? 28 : 2) * dt * (0.4 + b.rpm);
      if (m.tail) m.tail.rotation.x += (running ? 40 : 2) * dt;
      const destroyed = !!(b.flags & VF.destroyed);
      if (destroyed !== v.dark) {
        v.dark = destroyed;
        m.root.traverse((o) => { if (o instanceof THREE.Mesh) o.material = destroyed ? DARK_MAT : MODEL_MAT; });
      }
      if (fx && (b.flags & (VF.smoking | VF.burning) || destroyed)) {
        v.fxTimer -= dt;
        if (v.fxTimer <= 0 && m.root.position.distanceTo(this.camera.position) < 250) {
          v.fxTimer = 0.12;
          const p = tmpV.copy(m.smokeAt).applyQuaternion(m.root.quaternion).add(m.root.position);
          fx.smoke.emit(p.x, p.y, p.z, 0, 1.6, 0, 3, 0.8, 2.4, b.flags & VF.burning || destroyed ? 0x2a2a2a : 0x8a8a8a, 0.6, 0.4);
          if (b.flags & VF.burning) fx.fire(p.x, p.y, p.z);
        }
      }
      if (!destroyed) this.audio.engine(b.id, v.heli, m.root.position.x, m.root.position.y, m.root.position.z, b.rpm, running);
    }
    this.audio.endEngineFrame();
    for (const [id, v] of this.vehicles) if (v.seen !== stamp) { this.entities.remove(v.model.root); this.vehicles.delete(id); }
  }

  private makeObject(o: NetObject): THREE.Object3D {
    const g = new THREE.Group();
    switch (o.kind) {
      case OBJ.loot: {
        const def = ITEMS[o.item];
        const wg = weaponGeometry(o.item);
        const color = def ? RARITY_COLOR[def.rarity] : '#ffffff';
        const mesh = wg ? new THREE.Mesh(wg, MODEL_MAT) : new THREE.Mesh(lootGeometry(), rarityMat(def?.kind === 'ammo' ? '#d4b26a' : def?.color ?? color));
        if (wg) { mesh.scale.setScalar(1.5); mesh.position.y = 0.25; }
        g.add(mesh);
        if (def && (def.rarity === 'rare' || def.rarity === 'epic' || def.rarity === 'legendary')) g.add(new THREE.Mesh(BEAM_GEO, beamMat(color)));
        break;
      }
      case OBJ.deathcrate: g.add(new THREE.Mesh(crateGeometry('death'), MODEL_MAT)); break;
      case OBJ.airdrop: g.add(new THREE.Mesh(crateGeometry('airdrop'), MODEL_MAT)); break;
      case OBJ.grenade: {
        const t = ITEMS[o.item]?.throwable?.type;
        g.add(new THREE.Mesh(grenadeGeometry(t ? THROW_KIND[t] ?? 0 : 0), MODEL_MAT));
        break;
      }
      case OBJ.rocket: g.add(new THREE.Mesh(rocketGeometry(), MODEL_MAT)); break;
      default: break;
    }
    return g;
  }

  private updateObjects(fa: Frame | null, fb: Frame | null, k: number, dt: number): void {
    if (!fb) return;
    const stamp = this.stats.frames;
    const fx = this.effects;
    const t = env.uTime.value;
    for (const b of fb.objects.values()) {
      const a = fa?.objects.get(b.id) ?? b;
      let v = this.objects.get(b.id);
      if (!v) {
        const obj = this.makeObject(b);
        v = { obj, kind: b.kind, seen: stamp, chute: null, fxTimer: 0, lx: b.x, ly: b.y, lz: b.z };
        if (b.kind === OBJ.airdrop) { v.chute = new THREE.Mesh(parachuteGeometry(), MODEL_MAT); obj.add(v.chute); }
        this.objects.set(b.id, v);
        this.entities.add(obj);
      }
      v.seen = stamp;
      const x = lerp(a.x, b.x, k), y = lerp(a.y, b.y, k), z = lerp(a.z, b.z, k);
      const o = v.obj;
      const dist = Math.hypot(x - this.camera.position.x, z - this.camera.position.z);
      switch (b.kind) {
        case OBJ.loot:
          o.position.set(x, y + 0.05 + Math.sin(t * 2 + b.id) * 0.06, z);
          o.rotation.y = t * 0.8 + b.id;
          o.visible = dist < 90;
          break;
        case OBJ.airdrop:
          o.position.set(x, y, z);
          if (v.chute) v.chute.visible = b.extra === 0;
          v.fxTimer -= dt;
          if (fx && v.fxTimer <= 0 && dist < 900) { v.fxTimer = b.extra ? 0.12 : 0.25; fx.smokeCloud(x, y + 1.2, z, 0xd8392b, 1, b.extra ? 6 : 1); }
          break;
        case OBJ.rocket: {
          o.position.set(x, y, z);
          tmpV.set(x - v.lx, y - v.ly, z - v.lz);
          if (tmpV.lengthSq() > 1e-4) o.lookAt(tmpV.add(o.position));
          if (fx) { fx.glow.emit(x, y, z, 0, 0, 0, 0.12, 0.35, 0, 0xffa040, 1); fx.smoke.emit(x, y, z, 0, 0.3, 0, 1.4, 0.4, 1.2, 0x8a8a8a, 0.5, 0.2); }
          break;
        }
        case OBJ.smoke:
          v.fxTimer -= dt;
          if (fx && v.fxTimer <= 0 && b.extra > 0) { v.fxTimer = 0.1; fx.smokeCloud(x, y + 0.3, z, 0xc8c8c8, 2, 2); }
          break;
        case OBJ.fire:
          v.fxTimer -= dt;
          if (fx && v.fxTimer <= 0 && dist < 120) { v.fxTimer = 0.05; fx.fire(x, y, z); }
          break;
        default:
          o.position.set(x, y, z);
          if (b.kind === OBJ.grenade) o.rotation.x += dt * 8;
          break;
      }
      v.lx = x; v.ly = y; v.lz = z;
    }
    for (const [id, v] of this.objects) if (v.seen !== stamp) { this.entities.remove(v.obj); this.objects.delete(id); }
  }

  // ------------------------------------------------------------------ camera
  private updateCamera(dt: number, _fa: Frame | null, _fb: Frame | null, _k: number): void {
    const cam = this.camera;
    const s = this.latest!.s.self;
    const mode = this.selfMode;
    const world = this.chunks!.world;
    let fov = this.screens.settings.fov / this.zoom();
    let showVm = false;

    const thirdPersonAt = (tx: number, ty: number, tz: number, yaw: number, pitch: number, dist: number, side: number) => {
      const f = fwd(yaw, pitch, tmpV2);
      const rx = Math.cos(yaw), rz = -Math.sin(yaw);
      const dx = -f.x * dist + rx * side, dy = -f.y * dist + 0.3, dz = -f.z * dist + rz * side;
      const len = Math.hypot(dx, dy, dz);
      const hit = world.raycast(tx, ty, tz, dx / len, dy / len, dz / len, len);
      const d = hit ? Math.max(0.3, hit.dist - 0.3) : len;
      cam.position.set(tx + dx / len * d, ty + dy / len * d, tz + dz / len * d);
      cam.rotation.set(pitch, yaw, 0);
      return d;
    };

    if (mode === 'dead' && this.deathAt) {
      const a = env.uTime.value * 0.25;
      cam.position.set(this.deathAt.x + Math.sin(a) * 6, this.deathAt.y + 3, this.deathAt.z + Math.cos(a) * 6);
      cam.lookAt(this.deathAt);
    } else if (mode === 'spectate' || mode === 'dead') {
      const tp = s.spectate ? this.players.get(s.spectate) : undefined;
      if (tp && tp.rig.root.visible) {
        const p = tp.rig.root.position;
        this.freeCam.copy(p).add(tmpV.set(0, 3, 0));
        this.freeCamInit = true;
        // indoors the camera gets pulled in against the target: hide their body so it doesn't fill the view
        const d = thirdPersonAt(p.x, p.y + 1.6, p.z, tp.rig.root.rotation.y, this.pitch * 0.5 - 0.15, 4.5, 0.4);
        if (d < 1.4) tp.rig.root.visible = false;
      } else {
        if (!this.freeCamInit) { this.freeCam.copy(this.deathAt ?? this.renderPos).add(tmpV.set(0, 10, 0)); this.freeCamInit = true; }
        // free camera: fly with WASD, Space up, Shift down
        if (!this.anyPanel()) {
          const { mx, mz } = this.input.axes();
          const sp = (this.input.down('ControlLeft') ? 80 : 30) * dt;
          const f = fwd(this.yaw, this.pitch, tmpV2);
          this.freeCam.x += (f.x * mz + Math.cos(this.yaw) * mx) * sp;
          this.freeCam.y += f.y * mz * sp + ((this.input.down('Space') ? 1 : 0) - (this.input.down('ShiftLeft') ? 1 : 0)) * sp;
          this.freeCam.z += (f.z * mz - Math.sin(this.yaw) * mx) * sp;
          this.freeCam.x = clamp(this.freeCam.x, -MAP_HALF, MAP_HALF); this.freeCam.z = clamp(this.freeCam.z, -MAP_HALF, MAP_HALF);
          this.freeCam.y = clamp(this.freeCam.y, 2, 260);
        }
        if (this.autopilot || !this.input.locked) { /* keep server-provided look */ }
        cam.position.copy(this.freeCam);
        cam.rotation.set(this.pitch, this.yaw, 0);
      }
    } else if (mode === 'vehicle') {
      const vv = this.vehicles.get(this.selfVehicle);
      if (vv) {
        const def = VEHICLES[VEHICLE_TYPES[vv.type]!];
        const seat = def.seats[this.selfSeat];
        if (this.firstPersonVehicle() && seat) {
          tmpV.set(seat.offset[0], seat.offset[1] + 1.0, seat.offset[2]).applyQuaternion(vv.model.root.quaternion).add(vv.model.root.position);
          cam.position.copy(tmpV);
          cam.rotation.set(this.pitch, this.yaw, 0);
          showVm = !!seat.canShoot;
        } else {
          const p = vv.model.root.position;
          const size = Math.max(...def.half);
          thirdPersonAt(p.x, p.y + def.half[1] + 1.2, p.z, this.yaw, Math.min(this.pitch, 0.6) - 0.12, size * 2.4 + 4, 0);
        }
      } else {
        cam.position.set(this.renderPos.x, this.renderPos.y + 1.6, this.renderPos.z);
        cam.rotation.set(this.pitch, this.yaw, 0);
      }
    } else {
      const eye = this.renderPos.y + (this.pred.crouch && this.predicting ? PLAYER.crouchEyeHeight : (s.crouch ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight));
      if (this.thirdPerson || mode === 'glide') {
        thirdPersonAt(this.renderPos.x, eye + 0.1, this.renderPos.z, this.yaw, this.pitch, mode === 'glide' ? 6 : 3.2, mode === 'glide' ? 0 : 0.6);
        if (mode === 'glide') fov += 8;
      } else {
        cam.position.set(this.renderPos.x, eye, this.renderPos.z);
        cam.rotation.set(this.pitch, this.yaw, 0);
        showVm = true;
      }
    }
    // shake
    if (this.shake > 0.001) {
      cam.rotation.x += (Math.random() - 0.5) * this.shake * 0.05;
      cam.rotation.y += (Math.random() - 0.5) * this.shake * 0.05;
      this.shake *= Math.exp(-dt * 6);
    }
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = lerp(cam.fov, fov, Math.min(1, dt * 14)); cam.updateProjectionMatrix(); }

    // viewmodel
    const held = this.inv?.hotbar[this.slot];
    const def = held ? ITEM[held.item] : undefined;
    const idx = def ? ITEMS.indexOf(def) : -1;
    const zoom = this.zoom();
    showVm = showVm && !this.anyPanel() && idx >= 0 && zoom < 4 && mode !== 'glide';
    if (idx !== this.vmIdx) { this.vmIdx = idx; this.vmMesh.geometry = (idx >= 0 ? weaponGeometry(idx) : null) ?? new THREE.BufferGeometry(); }
    this.vmMesh.visible = showVm;
    if (showVm) {
      const aim = zoom > 1;
      const speed = Math.hypot(s.vx, s.vz);
      this.vmBob += dt * (speed > 0.5 ? 2 + speed * 1.4 : 0);
      const bob = aim ? 0.15 : 1;
      this.vmKick = Math.max(0, this.vmKick - dt * 6);
      const reload = s.reloadProg > 0 ? Math.sin(s.reloadProg * Math.PI) : 0;
      this.vmMesh.position.set(
        (aim ? 0 : 0.2) + Math.sin(this.vmBob) * 0.012 * bob,
        (aim ? -0.085 : -0.2) + Math.abs(Math.cos(this.vmBob)) * 0.01 * bob - reload * 0.15,
        (aim ? -0.32 : -0.42) + this.vmKick * 0.06,
      );
      this.vmMesh.rotation.set(this.vmKick * 0.12 + reload * 0.6, 0, reload * 0.3);
      this.vmCamera.fov = aim ? 40 : 60;
      this.vmCamera.updateProjectionMatrix();
    }
  }

  private updateTarget(): void {
    this.target = null;
    const fb = this.latest;
    if (!fb || this.selfMode === 'dead' || this.selfMode === 'spectate' || this.selfMode === 'vehicle' || this.selfMode === 'glide') return;
    const ex = this.renderPos.x, ey = this.renderPos.y + PLAYER.eyeHeight, ez = this.renderPos.z;
    const f = fwd(this.yaw, this.pitch, tmpV2);
    let best = -1;
    for (const o of fb.objects.values()) {
      if (o.kind !== OBJ.loot && o.kind !== OBJ.deathcrate && o.kind !== OBJ.airdrop) continue;
      const dx = o.x - ex, dy = o.y + 0.3 - ey, dz = o.z - ez;
      const d = Math.hypot(dx, dy, dz);
      if (d > 3.8) continue;
      const dot = (dx * f.x + dy * f.y + dz * f.z) / Math.max(0.01, d);
      const score = dot * 2 - d * 0.15;
      if (dot < 0.55 || score <= best) continue;
      best = score;
      if (o.kind === OBJ.loot) {
        const def = ITEMS[o.item];
        this.target = { kind: 'loot', id: o.id, label: `Pick up ${def?.name ?? 'item'}${o.count > 1 ? ` ×${o.count}` : ''}` };
      } else this.target = { kind: 'container', id: o.id, label: o.kind === OBJ.airdrop ? 'Open supply crate' : `Search crate (${o.count} items)` };
    }
    if (this.target) return;
    let bd = Infinity;
    for (const v of fb.vehicles.values()) {
      if (v.flags & VF.destroyed) continue;
      const def = VEHICLES[VEHICLE_TYPES[v.type]!];
      const d = Math.hypot(v.x - this.renderPos.x, v.y - this.renderPos.y, v.z - this.renderPos.z);
      if (d > Math.max(...def.half) + 2.6 || d >= bd || !v.seats.some((s) => s === 0)) continue;
      bd = d;
      this.target = { kind: 'vehicle', id: v.id, label: `Enter ${def.name}${v.seats.every((s) => s === 0) ? ' (drive)' : ''}` };
    }
  }

  private updateSpectatorInput(): void {
    const spect = this.selfMode === 'spectate';
    const lmb = this.input.lmb, rmb = this.input.rmb, space = this.input.down('Space');
    if (spect && this.transport && this.input.locked) {
      if (lmb && !this.prevLmb) this.transport.send({ t: 'cmd', c: 'specNext' });
      if (rmb && !this.prevRmb) this.transport.send({ t: 'cmd', c: 'specPrev' });
      if (space && !this.prevSpace && this.latest?.s.self.spectate) this.transport.send({ t: 'cmd', c: 'specFree' });
    }
    this.prevLmb = lmb; this.prevRmb = rmb; this.prevSpace = space;
  }

  // ------------------------------------------------------------------ overlays
  private groundLoot(): GroundEntry[] {
    const out: GroundEntry[] = [];
    const fb = this.latest;
    if (!fb) return out;
    const ex = this.renderPos.x, ey = this.renderPos.y + PLAYER.eyeHeight, ez = this.renderPos.z;
    for (const o of fb.objects.values()) {
      if (o.kind !== OBJ.loot) continue;
      if (Math.hypot(o.x - ex, o.y - ey, o.z - ez) > 4) continue;
      const def = ITEMS[o.item];
      if (def) out.push({ id: o.id, stack: { item: def.id, count: o.count } as ItemStack });
    }
    return out;
  }

  markers() {
    const s = this.latest?.s;
    const g = s?.g;
    const vp = this.viewPoint();
    return {
      me: { x: vp.x, z: vp.z, yaw: this.yaw },
      storm: g && g.stormR < 5000 ? { x: g.stormX, z: g.stormZ, r: g.stormR, tx: g.stormTX, tz: g.stormTZ, tr: g.stormTR } : null,
      airdrops: s ? s.objects.filter((o) => o.kind === OBJ.airdrop).map((o) => ({ x: o.x, z: o.z })) : [],
      vehicles: s ? s.vehicles.filter((v) => !(v.flags & VF.destroyed)).map((v) => ({ x: v.x, z: v.z })) : [],
      ping: this.mapView.ping,
    };
  }

  private hudData(): HudData {
    const s = this.latest!.s;
    const self = s.self, g = s.g;
    const inv = this.inv;
    const mode = this.selfMode;
    const held = inv?.hotbar[this.slot] ?? null;
    const def = held ? itemDef(held.item) : null;
    const w = def?.weapon;
    const vp = this.viewPoint();
    const dz = Math.hypot(vp.x - g.stormTX, vp.z - g.stormTZ) - g.stormTR;
    const outside = Math.hypot(vp.x - g.stormX, vp.z - g.stormZ) > g.stormR;
    let vehicle: HudData['vehicle'] = null;
    if (mode === 'vehicle' && this.selfVehicle) {
      const v = this.latest!.vehicles.get(this.selfVehicle);
      if (v) {
        const vd = VEHICLES[VEHICLE_TYPES[v.type]!];
        const seat = vd.seats[this.selfSeat];
        vehicle = {
          name: vd.name, speed: Math.hypot(v.vx, v.vy, v.vz), hull: v.hull, hullMax: vd.hull, fuel: v.fuel,
          seat: this.selfSeat === 0 ? 'Driver (F to leave, X to switch seat)' : seat?.canShoot ? 'Gunner seat (you can shoot)' : 'Passenger',
        };
      }
    }
    let spectate: HudData['spectate'] = null;
    if (mode === 'spectate' || (mode === 'dead' && !this.deathAt)) {
      spectate = self.spectate
        ? { name: this.names.get(self.spectate)?.name ?? `#${self.spectate}`, hint: 'Left click: next · Right click: previous · Space: free camera' }
        : { name: 'Free camera', hint: 'WASD fly · Space up · Shift down · Left click: follow a player' };
    } else if (mode === 'dead') spectate = { name: 'Eliminated', hint: 'Switching to spectator…' };
    let progress: HudData['progress'] = null;
    if (self.useItem >= 0) progress = { label: `Using ${ITEMS[self.useItem]?.name ?? 'item'} (fire to cancel)`, frac: self.useProg };
    else if (self.reloadProg > 0) progress = { label: 'Reloading', frac: self.reloadProg };
    let spread = 0;
    if (w) {
      const m = held ? weaponMods(held) : null;
      const base = this.zoom() > 1 ? w.spread.ads : w.spread.hip;
      spread = base * (m?.spread ?? 1) * (1 + Math.min(1, Math.hypot(self.vx, self.vz) / 6) * 0.8);
    }
    const prompt = this.target && !this.inventoryUI.open ? `E|${this.target.label}` : null;
    const xp = self.xp;
    const net = `${Math.round(this.fps)} fps · ${(this.transport?.bytesPerSec ?? 0) / 1024 | 0} KB/s · ${this.transport?.kind ?? ''} · chunks ${this.chunks?.loadedCount ?? 0} · ents ${this.players.size}/${this.vehicles.size}/${this.objects.size} · pending ${this.pending.length} · ${this.predicting ? 'predicting' : 'interpolating'}`;
    return {
      yaw: this.yaw, x: vp.x, z: vp.z,
      health: self.health, boost: self.boost,
      vestDur: self.vestDur, vestMax: inv?.vest ? itemDef(inv.vest.item).armor?.durability ?? 100 : 100,
      helmetDur: self.helmetDur, helmetMax: inv?.helmet ? itemDef(inv.helmet.item).armor?.durability ?? 100 : 100,
      stamina: self.stamina, staminaMax: maxStamina(traitLevel(xp[0] ?? 0)), breath: self.breath, breathMax: PLAYER.maxBreath,
      underwater: !!this.chunks && mode === 'swim' && headUnderwater(this.chunks.world, this.pred),
      carry: inv ? carryWeight(inv) : 0, carryLimit: inv ? carryLimit(inv) : PLAYER.baseCarryKg,
      alive: g.alive, total: g.total, kills: self.kills,
      inv, slot: this.slot, ammo: self.ammo, reserve: reserveFor(inv, this.slot),
      xp,
      stormTimer: g.stormTimer, stormShrinking: !!g.stormShrinking, stormStage: g.stormStage, stormDmg: g.stormDmg, outsideStorm: outside, distToZone: Math.max(0, dz),
      prompt, progress, vehicle, spectate,
      scope: this.zoom() >= 4 && !this.thirdPerson, spread, showCrosshair: mode !== 'glide',
      flash: self.flash, map: this.markers(), net, ping: this.mapView.ping,
    };
  }

  // ------------------------------------------------------------------ render
  private resize(): void {
    const w = window.innerWidth, hgt = window.innerHeight;
    this.renderer.setSize(w, hgt, false);
    this.camera.aspect = w / hgt;
    this.camera.updateProjectionMatrix();
    this.vmCamera.aspect = w / hgt;
    this.vmCamera.updateProjectionMatrix();
    this.effects?.resize(this.renderer.domElement.height, this.camera.fov);
  }

  private render(): void {
    const r = this.renderer;
    r.clear();
    if (!this.inGame && !this.latest) {
      // menu backdrop: slowly orbit an empty sky
      this.camera.rotation.set(0.15, env.uTime.value * 0.03, 0);
      this.env.update(0.016, {
        dayTime: 0.62, weather: 1, intensity: 0.3, fog: 0, windX: 3, windZ: 1, stormX: 0, stormZ: 0, stormR: 1e5, stormTX: 0, stormTZ: 0, stormTR: 1e5, viewDistance: 200,
      }, this.camera.position);
    }
    r.render(this.scene, this.camera);
    if (this.vmMesh.visible && this.inGame) {
      r.clearDepth();
      r.render(this.vmScene, this.vmCamera);
    }
  }

  /** Small state summary for automated checks. */
  debugState() {
    const s = this.latest?.s;
    return {
      phase: this.phase, inGame: this.inGame, loading: this.loading, mode: this.selfMode, myId: this.myId,
      alive: s?.g.alive ?? 0, total: s?.g.total ?? 0, health: s?.self.health ?? 0, kills: s?.self.kills ?? 0,
      x: this.renderPos.x, y: this.renderPos.y, z: this.renderPos.z, fps: Math.round(this.fps), chunks: this.chunks?.loadedCount ?? 0,
      players: this.players.size, vehicles: this.vehicles.size, objects: this.objects.size, snapshots: this.stats.snapshots, errors: this.stats.errors,
      vehicle: this.selfVehicle, spectate: s?.self.spectate ?? 0, storm: s ? { x: s.g.stormX, z: s.g.stormZ, r: s.g.stormR } : null,
      predicting: this.predicting, pending: this.pending.length, results: this.screens.isOpen && this.phase === 'ended',
    };
  }
}
