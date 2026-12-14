import { PHYSICS, WATER_LEVEL } from '../constants';
import { B, BLOCKS, IS_LIQUID } from '../data/blocks';
import { VEHICLES, type VehicleDef, type VehicleType } from '../data/vehicles';
import { clamp } from '../math';
import type { VoxelWorld } from '../world/VoxelWorld';
import type { ItemStack } from './inventory';
import { RAPIER, TerrainColliders } from './physics';

export interface VehicleInput {
  throttle: number; // -1..1
  steer: number; // -1..1 (right +)
  handbrake: boolean;
  up: boolean;
  down: boolean;
}
export const NO_VEHICLE_INPUT: VehicleInput = { throttle: 0, steer: 0, handbrake: false, up: false, down: false };

export interface Pose { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number }

export class Vehicle {
  readonly def: VehicleDef;
  body: RAPIER.RigidBody | null = null;
  ctrl: RAPIER.DynamicRayCastVehicleController | null = null;
  pose: Pose;
  vel = { x: 0, y: 0, z: 0 };
  seats: number[];
  hull: number;
  fuel: number;
  /** bit i = tyre i popped */
  tyres = 0;
  destroyed = false;
  wreckTimer = 0;
  burnTimer = 0;
  steer = 0;
  rpm = 0;
  input: VehicleInput = { ...NO_VEHICLE_INPUT };
  lastSpeed = 0;
  lastDamager = 0;
  cargo: ItemStack[] | null = null;
  /** convoy route (x,z pairs) and index for NPC drivers */
  route: number[] | null = null;
  routeIdx = 0;
  idleTime = 0;
  constructor(readonly id: number, readonly type: VehicleType, x: number, y: number, z: number, yaw: number) {
    this.def = VEHICLES[type];
    this.seats = this.def.seats.map(() => 0);
    this.hull = this.def.hull;
    this.fuel = this.def.fuelCapacity * (0.45 + 0.5 * ((id * 7919) % 100) / 100);
    this.pose = { x, y, z, qx: 0, qy: Math.sin(yaw / 2), qz: 0, qw: Math.cos(yaw / 2) };
  }
  get occupied(): boolean { return this.seats.some((s) => s !== 0); }
  get driver(): number { return this.seats[0] ?? 0; }
  get speed(): number { return Math.hypot(this.vel.x, this.vel.y, this.vel.z); }
  get engineMul(): number { const f = this.hull / this.def.hull; return f > 0.4 ? 1 : f > 0.15 ? 0.7 : 0.4; }
  get smoking(): boolean { return !this.destroyed && this.hull < this.def.hull * 0.4; }
  get burning(): boolean { return !this.destroyed && this.hull < this.def.hull * 0.15; }

  /** Local (x right, y up, z forward) to world. */
  toWorld(lx: number, ly: number, lz: number): [number, number, number] {
    const { qx, qy, qz, qw } = this.pose;
    // v' = q v q*
    const ix = qw * lx + qy * lz - qz * ly, iy = qw * ly + qz * lx - qx * lz, iz = qw * lz + qx * ly - qy * lx, iw = -qx * lx - qy * ly - qz * lz;
    return [
      this.pose.x + ix * qw + iw * -qx + iy * -qz - iz * -qy,
      this.pose.y + iy * qw + iw * -qy + iz * -qx - ix * -qz,
      this.pose.z + iz * qw + iw * -qz + ix * -qy - iy * -qx,
    ];
  }
  /** World to local. */
  toLocal(wx: number, wy: number, wz: number): [number, number, number] {
    const qx = -this.pose.qx, qy = -this.pose.qy, qz = -this.pose.qz, qw = this.pose.qw;
    const lx = wx - this.pose.x, ly = wy - this.pose.y, lz = wz - this.pose.z;
    const ix = qw * lx + qy * lz - qz * ly, iy = qw * ly + qz * lx - qx * lz, iz = qw * lz + qx * ly - qy * lx, iw = -qx * lx - qy * ly - qz * lz;
    return [ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx];
  }
  yaw(): number {
    const [fx, , fz] = this.dir(0, 0, 1);
    return Math.atan2(-fx, -fz) + Math.PI;
  }
  dir(lx: number, ly: number, lz: number): [number, number, number] {
    const a = this.toWorld(lx, ly, lz);
    return [a[0] - this.pose.x, a[1] - this.pose.y, a[2] - this.pose.z];
  }
  seatPos(i: number): [number, number, number] {
    const o = this.def.seats[i]!.offset;
    return this.toWorld(o[0], o[1], o[2]);
  }
  /** Engine noise load 0..1 for audio. */
  engineLoad(): number { return this.rpm; }
}

/**
 * Rapier-backed vehicle simulation. Land vehicles use the raycast vehicle controller
 * (suspension, weight transfer, per-wheel grip from the surface block); boats get buoyancy
 * from sampled hull points plus thrust; the helicopter uses lift and PD attitude control.
 * Vehicles far from any player are parked (no rigid body) to keep the physics world small.
 */
export class VehicleSystem {
  readonly rw: RAPIER.World;
  readonly terrain: TerrainColliders;
  readonly list = new Map<number, Vehicle>();
  traction = 1;
  wind = { x: 0, z: 0 };
  /** called with (vehicle, impactSpeed) after a hard collision */
  onImpact?: (v: Vehicle, dv: number) => void;
  constructor(readonly world: VoxelWorld) {
    this.rw = new RAPIER.World({ x: 0, y: -PHYSICS.gravity, z: 0 });
    this.rw.timestep = PHYSICS.fixedStep;
    this.terrain = new TerrainColliders(this.rw, world);
  }

  add(v: Vehicle): Vehicle { this.list.set(v.id, v); return v; }

  activate(v: Vehicle): void {
    if (v.body || v.destroyed && v.wreckTimer <= 0) return;
    this.terrain.ensure(v.pose.x, v.pose.z, 2);
    const d = v.def;
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(v.pose.x, v.pose.y, v.pose.z)
      .setRotation({ x: v.pose.qx, y: v.pose.qy, z: v.pose.qz, w: v.pose.qw })
      .setLinvel(v.vel.x, v.vel.y, v.vel.z)
      .setLinearDamping(d.domain === 'air' ? 0.3 : 0.05)
      .setAngularDamping(d.domain === 'land' ? 0.6 : 2.5)
      .setCcdEnabled(true);
    const body = this.rw.createRigidBody(desc);
    const vol = 8 * d.half[0] * d.half[1] * d.half[2];
    const col = RAPIER.ColliderDesc.cuboid(d.half[0], d.half[1], d.half[2]).setDensity(d.mass / vol).setFriction(d.domain === 'land' ? 0.4 : 0.6).setRestitution(0.05);
    if (d.domain === 'land') col.setTranslation(0, 0.25, 0);
    this.rw.createCollider(col, body);
    v.body = body;
    if (d.domain === 'land') {
      const c = this.rw.createVehicleController(body);
      c.indexUpAxis = 1;
      c.setIndexForwardAxis = 2;
      for (const w of d.wheels) {
        c.addWheel({ x: w.x, y: -d.half[1] * 0.4, z: w.z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, d.suspension.rest, w.radius);
        const i = c.numWheels() - 1;
        c.setWheelSuspensionStiffness(i, d.suspension.stiffness);
        c.setWheelSuspensionCompression(i, d.suspension.compression);
        c.setWheelSuspensionRelaxation(i, d.suspension.relaxation);
        c.setWheelMaxSuspensionTravel(i, d.suspension.travel);
        c.setWheelMaxSuspensionForce(i, d.suspension.maxForce);
        c.setWheelFrictionSlip(i, d.grip);
        c.setWheelSideFrictionStiffness(i, 1);
      }
      v.ctrl = c;
    }
  }

  deactivate(v: Vehicle): void {
    if (!v.body) return;
    this.syncPose(v);
    if (v.ctrl) this.rw.removeVehicleController(v.ctrl);
    this.rw.removeRigidBody(v.body);
    v.body = null;
    v.ctrl = null;
    v.vel = { x: 0, y: 0, z: 0 };
  }

  remove(v: Vehicle): void { this.deactivate(v); this.list.delete(v.id); }

  private syncPose(v: Vehicle): void {
    if (!v.body) return;
    const t = v.body.translation(), r = v.body.rotation(), lv = v.body.linvel();
    v.pose = { x: t.x, y: t.y, z: t.z, qx: r.x, qy: r.y, qz: r.z, qw: r.w };
    v.vel = { x: lv.x, y: lv.y, z: lv.z };
  }

  /** Called after every block change so colliders get rebuilt. */
  blockChanged(x: number, z: number): void { this.terrain.markDirty(x, z); }

  /** Activate vehicles near any of the given positions, park idle distant ones. */
  manage(focus: { x: number; z: number }[]): void {
    for (const v of this.list.values()) {
      let near = Infinity;
      for (const f of focus) near = Math.min(near, Math.hypot(f.x - v.pose.x, f.z - v.pose.z));
      if (!v.body && near < 90) this.activate(v);
      else if (v.body && near > 160 && !v.occupied && v.speed < 0.5) this.deactivate(v);
      if (v.body) this.terrain.ensure(v.pose.x, v.pose.z, 2);
    }
  }

  step(dt: number): void {
    const steps = Math.max(1, Math.round(dt / PHYSICS.fixedStep));
    const h = dt / steps;
    for (let s = 0; s < steps; s++) {
      for (const v of this.list.values()) if (v.body) this.applyControls(v, h);
      this.rw.timestep = h;
      this.rw.step();
    }
    for (const v of this.list.values()) {
      if (!v.body) continue;
      const prev = v.vel;
      this.syncPose(v);
      const dv = Math.hypot(v.vel.x - prev.x, v.vel.y - prev.y, v.vel.z - prev.z);
      if (dv > 7 * dt * 30 / 30 && dv > 7) this.onImpact?.(v, dv);
      if (v.pose.y < -20) { v.hull = 0; }
    }
  }

  private submerged(x: number, y: number, z: number): number {
    if (!IS_LIQUID[this.world.getBlock(x, Math.min(y, WATER_LEVEL), z)]) return 0;
    return clamp(WATER_LEVEL + 1 - y, 0, 1.5);
  }

  private applyControls(v: Vehicle, h: number): void {
    const body = v.body!;
    const d = v.def;
    body.resetForces(true);
    body.resetTorques(true);
    const t = body.translation(), r = body.rotation();
    v.pose = { x: t.x, y: t.y, z: t.z, qx: r.x, qy: r.y, qz: r.z, qw: r.w };
    const lv = body.linvel();
    const inp = v.destroyed || v.driver === 0 ? NO_VEHICLE_INPUT : v.input;
    const hasFuel = v.fuel > 0 && !v.destroyed;
    const mass = body.mass();
    const fwd = v.dir(0, 0, 1);
    const fwdSpeed = lv.x * fwd[0] + lv.y * fwd[1] + lv.z * fwd[2];

    // buoyancy + water drag (boats float, cars wallow and sink slowly)
    const pts: [number, number, number][] = [[-d.half[0], -d.half[1], d.half[2]], [d.half[0], -d.half[1], d.half[2]], [-d.half[0], -d.half[1], -d.half[2]], [d.half[0], -d.half[1], -d.half[2]]];
    let wet = 0;
    const float = d.domain === 'water' ? 2.6 : d.domain === 'air' ? 0.9 : 0.55;
    for (const p of pts) {
      const wp = v.toWorld(p[0], p[1], p[2]);
      const sub = this.submerged(wp[0], wp[1], wp[2]);
      if (sub <= 0) continue;
      wet += sub / pts.length;
      const pv = body.velocityAtPoint({ x: wp[0], y: wp[1], z: wp[2] });
      body.addForceAtPoint({ x: -pv.x * mass * 0.25, y: (mass * PHYSICS.gravity * float * Math.min(sub, 1)) / pts.length - pv.y * mass * 0.6, z: -pv.z * mass * 0.25 }, { x: wp[0], y: wp[1], z: wp[2] }, true);
    }

    if (d.domain === 'land') {
      const c = v.ctrl!;
      const targetSteer = inp.steer * d.steerAngle * clamp(1 - Math.abs(fwdSpeed) / (d.maxSpeed * 1.6), 0.3, 1);
      v.steer += (targetSteer - v.steer) * Math.min(1, h * 6);
      const engineOk = hasFuel && wet < 0.6;
      let drive = 0, brake = 0;
      if (inp.throttle > 0.05) { if (fwdSpeed < -1) brake = d.brakeForce; else drive = inp.throttle; }
      else if (inp.throttle < -0.05) { if (fwdSpeed > 1) brake = d.brakeForce; else drive = inp.throttle * 0.5; }
      else brake = d.brakeForce * 0.08;
      if (!engineOk || Math.abs(fwdSpeed) > d.maxSpeed && Math.sign(drive) === Math.sign(fwdSpeed)) drive = 0;
      const driven = d.wheels.filter((w) => w.driven).length || 1;
      for (let i = 0; i < d.wheels.length; i++) {
        const w = d.wheels[i]!;
        const popped = (v.tyres >> i) & 1;
        c.setWheelSteering(i, w.steer ? (w.z > 0 ? -v.steer : 0) : 0);
        c.setWheelEngineForce(i, w.driven ? (drive * d.engineForce * v.engineMul * 4) / driven : 0);
        c.setWheelBrake(i, inp.handbrake && w.z < 0 ? d.brakeForce * 1.5 : brake);
        let surf = 0.8;
        if (c.wheelIsInContact(i)) {
          const cp = c.wheelContactPoint(i);
          if (cp) {
            const b = this.world.getBlock(cp.x, cp.y - 0.1, cp.z);
            surf = BLOCKS[b]?.friction ?? 0.8;
          }
        }
        // off-road vehicles keep more grip on loose ground
        const eff = surf + (1 - surf) * d.offroad * 0.6;
        c.setWheelFrictionSlip(i, d.grip * eff * this.traction * (popped ? 0.35 : 1) * (inp.handbrake && w.z < 0 ? 0.45 : 1));
        c.setWheelRadius(i, popped ? w.radius * 0.75 : w.radius);
      }
      c.updateVehicle(h);
      // two-wheelers balance themselves (leaning into the turn); cars get mild anti-roll
      const up = v.dir(0, 1, 0);
      if (d.type === 'dirt_bike') {
        const rr = v.dir(-1, 0, 0);
        const lean = -v.steer * clamp(Math.abs(fwdSpeed) / 15, 0, 1) * 0.5;
        this.uprightTorque(body, mass, up, rr[0] * lean, rr[2] * lean, 30, 6, true);
      } else if (up[1] < 0.75) this.uprightTorque(body, mass, up, 0, 0, 1.5, 0.5, true);
      // light downforce for stability at speed
      body.addForce({ x: 0, y: -Math.abs(fwdSpeed) * mass * 0.04, z: 0 }, true);
      v.rpm = clamp(Math.abs(fwdSpeed) / d.maxSpeed * 0.8 + Math.abs(drive) * 0.3, 0, 1);
      if (drive !== 0) v.fuel = Math.max(0, v.fuel - d.fuelPerSecondAtFullThrottle * Math.abs(drive) * h);
    } else if (d.domain === 'water') {
      const thrustOk = hasFuel && wet > 0.05;
      if (thrustOk && inp.throttle !== 0) {
        const f = inp.throttle * d.engineForce * v.engineMul * (inp.throttle < 0 ? 0.4 : 1) * (Math.abs(fwdSpeed) > d.maxSpeed ? 0 : 1);
        const stern = v.toWorld(0, -d.half[1] * 0.5, -d.half[2]);
        body.addForceAtPoint({ x: fwd[0] * f, y: 0, z: fwd[2] * f }, { x: stern[0], y: stern[1], z: stern[2] }, true);
        v.fuel = Math.max(0, v.fuel - d.fuelPerSecondAtFullThrottle * Math.abs(inp.throttle) * h);
      }
      if (wet > 0.05) {
        // rudder: yaw torque proportional to speed; keel: kill sideways velocity
        const up = v.dir(0, 1, 0);
        const tq = -inp.steer * mass * 1.6 * clamp(Math.abs(fwdSpeed) / 6, 0.2, 1.5) * Math.sign(fwdSpeed || 1);
        body.addTorque({ x: up[0] * tq, y: up[1] * tq, z: up[2] * tq }, true);
        const right = v.dir(1, 0, 0);
        const side = lv.x * right[0] + lv.z * right[2];
        body.addForce({ x: -right[0] * side * mass * 1.5, y: 0, z: -right[2] * side * mass * 1.5 }, true);
      } else if (fwdSpeed !== 0) {
        // beached: heavy friction
        body.addForce({ x: -lv.x * mass * 2, y: 0, z: -lv.z * mass * 2 }, true);
      }
      v.rpm = clamp(Math.abs(inp.throttle) * 0.7 + Math.abs(fwdSpeed) / d.maxSpeed * 0.4, 0, 1);
    } else {
      // helicopter: collective lift along the rotor axis, attitude held by a PD controller on
      // the up vector (tilt into the direction of travel), yaw from the pedals (steer)
      const flying = hasFuel && v.driver !== 0;
      const up = v.dir(0, 1, 0);
      let collective = 0;
      if (flying) collective = inp.up ? 1.35 : inp.down ? 0.6 : 1.0 - clamp(lv.y, -3, 3) * 0.08;
      const tiltComp = 1 / Math.max(0.6, up[1]);
      const lift = mass * PHYSICS.gravity * collective * tiltComp * (v.engineMul > 0.5 ? 1 : 0.85);
      body.addForce({ x: up[0] * lift, y: up[1] * lift - (t.y > 118 ? (t.y - 118) * mass * 4 : 0), z: up[2] * lift }, true);
      const fh = Math.hypot(fwd[0], fwd[2]) || 1;
      const fx = fwd[0] / fh, fz = fwd[2] / fh;
      const tilt = flying ? inp.throttle * 0.5 : 0;
      this.uprightTorque(body, mass, up, fx * tilt, fz * tilt, 7, 2.6);
      const av = body.angvel();
      const yawRate = flying ? -inp.steer * 1.3 : 0;
      body.addTorque({ x: 0, y: (yawRate - av.y) * mass * 3, z: 0 }, true);
      body.addForce({ x: (this.wind.x - lv.x) * mass * 0.05, y: 0, z: (this.wind.z - lv.z) * mass * 0.05 }, true);
      if (flying) v.fuel = Math.max(0, v.fuel - d.fuelPerSecondAtFullThrottle * (0.5 + Math.abs(collective - 1)) * h);
      v.rpm = flying ? clamp(0.5 + (collective - 1) * 1.2 + Math.abs(inp.throttle) * 0.2, 0.2, 1) : Math.max(0, v.rpm - h * 0.3);
    }
  }

  /** PD torque rotating the body's up vector towards (dx, 1, dz) normalised. */
  private uprightTorque(body: RAPIER.RigidBody, mass: number, up: [number, number, number], dx: number, dz: number, k: number, kd: number, noYawDamp = false): void {
    const l = Math.hypot(dx, 1, dz);
    const tx = dx / l, ty = 1 / l, tz = dz / l;
    // axis = up x target
    const cx = up[1] * tz - up[2] * ty, cy = up[2] * tx - up[0] * tz, cz = up[0] * ty - up[1] * tx;
    const av = body.angvel();
    const K = mass * k, D = mass * kd;
    body.addTorque({ x: cx * K - av.x * D, y: noYawDamp ? cy * K : cy * K - av.y * D * 0.2, z: cz * K - av.z * D }, true);
  }

  /** Nudge a stuck/flipped vehicle upright (used when a player enters a flipped car). */
  rightUp(v: Vehicle): void {
    if (!v.body) return;
    const y = v.yaw();
    v.body.setRotation({ x: 0, y: Math.sin(y / 2), z: 0, w: Math.cos(y / 2) }, true);
    const t = v.body.translation();
    v.body.setTranslation({ x: t.x, y: t.y + 1.2, z: t.z }, true);
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  isFlipped(v: Vehicle): boolean { return v.dir(0, 1, 0)[1] < 0.3; }

  impulse(v: Vehicle, x: number, y: number, z: number, px: number, py: number, pz: number): void {
    if (!v.body) this.activate(v);
    v.body?.applyImpulseAtPoint({ x, y, z }, { x: px, y: py, z: pz }, true);
  }
}

export const VEHICLE_WATER_BLOCK = B.water;
