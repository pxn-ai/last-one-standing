import * as THREE from 'three';
import { RAPIER, TerrainColliders, IS_SOLID, type VoxelWorld } from '@los/shared';

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpS = new THREE.Vector3();
const tmpP = new THREE.Vector3();
const tmpC = new THREE.Color();

/** Small solid cubes (sparks, chips, blood, splashes) on one InstancedMesh. */
class CubeParticles {
  readonly mesh: THREE.InstancedMesh;
  private n = 0;
  private px: Float32Array; private v: Float32Array; private life: Float32Array; private max: Float32Array; private size: Float32Array; private grav: Float32Array;
  constructor(readonly cap: number) {
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffffff }), cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.px = new Float32Array(cap * 3); this.v = new Float32Array(cap * 3);
    this.life = new Float32Array(cap); this.max = new Float32Array(cap); this.size = new Float32Array(cap); this.grav = new Float32Array(cap);
  }
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, color: THREE.ColorRepresentation, grav = 1): void {
    let i = this.n;
    if (i >= this.cap) i = Math.floor(Math.random() * this.cap); else this.n++;
    this.px[i * 3] = x; this.px[i * 3 + 1] = y; this.px[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.life[i] = life; this.max[i] = life; this.size[i] = size; this.grav[i] = grav;
    tmpC.set(color);
    this.mesh.setColorAt(i, tmpC);
  }
  update(dt: number, world: VoxelWorld): void {
    for (let i = 0; i < this.n; i++) {
      this.life[i]! -= dt;
      if (this.life[i]! <= 0) {
        const last = --this.n;
        if (i !== last) {
          for (let k = 0; k < 3; k++) { this.px[i * 3 + k] = this.px[last * 3 + k]!; this.v[i * 3 + k] = this.v[last * 3 + k]!; }
          this.life[i] = this.life[last]!; this.max[i] = this.max[last]!; this.size[i] = this.size[last]!; this.grav[i] = this.grav[last]!;
          this.mesh.getColorAt(last, tmpC); this.mesh.setColorAt(i, tmpC);
          i--;
        }
        continue;
      }
      const o = i * 3;
      this.v[o + 1]! -= 9.81 * this.grav[i]! * dt;
      const nx = this.px[o]! + this.v[o]! * dt, ny = this.px[o + 1]! + this.v[o + 1]! * dt, nz = this.px[o + 2]! + this.v[o + 2]! * dt;
      if (this.grav[i]! > 0 && IS_SOLID[world.getBlock(nx, ny, nz)]) {
        this.v[o]! *= 0.4; this.v[o + 1] = -this.v[o + 1]! * 0.3; this.v[o + 2]! *= 0.4;
      } else { this.px[o] = nx; this.px[o + 1] = ny; this.px[o + 2] = nz; }
      const k = Math.min(1, this.life[i]! / (this.max[i]! * 0.3));
      const s = this.size[i]! * k;
      tmpM.compose(tmpP.set(this.px[o]!, this.px[o + 1]!, this.px[o + 2]!), tmpQ.identity(), tmpS.set(s, s, s));
      this.mesh.setMatrixAt(i, tmpM);
    }
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

/** Soft round billboards (smoke, fire glow, flashes, dust) as GPU points with per-particle size/alpha. */
class SoftParticles {
  readonly points: THREE.Points;
  private n = 0;
  private pos: Float32Array; private col: Float32Array; private sa: Float32Array; // size, alpha
  private v: Float32Array; private life: Float32Array; private max: Float32Array; private grow: Float32Array; private a0: Float32Array; private s0: Float32Array; private rise: Float32Array;
  constructor(readonly cap: number, additive: boolean) {
    this.pos = new Float32Array(cap * 3); this.col = new Float32Array(cap * 3); this.sa = new Float32Array(cap * 2);
    this.v = new Float32Array(cap * 3); this.life = new Float32Array(cap); this.max = new Float32Array(cap); this.grow = new Float32Array(cap); this.a0 = new Float32Array(cap); this.s0 = new Float32Array(cap); this.rise = new Float32Array(cap);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('sa', new THREE.BufferAttribute(this.sa, 2).setUsage(THREE.DynamicDrawUsage));
    const m = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { uScale: { value: 600 } },
      vertexShader: /* glsl */ `in vec3 color; in vec2 sa; uniform float uScale; out vec3 vC; out float vA;
        void main(){ vC = color; vA = sa.y; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp(sa.x * uScale / max(0.1, -mv.z), 1.0, 900.0); }`,
      fragmentShader: /* glsl */ `in vec3 vC; in float vA; out vec4 o;
        void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d); if (r > 0.5) discard;
          // chunky, pixel-ish falloff in 4 steps
          float a = floor((1.0 - r * 2.0) * 4.0 + 0.999) / 4.0; o = vec4(vC, vA * a); }`,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
  }
  setScale(h: number, fov: number): void { (this.points.material as THREE.ShaderMaterial).uniforms.uScale!.value = h / (2 * Math.tan((fov * Math.PI) / 360)); }
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, grow: number, color: THREE.ColorRepresentation, alpha: number, rise = 0): void {
    let i = this.n;
    if (i >= this.cap) i = Math.floor(Math.random() * this.cap); else this.n++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    tmpC.set(color);
    this.col[i * 3] = tmpC.r; this.col[i * 3 + 1] = tmpC.g; this.col[i * 3 + 2] = tmpC.b;
    this.life[i] = life; this.max[i] = life; this.grow[i] = grow; this.a0[i] = alpha; this.s0[i] = size; this.rise[i] = rise;
    this.sa[i * 2] = size; this.sa[i * 2 + 1] = alpha;
  }
  update(dt: number, wx: number, wz: number): void {
    for (let i = 0; i < this.n; i++) {
      this.life[i]! -= dt;
      if (this.life[i]! <= 0) {
        const l = --this.n;
        if (i !== l) {
          for (let k = 0; k < 3; k++) { this.pos[i * 3 + k] = this.pos[l * 3 + k]!; this.v[i * 3 + k] = this.v[l * 3 + k]!; this.col[i * 3 + k] = this.col[l * 3 + k]!; }
          this.life[i] = this.life[l]!; this.max[i] = this.max[l]!; this.grow[i] = this.grow[l]!; this.a0[i] = this.a0[l]!; this.s0[i] = this.s0[l]!; this.rise[i] = this.rise[l]!;
          i--;
        }
        continue;
      }
      const o = i * 3;
      const drag = Math.exp(-dt * 1.5);
      this.v[o]! = this.v[o]! * drag + wx * 0.15 * dt; this.v[o + 2]! = this.v[o + 2]! * drag + wz * 0.15 * dt;
      this.v[o + 1]! = this.v[o + 1]! * drag + this.rise[i]! * dt;
      this.pos[o]! += this.v[o]! * dt; this.pos[o + 1]! += this.v[o + 1]! * dt; this.pos[o + 2]! += this.v[o + 2]! * dt;
      const t = 1 - this.life[i]! / this.max[i]!;
      this.sa[i * 2] = this.s0[i]! + this.grow[i]! * t;
      this.sa[i * 2 + 1] = this.a0[i]! * Math.min(1, (1 - t) * 2.5) * Math.min(1, t * 12 + 0.3);
    }
    const g = this.points.geometry;
    g.setDrawRange(0, this.n);
    g.getAttribute('position').needsUpdate = true; g.getAttribute('color').needsUpdate = true; g.getAttribute('sa').needsUpdate = true;
  }
}

interface Tracer { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; gs: number; color: THREE.Color; len: number }

/** Bullet tracers integrated with gravity, stopped by terrain. */
class Tracers {
  readonly lines: THREE.LineSegments;
  private list: Tracer[] = [];
  private pos = new Float32Array(600 * 6);
  private col = new Float32Array(600 * 6);
  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.lines.frustumCulled = false;
  }
  add(x: number, y: number, z: number, dx: number, dy: number, dz: number, speed: number, gs: number, color: string): void {
    if (this.list.length >= 600) this.list.shift();
    // skip the first few metres so the tracer starts in front of the muzzle
    this.list.push({ x: x + dx * 1.5, y: y + dy * 1.5, z: z + dz * 1.5, vx: dx * speed, vy: dy * speed, vz: dz * speed, life: speed > 200 ? 1.4 : 4, gs, color: new THREE.Color(color), len: speed > 200 ? Math.min(14, speed * 0.018) : 1.2 });
  }
  update(dt: number, world: VoxelWorld): void {
    let n = 0;
    this.list = this.list.filter((t) => {
      t.life -= dt;
      if (t.life <= 0) return false;
      const steps = 3;
      for (let s = 0; s < steps; s++) {
        const h = dt / steps;
        t.vy -= 9.81 * t.gs * h;
        const nx = t.x + t.vx * h, ny = t.y + t.vy * h, nz = t.z + t.vz * h;
        const d = Math.hypot(nx - t.x, ny - t.y, nz - t.z);
        const hit = world.raycast(t.x, t.y, t.z, t.vx, t.vy, t.vz, d);
        if (hit) return false;
        t.x = nx; t.y = ny; t.z = nz;
      }
      return true;
    });
    for (const t of this.list) {
      const sp = Math.hypot(t.vx, t.vy, t.vz) || 1;
      const o = n * 6;
      this.pos[o] = t.x; this.pos[o + 1] = t.y; this.pos[o + 2] = t.z;
      this.pos[o + 3] = t.x - (t.vx / sp) * t.len; this.pos[o + 4] = t.y - (t.vy / sp) * t.len; this.pos[o + 5] = t.z - (t.vz / sp) * t.len;
      this.col[o] = t.color.r; this.col[o + 1] = t.color.g; this.col[o + 2] = t.color.b;
      this.col[o + 3] = t.color.r * 0.15; this.col[o + 4] = t.color.g * 0.15; this.col[o + 5] = t.color.b * 0.15;
      n++;
    }
    const g = this.lines.geometry;
    g.setDrawRange(0, n * 2);
    g.getAttribute('position').needsUpdate = true; g.getAttribute('color').needsUpdate = true;
  }
}

interface DebrisBody { body: RAPIER.RigidBody; life: number; size: number }

/**
 * Client-side Rapier world for cosmetic rigid bodies: blocks knocked out of the world and the
 * voxel "block scatter" when a player is eliminated. Terrain colliders are built from the same
 * local voxel data around wherever debris exists.
 */
class Debris {
  readonly mesh: THREE.InstancedMesh;
  private rw: RAPIER.World;
  private terrain: TerrainColliders;
  private list: DebrisBody[] = [];
  constructor(world: VoxelWorld, readonly cap = 360) {
    this.rw = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.terrain = new TerrainColliders(this.rw, world);
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffffff }), cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
  }
  markDirty(x: number, z: number): void { this.terrain.markDirty(x, z); }
  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, color: THREE.ColorRepresentation, life = 7): void {
    if (this.list.length >= this.cap) { const old = this.list.shift()!; this.rw.removeRigidBody(old.body); }
    this.terrain.ensure(x, z, 1);
    const body = this.rw.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinvel(vx, vy, vz)
      .setAngvel({ x: (Math.random() - 0.5) * 10, y: (Math.random() - 0.5) * 10, z: (Math.random() - 0.5) * 10 }).setLinearDamping(0.1).setAngularDamping(0.4).setCcdEnabled(size < 0.3));
    this.rw.createCollider(RAPIER.ColliderDesc.cuboid(size / 2, size / 2, size / 2).setDensity(600).setFriction(0.8).setRestitution(0.2), body);
    this.list.push({ body, life: life + Math.random() * 2, size });
    tmpC.set(color);
    this.mesh.setColorAt(this.list.length - 1, tmpC);
  }
  update(dt: number): void {
    if (!this.list.length) { this.mesh.count = 0; return; }
    this.rw.timestep = Math.min(dt, 1 / 30);
    this.rw.step();
    let changed = false;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const d = this.list[i]!;
      d.life -= dt;
      if (d.life <= 0 || d.body.translation().y < -10) { this.rw.removeRigidBody(d.body); this.list.splice(i, 1); changed = true; }
    }
    if (changed) {
      // colours are stored per slot; re-pack after removals
      this.list.forEach((_, i) => { this.mesh.getColorAt(Math.min(i + 1, this.cap - 1), tmpC); });
    }
    this.list.forEach((d, i) => {
      const t = d.body.translation(), r = d.body.rotation();
      const s = d.size * Math.min(1, d.life / 0.6);
      tmpM.compose(tmpP.set(t.x, t.y, t.z), tmpQ.set(r.x, r.y, r.z, r.w), tmpS.set(s, s, s));
      this.mesh.setMatrixAt(i, tmpM);
    });
    this.mesh.count = this.list.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
  get count(): number { return this.list.length; }
  dispose(): void { this.rw.free(); }
}

/** Pool of a few point lights for muzzle flashes, explosions and fires. */
class FlashLights {
  private pool: { light: THREE.PointLight; t: number; max: number }[] = [];
  constructor(scene: THREE.Object3D) {
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight(0xffaa55, 0, 12, 1.6);
      scene.add(l);
      this.pool.push({ light: l, t: 0, max: 1 });
    }
  }
  flash(x: number, y: number, z: number, color: number, intensity: number, dist: number, dur: number): void {
    let best = this.pool[0]!;
    for (const p of this.pool) if (p.t < best.t) best = p;
    best.light.position.set(x, y, z); best.light.color.setHex(color); best.light.distance = dist; best.t = dur; best.max = dur; best.light.userData.i = intensity;
  }
  update(dt: number): void {
    for (const p of this.pool) { p.t = Math.max(0, p.t - dt); p.light.intensity = p.t > 0 ? (p.light.userData.i as number) * (p.t / p.max) : 0; }
  }
}

export class Effects {
  readonly group = new THREE.Group();
  readonly cubes = new CubeParticles(2500);
  readonly smoke = new SoftParticles(2600, false);
  readonly glow = new SoftParticles(1400, true);
  readonly tracers = new Tracers();
  readonly debris: Debris;
  readonly lights: FlashLights;
  wind = { x: 0, z: 0 };
  constructor(private world: VoxelWorld) {
    this.debris = new Debris(world);
    this.group.add(this.cubes.mesh, this.smoke.points, this.glow.points, this.tracers.lines, this.debris.mesh);
    this.lights = new FlashLights(this.group);
  }
  resize(h: number, fov: number): void { this.smoke.setScale(h, fov); this.glow.setScale(h, fov); }

  muzzle(x: number, y: number, z: number, dx: number, dy: number, dz: number, suppressed: boolean): void {
    if (!suppressed) {
      this.glow.emit(x + dx * 0.4, y + dy * 0.4, z + dz * 0.4, 0, 0, 0, 0.06, 0.55, 0.2, 0xffc766, 1);
      this.lights.flash(x, y, z, 0xffb060, 3, 10, 0.06);
    }
    this.smoke.emit(x + dx * 0.6, y + dy * 0.6, z + dz * 0.6, dx * 2, 0.4, dz * 2, 0.8, 0.25, 0.9, 0xbbbbbb, 0.25, 0.5);
  }
  impact(x: number, y: number, z: number, color: THREE.ColorRepresentation, nx = 0, ny = 1, nz = 0, metal = false): void {
    for (let i = 0; i < 5; i++) this.cubes.emit(x, y, z, nx * 2 + (Math.random() - 0.5) * 3, ny * 2 + Math.random() * 2.5, nz * 2 + (Math.random() - 0.5) * 3, 0.5 + Math.random() * 0.4, 0.07, color);
    this.smoke.emit(x + nx * 0.1, y + ny * 0.1, z + nz * 0.1, nx, ny * 0.5 + 0.3, nz, 0.7, 0.2, 0.7, color, 0.45, 0.3);
    if (metal) for (let i = 0; i < 4; i++) this.glow.emit(x, y, z, nx * 4 + (Math.random() - 0.5) * 6, ny * 4 + Math.random() * 3, nz * 4 + (Math.random() - 0.5) * 6, 0.15, 0.08, 0, 0xffd070, 1);
  }
  blood(x: number, y: number, z: number): void {
    for (let i = 0; i < 8; i++) this.cubes.emit(x, y, z, (Math.random() - 0.5) * 3, Math.random() * 2.5, (Math.random() - 0.5) * 3, 0.6, 0.08, 0x9b1b1b);
  }
  splash(x: number, y: number, z: number, big = false): void {
    for (let i = 0; i < (big ? 26 : 8); i++) this.cubes.emit(x, y, z, (Math.random() - 0.5) * (big ? 5 : 2), 2 + Math.random() * (big ? 5 : 2.5), (Math.random() - 0.5) * (big ? 5 : 2), 0.8, 0.09, 0x9ccbf0);
  }
  explosion(x: number, y: number, z: number, r: number): void {
    this.lights.flash(x, y + 1, z, 0xff8a3a, 12, r * 6, 0.5);
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2, e = Math.random() * 0.9, sp = 4 + Math.random() * r * 2.2;
      this.glow.emit(x, y + 0.5, z, Math.cos(a) * Math.cos(e) * sp, Math.sin(e) * sp, Math.sin(a) * Math.cos(e) * sp, 0.35 + Math.random() * 0.4, 1.2, r * 0.6, i % 3 ? 0xff7a1a : 0xffd05a, 1);
    }
    for (let i = 0; i < 30; i++) {
      const a = Math.random() * Math.PI * 2, sp = 1 + Math.random() * r;
      this.smoke.emit(x + Math.cos(a), y + Math.random() * 2, z + Math.sin(a), Math.cos(a) * sp, 1 + Math.random() * 3, Math.sin(a) * sp, 3 + Math.random() * 3, 1.6, r * 1.2, i % 2 ? 0x3a3a3a : 0x5a5450, 0.75, 0.6);
    }
    for (let i = 0; i < 22; i++) this.cubes.emit(x, y + 0.5, z, (Math.random() - 0.5) * 14, 4 + Math.random() * 10, (Math.random() - 0.5) * 14, 1 + Math.random(), 0.12, i % 2 ? 0xffa040 : 0x333333);
  }
  smokeCloud(x: number, y: number, z: number, color: number, amount = 1, height = 1): void {
    for (let i = 0; i < amount; i++) this.smoke.emit(x + (Math.random() - 0.5) * 2, y + Math.random() * height, z + (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 1.5, 0.3 + Math.random() * 0.6, (Math.random() - 0.5) * 1.5, 5 + Math.random() * 4, 2.2, 4.5, color, 0.8, 0.1);
  }
  fire(x: number, y: number, z: number): void {
    this.glow.emit(x + (Math.random() - 0.5) * 0.8, y + Math.random() * 0.4, z + (Math.random() - 0.5) * 0.8, 0, 1.2 + Math.random(), 0, 0.5 + Math.random() * 0.3, 0.7, -0.4, Math.random() < 0.5 ? 0xff6a10 : 0xffb030, 0.9, 1.5);
    if (Math.random() < 0.15) this.smoke.emit(x, y + 1, z, 0, 1.5, 0, 3, 0.8, 2.5, 0x2a2a2a, 0.5, 0.5);
  }
  sparks(x: number, y: number, z: number): void {
    for (let i = 0; i < 10; i++) this.glow.emit(x, y, z, (Math.random() - 0.5) * 8, Math.random() * 6, (Math.random() - 0.5) * 8, 0.3, 0.1, 0, 0xffe0a0, 1);
  }
  flashbang(x: number, y: number, z: number): void {
    this.glow.emit(x, y + 0.3, z, 0, 0, 0, 0.25, 4, 6, 0xffffff, 1);
    this.lights.flash(x, y + 1, z, 0xffffff, 20, 30, 0.3);
  }
  dust(x: number, y: number, z: number, color: THREE.ColorRepresentation, n = 6): void {
    for (let i = 0; i < n; i++) this.smoke.emit(x + (Math.random() - 0.5), y + 0.2, z + (Math.random() - 0.5), (Math.random() - 0.5) * 2, 0.5, (Math.random() - 0.5) * 2, 1.2, 0.5, 1.5, color, 0.5);
  }

  update(dt: number, camH: number): void {
    this.cubes.update(dt, this.world);
    this.smoke.update(dt, this.wind.x, this.wind.z);
    this.glow.update(dt, this.wind.x, this.wind.z);
    this.tracers.update(dt, this.world);
    this.debris.update(dt);
    this.lights.update(dt);
    void camH;
  }
  dispose(): void { this.debris.dispose(); }
}
