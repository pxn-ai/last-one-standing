import * as THREE from 'three';
import { VEHICLES, VEHICLE_TYPES, ITEMS, type VehicleType, type WeaponClass } from '@los/shared';

/** Box list entry: min corner, max corner, colour. */
export type Box = [number, number, number, number, number, number, number | string];

const tmpColor = new THREE.Color();
/** Merge axis-aligned boxes into one flat-shaded, vertex-coloured geometry. */
export function boxGeometry(boxes: Box[]): THREE.BufferGeometry {
  const pos: number[] = [], nrm: number[] = [], col: number[] = [];
  const faces: [number[], number[][]][] = [
    [[1, 0, 0], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 0], [1, 1, 1], [1, 0, 1]]],
    [[-1, 0, 0], [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 1], [0, 1, 0], [0, 0, 0]]],
    [[0, 1, 0], [[0, 1, 0], [0, 1, 1], [1, 1, 1], [0, 1, 0], [1, 1, 1], [1, 1, 0]]],
    [[0, -1, 0], [[0, 0, 1], [0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 0], [1, 0, 1]]],
    [[0, 0, 1], [[1, 0, 1], [1, 1, 1], [0, 1, 1], [1, 0, 1], [0, 1, 1], [0, 0, 1]]],
    [[0, 0, -1], [[0, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 0], [1, 1, 0], [1, 0, 0]]],
  ];
  for (const [x0, y0, z0, x1, y1, z1, c] of boxes) {
    tmpColor.set(c as THREE.ColorRepresentation);
    for (const [n, vs] of faces) {
      for (const v of vs) {
        pos.push(v[0] ? x1 : x0, v[1] ? y1 : y0, v[2] ? z1 : z0);
        nrm.push(n[0]!, n[1]!, n[2]!);
        col.push(tmpColor.r, tmpColor.g, tmpColor.b);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

/** Centered box helper: centre (x,y,z), size (w,h,d). */
export const cbox = (x: number, y: number, z: number, w: number, h: number, d: number, c: number | string): Box => [x - w / 2, y - h / 2, z - d / 2, x + w / 2, y + h / 2, z + d / 2, c];

export const MODEL_MAT = new THREE.MeshLambertMaterial({ vertexColors: true });
export const MODEL_MAT_EMISSIVE = new THREE.MeshBasicMaterial({ vertexColors: true });
const geoCache = new Map<string, THREE.BufferGeometry>();
const cached = (key: string, f: () => Box[]) => {
  let g = geoCache.get(key);
  if (!g) { g = boxGeometry(f()); geoCache.set(key, g); }
  return g;
};

// ------------------------------------------------------------------ weapons
export function weaponBoxes(cls: WeaponClass | 'throwable' | 'none', color: string): Box[] {
  const metal = '#2b2f33', wood = '#6b4a2b';
  switch (cls) {
    case 'pistol': return [cbox(0, 0, -0.08, 0.05, 0.07, 0.2, color), cbox(0, -0.07, -0.01, 0.045, 0.1, 0.05, metal)];
    case 'smg': return [cbox(0, 0, -0.18, 0.06, 0.09, 0.42, color), cbox(0, -0.09, -0.13, 0.04, 0.12, 0.05, metal), cbox(0, -0.08, 0.0, 0.04, 0.09, 0.05, metal), cbox(0, 0.0, -0.42, 0.025, 0.025, 0.08, metal)];
    case 'ar': return [cbox(0, 0, -0.25, 0.06, 0.09, 0.58, color), cbox(0, -0.1, -0.22, 0.045, 0.16, 0.07, metal), cbox(0, -0.07, 0.05, 0.05, 0.11, 0.06, metal), cbox(0, 0.0, 0.12, 0.055, 0.09, 0.14, color), cbox(0, 0.01, -0.62, 0.025, 0.025, 0.2, metal), cbox(0, 0.065, -0.24, 0.02, 0.03, 0.1, metal)];
    case 'shotgun': return [cbox(0, 0, -0.3, 0.07, 0.08, 0.7, color), cbox(0, -0.05, -0.42, 0.07, 0.05, 0.2, wood), cbox(0, -0.05, 0.12, 0.06, 0.12, 0.18, wood)];
    case 'dmr': return [cbox(0, 0, -0.3, 0.06, 0.08, 0.7, color), cbox(0, -0.04, 0.12, 0.06, 0.12, 0.2, wood), cbox(0, -0.09, -0.2, 0.04, 0.1, 0.06, metal), cbox(0, 0.01, -0.72, 0.025, 0.025, 0.18, metal), cbox(0, 0.08, -0.25, 0.04, 0.05, 0.2, '#111')];
    case 'sniper': return [cbox(0, 0, -0.35, 0.06, 0.08, 0.82, color), cbox(0, -0.04, 0.14, 0.06, 0.13, 0.22, color), cbox(0, 0.01, -0.86, 0.028, 0.028, 0.3, metal), cbox(0, 0.09, -0.28, 0.05, 0.06, 0.3, '#111'), cbox(0, -0.09, -0.15, 0.04, 0.08, 0.06, metal)];
    case 'launcher': return [cbox(0, 0.02, -0.3, 0.12, 0.12, 1.0, color), cbox(0, -0.1, -0.2, 0.05, 0.12, 0.06, metal), cbox(0, 0.02, -0.84, 0.15, 0.15, 0.12, '#3d4a2f')];
    case 'melee': return [cbox(0, 0, 0.02, 0.04, 0.04, 0.16, '#3a2a1a'), cbox(0, 0.0, -0.25, 0.015, 0.09, 0.42, color)];
    case 'throwable': return [cbox(0, 0, -0.05, 0.08, 0.1, 0.08, color), cbox(0, 0.06, -0.05, 0.03, 0.03, 0.03, '#888')];
    default: return [];
  }
}
export function weaponGeometry(itemIndex: number): THREE.BufferGeometry | null {
  const def = ITEMS[itemIndex];
  if (!def) return null;
  const cls = def.weapon ? def.weapon.class : def.kind === 'throwable' ? 'throwable' : 'none';
  if (cls === 'none') return null;
  return cached(`w:${def.id}`, () => weaponBoxes(cls, def.color));
}

// ------------------------------------------------------------------ characters
const SKIN = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac'];
const SHIRT = ['#2e86de', '#e74c3c', '#27ae60', '#8e44ad', '#f39c12', '#16a085', '#d35400', '#2c3e50', '#c0392b', '#7f8c8d', '#1abc9c', '#e67e22'];
export function playerColors(id: number, npc: boolean) {
  if (npc) return { skin: SKIN[id % SKIN.length]!, shirt: '#4b5320', pants: '#3b4220', accent: '#b03a2e' };
  return { skin: SKIN[(id * 7) % SKIN.length]!, shirt: SHIRT[id % SHIRT.length]!, pants: ['#2c3e50', '#34495e', '#4a3c2a', '#1f2a36'][id % 4]!, accent: '#222' };
}

export interface CharacterRig {
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Mesh;
  helmet: THREE.Mesh;
  torso: THREE.Mesh;
  vest: THREE.Mesh;
  armL: THREE.Group; armR: THREE.Group;
  legL: THREE.Group; legR: THREE.Group;
  weapon: THREE.Mesh;
  weaponIdx: number;
  glider: THREE.Mesh;
  phase: number;
}

const VEST_COLORS = ['#000', '#3c5a7a', '#55613f', '#2f3a28'];
const HELM_COLORS = ['#000', '#7a7a7a', '#4f5b3a', '#2a3326'];

export function createCharacter(id: number, npc: boolean): CharacterRig {
  const c = playerColors(id, npc);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const mk = (boxes: Box[]) => new THREE.Mesh(boxGeometry(boxes), MODEL_MAT);
  const torso = mk([cbox(0, 1.12, 0, 0.5, 0.56, 0.28, c.shirt), ...(npc ? [cbox(0.26, 1.28, 0, 0.04, 0.1, 0.29, c.accent)] : [])]);
  const vest = mk([cbox(0, 1.12, 0, 0.54, 0.46, 0.32, '#ffffff')]);
  const head = mk([cbox(0, 0.2, 0, 0.36, 0.36, 0.36, c.skin), cbox(-0.08, 0.22, -0.181, 0.06, 0.05, 0.01, '#222'), cbox(0.08, 0.22, -0.181, 0.06, 0.05, 0.01, '#222'), cbox(0, 0.37, 0.02, 0.37, 0.05, 0.37, npc ? '#2f3a22' : '#3b2a1a')]);
  head.position.y = 1.4;
  const helmet = mk([cbox(0, 0.32, 0.01, 0.42, 0.16, 0.42, '#ffffff'), cbox(0, 0.26, 0.17, 0.42, 0.1, 0.1, '#ffffff')]);
  head.add(helmet);
  const limb = (color: string, len: number, w: number) => {
    const g = new THREE.Group();
    g.add(mk([[-w / 2, -len, -w / 2, w / 2, 0, w / 2, color]]));
    return g;
  };
  const armL = limb(c.shirt, 0.6, 0.16), armR = limb(c.shirt, 0.6, 0.16);
  // hands
  (armL.children[0] as THREE.Mesh).geometry = boxGeometry([[-0.08, -0.48, -0.08, 0.08, 0, 0.08, c.shirt], [-0.075, -0.6, -0.075, 0.075, -0.48, 0.075, c.skin]]);
  (armR.children[0] as THREE.Mesh).geometry = boxGeometry([[-0.08, -0.48, -0.08, 0.08, 0, 0.08, c.shirt], [-0.075, -0.6, -0.075, 0.075, -0.48, 0.075, c.skin]]);
  armL.position.set(-0.33, 1.38, 0); armR.position.set(0.33, 1.38, 0);
  const legL = limb(c.pants, 0.84, 0.22), legR = limb(c.pants, 0.84, 0.22);
  (legL.children[0] as THREE.Mesh).geometry = boxGeometry([[-0.11, -0.76, -0.11, 0.11, 0, 0.11, c.pants], [-0.115, -0.84, -0.14, 0.115, -0.76, 0.12, '#2a1f14']]);
  (legR.children[0] as THREE.Mesh).geometry = boxGeometry([[-0.11, -0.76, -0.11, 0.11, 0, 0.11, c.pants], [-0.115, -0.84, -0.14, 0.115, -0.76, 0.12, '#2a1f14']]);
  legL.position.set(-0.13, 0.84, 0); legR.position.set(0.13, 0.84, 0);
  const weapon = new THREE.Mesh(new THREE.BufferGeometry(), MODEL_MAT);
  weapon.position.set(0, -0.58, -0.08);
  armR.add(weapon);
  const glider = mk([
    cbox(0, 0, 0, 3.6, 0.08, 1.1, '#e67e22'), cbox(0, 0.02, 0, 0.5, 0.1, 1.15, '#f1c40f'), cbox(-1.6, -0.15, 0.2, 0.06, 0.3, 0.5, '#333'), cbox(1.6, -0.15, 0.2, 0.06, 0.3, 0.5, '#333'),
  ]);
  glider.position.set(0, 2.5, 0.1);
  glider.visible = false;
  body.add(torso, vest, head, armL, armR, legL, legR, glider);
  root.traverse((o) => { o.castShadow = false; });
  return { root, body, head, helmet, torso, vest, armL, armR, legL, legR, weapon, weaponIdx: -2, glider, phase: 0 };
}

export function setArmor(rig: CharacterRig, vest: number, helmet: number): void {
  rig.vest.visible = vest > 0;
  if (vest > 0) recolor(rig.vest, VEST_COLORS[vest]!);
  rig.helmet.visible = helmet > 0;
  if (helmet > 0) recolor(rig.helmet, HELM_COLORS[helmet]!);
}
const recolorCache = new WeakMap<THREE.Mesh, string>();
function recolor(m: THREE.Mesh, color: string): void {
  if (recolorCache.get(m) === color) return;
  recolorCache.set(m, color);
  tmpColor.set(color);
  const a = m.geometry.getAttribute('color') as THREE.BufferAttribute;
  for (let i = 0; i < a.count; i++) a.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);
  a.needsUpdate = true;
}

export function setHeld(rig: CharacterRig, itemIndex: number): void {
  if (rig.weaponIdx === itemIndex) return;
  rig.weaponIdx = itemIndex;
  const g = itemIndex >= 0 ? weaponGeometry(itemIndex) : null;
  rig.weapon.geometry = g ?? new THREE.BufferGeometry();
  rig.weapon.rotation.set(-Math.PI / 2, 0, 0);
}

export interface PoseInput {
  speed: number; crouch: boolean; aim: boolean; pitch: number; mode: string; firing: boolean; dt: number; seated: boolean; swim: boolean;
}
/** Procedural animation: walk cycle, crouch, aiming arms, gliding, swimming and sitting. */
export function animateCharacter(rig: CharacterRig, p: PoseInput): void {
  const moving = p.speed > 0.3;
  rig.phase += p.dt * (moving ? Math.min(14, 3 + p.speed * 1.7) : 0);
  const sw = moving ? Math.sin(rig.phase) * Math.min(0.9, p.speed * 0.16) : 0;
  const crouchK = p.crouch ? 1 : 0;
  rig.body.position.y = -0.3 * crouchK;
  rig.legL.rotation.x = sw + crouchK * 0.9; rig.legR.rotation.x = -sw + crouchK * 0.9;
  rig.legL.rotation.z = 0; rig.legR.rotation.z = 0;
  rig.body.rotation.x = p.crouch ? 0.15 : 0;
  rig.glider.visible = p.mode === 'glide';
  rig.head.rotation.x = p.pitch * 0.6;
  const hasGun = rig.weaponIdx >= 0;
  if (p.mode === 'glide') {
    rig.armL.rotation.set(Math.PI, 0, 0.25); rig.armR.rotation.set(Math.PI, 0, -0.25);
    rig.legL.rotation.x = 0.25; rig.legR.rotation.x = 0.15;
  } else if (p.swim) {
    rig.body.rotation.x = 0.9;
    rig.armL.rotation.set(Math.PI / 2 + Math.sin(rig.phase) * 0.8, 0, 0.3);
    rig.armR.rotation.set(Math.PI / 2 - Math.sin(rig.phase) * 0.8, 0, -0.3);
  } else if (p.seated) {
    rig.legL.rotation.x = 1.4; rig.legR.rotation.x = 1.4;
    rig.armL.rotation.set(1.2 + p.pitch, 0, 0); rig.armR.rotation.set(1.2 + p.pitch, 0, 0);
  } else if (hasGun) {
    const a = Math.PI / 2 + p.pitch - (p.aim ? 0 : 0.25) + (p.firing ? 0.04 : 0);
    rig.armR.rotation.set(a, 0, 0);
    rig.armL.rotation.set(a - 0.05, 0, 0.55);
  } else {
    rig.armL.rotation.set(-sw * 0.8, 0, 0.06); rig.armR.rotation.set(sw * 0.8, 0, -0.06);
  }
}

// ------------------------------------------------------------------ vehicles
export interface VehicleModel { root: THREE.Group; wheels: THREE.Object3D[]; steerWheels: THREE.Object3D[]; rotor: THREE.Object3D | null; tail: THREE.Object3D | null; smokeAt: THREE.Vector3 }

/** Vehicle models are built in vehicle local space: x right is -x in Rapier terms, z forward (+z). */
export function createVehicle(type: VehicleType): VehicleModel {
  const d = VEHICLES[type];
  const [hx, hy, hz] = d.half;
  const { body, trim, glass } = d.colors;
  const b: Box[] = [];
  let rotor: THREE.Object3D | null = null, tail: THREE.Object3D | null = null;
  switch (type) {
    case 'dirt_bike':
      b.push(cbox(0, 0.55, 0.05, 0.22, 0.3, 1.2, body), cbox(0, 0.78, -0.35, 0.26, 0.1, 0.6, '#222'), cbox(0, 0.9, 0.7, 0.6, 0.05, 0.05, trim), cbox(0, 0.62, 0.75, 0.08, 0.5, 0.08, '#555'), cbox(0, 0.45, 0.2, 0.25, 0.25, 0.35, '#444'));
      break;
    case 'sedan':
      b.push(cbox(0, 0.45, 0, hx * 2, 0.5, hz * 2, body), cbox(0, 0.92, -0.25, hx * 1.8, 0.45, 2.3, glass), cbox(0, 1.16, -0.25, hx * 1.7, 0.06, 2.1, body),
        cbox(0, 0.42, hz, hx * 1.9, 0.16, 0.06, trim), cbox(-0.6, 0.55, hz + 0.01, 0.3, 0.12, 0.03, '#fff6c0'), cbox(0.6, 0.55, hz + 0.01, 0.3, 0.12, 0.03, '#fff6c0'), cbox(-0.6, 0.55, -hz - 0.01, 0.3, 0.12, 0.03, '#c0392b'), cbox(0.6, 0.55, -hz - 0.01, 0.3, 0.12, 0.03, '#c0392b'));
      break;
    case 'truck_4x4':
      b.push(cbox(0, 0.75, 0, hx * 2, 0.6, hz * 2, body), cbox(0, 1.35, 0.55, hx * 1.9, 0.6, 1.6, glass), cbox(0, 1.67, 0.55, hx * 1.95, 0.06, 1.7, body), cbox(0, 1.25, -1.35, hx * 2, 0.4, 0.06, body), cbox(-hx, 1.25, -1.35, 0.06, 0.4, 2.2, body), cbox(hx, 1.25, -1.35, 0.06, 0.4, 2.2, body),
        cbox(0, 0.7, hz + 0.05, hx * 2, 0.3, 0.12, trim), cbox(-0.7, 0.9, hz + 0.02, 0.3, 0.15, 0.03, '#fff6c0'), cbox(0.7, 0.9, hz + 0.02, 0.3, 0.15, 0.03, '#fff6c0'));
      break;
    case 'armored':
      b.push(cbox(0, 0.95, 0, hx * 2, 1.0, hz * 2, body), cbox(0, 1.6, 0.6, hx * 1.8, 0.4, 1.6, body), cbox(-0.5, 1.62, 1.41, 0.6, 0.2, 0.02, glass), cbox(0.5, 1.62, 1.41, 0.6, 0.2, 0.02, glass),
        cbox(0, 2.0, -0.6, 0.6, 0.3, 0.6, trim), cbox(0, 2.1, -0.1, 0.1, 0.1, 0.9, '#111'), cbox(0, 0.75, hz + 0.05, hx * 2, 0.3, 0.12, trim));
      break;
    case 'speedboat':
      b.push(cbox(0, 0.3, -0.2, hx * 2, 0.5, hz * 1.7, body), cbox(0, 0.3, hz * 0.8, hx * 1.2, 0.5, 0.9, body), cbox(0, 0.3, hz * 1.05, hx * 0.5, 0.45, 0.5, body),
        cbox(0, 0.1, -0.2, hx * 2.02, 0.12, hz * 1.72, trim), cbox(0, 0.85, 0.7, hx * 1.6, 0.4, 0.06, glass), cbox(0, 0.45, -hz + 0.1, 0.5, 0.5, 0.3, '#333'));
      break;
    case 'helicopter': {
      b.push(cbox(0, 0.9, 0.3, hx * 2, 1.3, 2.4, body), cbox(0, 1.05, 1.45, hx * 1.8, 0.9, 0.3, glass), cbox(0, 1.1, -1.8, 0.35, 0.35, 2.6, body), cbox(0, 1.6, 0.2, 0.5, 0.3, 0.8, trim),
        cbox(-0.7, 0.05, 0.3, 0.1, 0.1, 2.4, '#333'), cbox(0.7, 0.05, 0.3, 0.1, 0.1, 2.4, '#333'), cbox(-0.7, 0.25, 0.7, 0.06, 0.35, 0.06, '#333'), cbox(0.7, 0.25, 0.7, 0.06, 0.35, 0.06, '#333'),
        cbox(0, 1.6, -3.05, 0.08, 0.8, 0.5, body));
      const r = new THREE.Mesh(boxGeometry([cbox(0, 0, 0, 9, 0.05, 0.3, '#222'), cbox(0, 0, 0, 0.3, 0.05, 9, '#222'), cbox(0, -0.15, 0, 0.2, 0.3, 0.2, '#333')]), MODEL_MAT);
      r.position.set(0, 1.95, 0.2); rotor = r;
      const t = new THREE.Mesh(boxGeometry([cbox(0, 0, 0, 0.05, 1.4, 0.15, '#222')]), MODEL_MAT);
      t.position.set(0.25, 1.4, -3.0); tail = t;
      break;
    }
  }
  const root = new THREE.Group();
  const chassis = new THREE.Mesh(boxGeometry(b), MODEL_MAT);
  // models are authored with +x = right of the driver; vehicle local space has right = -x
  chassis.scale.x = -1;
  root.add(chassis);
  chassis.position.y = -hy;
  const wheels: THREE.Object3D[] = [], steerWheels: THREE.Object3D[] = [];
  for (const w of d.wheels) {
    const pivot = new THREE.Group();
    const width = type === 'dirt_bike' ? 0.12 : 0.28;
    const wheel = new THREE.Mesh(boxGeometry([cbox(0, 0, 0, width, w.radius * 2, w.radius * 2, '#1d1d1d'), cbox(0, 0, 0, width + 0.02, w.radius, w.radius, '#888')]), MODEL_MAT);
    pivot.add(wheel);
    pivot.position.set(type === 'dirt_bike' ? 0 : w.x, -d.suspension.rest - hy * 0.2, w.z);
    if (type === 'dirt_bike' && w.x > 0) continue; // two visual wheels for the bike
    root.add(pivot);
    wheels.push(wheel);
    if (w.steer) steerWheels.push(pivot);
  }
  if (rotor) { rotor.position.y -= hy; root.add(rotor); }
  if (tail) { tail.position.y -= hy; root.add(tail); }
  return { root, wheels, steerWheels, rotor, tail, smokeAt: new THREE.Vector3(0, hy, hz * 0.7) };
}

export const VEHICLE_NAMES = VEHICLE_TYPES.map((t) => VEHICLES[t].name);

// ------------------------------------------------------------------ world objects
export function crateGeometry(kind: 'death' | 'airdrop'): THREE.BufferGeometry {
  return cached(`crate:${kind}`, () => kind === 'airdrop'
    ? [cbox(0, 0.5, 0, 1.2, 1.0, 1.2, '#2c5aa0'), cbox(0, 0.5, 0, 1.24, 0.14, 1.24, '#f1c40f'), cbox(0, 0.5, 0, 0.14, 1.04, 1.24, '#f1c40f')]
    : [cbox(0, 0.3, 0, 0.9, 0.6, 0.6, '#8a6a3e'), cbox(0, 0.62, 0, 0.94, 0.06, 0.64, '#5a4325'), cbox(0, 0.3, 0.301, 0.3, 0.2, 0.01, '#c0392b')]);
}
export function parachuteGeometry(): THREE.BufferGeometry {
  return cached('chute', () => {
    const b: Box[] = [];
    for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) {
      const r = Math.hypot(i, j);
      if (r > 3.3) continue;
      b.push(cbox(i * 0.8, 7 - r * r * 0.12, j * 0.8, 0.82, 0.12, 0.82, (i + j) % 2 ? '#e74c3c' : '#ecf0f1'));
    }
    for (const [x, z] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) for (let k = 1; k < 6; k++) b.push(cbox(x! * k / 6, 1 + k, z! * k / 6, 0.04, 1, 0.04, '#ddd'));
    return b;
  });
}
export function grenadeGeometry(kind: number): THREE.BufferGeometry {
  return cached(`gren:${kind}`, () => [cbox(0, 0, 0, 0.14, 0.18, 0.14, ['#3d5229', '#9aa', '#ddd', '#d35400', '#444'][kind] ?? '#3d5229'), cbox(0, 0.11, 0, 0.05, 0.05, 0.05, '#888')]);
}
export function rocketGeometry(): THREE.BufferGeometry {
  return cached('rocket', () => [cbox(0, 0, 0, 0.1, 0.1, 0.7, '#5b6b3a'), cbox(0, 0, -0.38, 0.07, 0.07, 0.1, '#c0392b')]);
}
/** Generic small loot box (instanced; colour per instance). */
export function lootGeometry(): THREE.BufferGeometry {
  return cached('loot', () => [cbox(0, 0.18, 0, 0.36, 0.26, 0.36, '#ffffff'), cbox(0, 0.33, 0, 0.2, 0.05, 0.2, '#dddddd')]);
}
