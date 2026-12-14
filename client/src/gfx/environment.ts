import * as THREE from 'three';
import { clamp, lerp } from '@los/shared';
import { env } from './materials';
import { boxGeometry, cbox, type Box } from './models';

export interface EnvState {
  dayTime: number; // 0..1, 0.25 sunrise, 0.5 noon, 0.75 sunset
  weather: number; // index into WEATHERS: clear, cloudy, rain, fog, storm
  intensity: number;
  fog: number;
  windX: number; windZ: number;
  stormX: number; stormZ: number; stormR: number;
  stormTX: number; stormTZ: number; stormTR: number;
  viewDistance: number;
}

const skyVert = /* glsl */ `
out vec3 vDir;
void main() { vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`;
const skyFrag = /* glsl */ `
uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform float uNight; uniform float uCloud; uniform float uTime;
in vec3 vDir; out vec4 outColor;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, -0.2, 1.0);
  vec3 col = mix(uHorizon, uTop, pow(max(h, 0.0), 0.55));
  if (d.y < 0.0) col = mix(uHorizon, uHorizon * 0.6, clamp(-d.y * 4.0, 0.0, 1.0));
  float sd = dot(d, uSunDir);
  // square, pixel-art sun and moon
  vec3 sunUp = abs(uSunDir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 sx = normalize(cross(sunUp, uSunDir)); vec3 sy = cross(uSunDir, sx);
  vec2 sp = vec2(dot(d, sx), dot(d, sy));
  if (sd > 0.0 && max(abs(sp.x), abs(sp.y)) < 0.045) col = mix(col, vec3(1.0, 0.97, 0.8), 1.0 - uCloud * 0.7);
  col += uSunColor * pow(max(sd, 0.0), 12.0) * 0.35 * (1.0 - uNight);
  if (sd < 0.0 && max(abs(sp.x), abs(sp.y)) < 0.03 && -sd > 0.0) col = mix(col, vec3(0.85, 0.88, 0.95), uNight * (1.0 - uCloud * 0.8));
  if (uNight > 0.0 && d.y > 0.0) {
    vec3 cell = floor(d * 220.0);
    float s = hash(cell);
    if (s > 0.9965) col += vec3(0.85) * uNight * (1.0 - uCloud) * (0.6 + 0.4 * sin(uTime * 2.0 + s * 50.0));
  }
  outColor = vec4(col, 1.0);
}`;

/** Sky dome, voxel clouds, sun and moon lights, rain, lightning and the storm wall. */
export class Environment {
  readonly group = new THREE.Group();
  readonly sun = new THREE.DirectionalLight(0xffffff, 1.4);
  readonly hemi = new THREE.HemisphereLight(0xbfd8ff, 0x4a3b2a, 0.9);
  readonly fog = new THREE.Fog(0xa0c0e0, 60, 220);
  private sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private clouds: THREE.InstancedMesh;
  private cloudOffset = new THREE.Vector2();
  private rain: THREE.LineSegments;
  private rainPos: Float32Array;
  private storm: THREE.Mesh;
  private stormMat: THREE.ShaderMaterial;
  private nextRing: THREE.Mesh;
  private flash = 0;
  private flashTimer = 4;
  /** Fired with a distance (m) when lightning strikes, for thunder. */
  onThunder?: (distance: number) => void;
  time = 0;

  constructor() {
    this.skyMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, side: THREE.BackSide, depthWrite: false,
      uniforms: { uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uSunDir: env.uSunDir, uSunColor: env.uSunColor, uNight: env.uNight, uCloud: { value: 0 }, uTime: env.uTime },
      vertexShader: skyVert, fragmentShader: skyFrag,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(900, 24, 12), this.skyMat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.group.add(this.sky, this.sun, this.sun.target, this.hemi);

    // voxel clouds: a sparse grid of flat white boxes drifting with the wind
    const cloudGeo = boxGeometry([cbox(0, 0, 0, 1, 1, 1, '#ffffff')]);
    const cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, emissive: 0x777777, fog: false });
    const cells: [number, number, number, number][] = [];
    let s = 1234567;
    const r = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    for (let i = -20; i < 20; i++) for (let j = -20; j < 20; j++) {
      const n = Math.sin(i * 0.37) * Math.cos(j * 0.29) + Math.sin(i * 0.11 + j * 0.17) + r() * 0.6;
      if (n > 0.7) cells.push([i * 24, 0, j * 24, 24]);
    }
    this.clouds = new THREE.InstancedMesh(cloudGeo, cloudMat, cells.length);
    const m = new THREE.Matrix4();
    cells.forEach(([x, , z, w], i) => { m.makeScale(w, 4, w); m.setPosition(x, 0, z); this.clouds.setMatrixAt(i, m); });
    this.clouds.frustumCulled = false;
    this.group.add(this.clouds);

    // rain: short streaks in a box around the camera
    const N = 2600;
    this.rainPos = new Float32Array(N * 6);
    for (let i = 0; i < N; i++) this.resetDrop(i, true, new THREE.Vector3());
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xaabbd0, transparent: true, opacity: 0.55, fog: false }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.group.add(this.rain);

    // storm wall: tall open cylinder with an animated voxel-grid shader
    this.stormMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uTime: env.uTime, uRadius: { value: 100 } },
      vertexShader: /* glsl */ `out vec3 vP; out vec2 vUv; void main(){ vP = position; vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uRadius; in vec3 vP; in vec2 vUv; out vec4 outColor;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main(){
          float circ = vUv.x * 6.2831853 * uRadius;
          vec2 cell = floor(vec2(circ, vP.y) / 2.0);
          float n = hash(cell + floor(uTime * 2.0) * 0.37);
          float edge = 1.0 - smoothstep(0.0, 0.35, abs(fract(vP.y / 2.0 - uTime * 0.6) - 0.5));
          float a = 0.22 + n * 0.22 + edge * 0.08;
          a *= smoothstep(0.0, 6.0, vP.y) * (1.0 - smoothstep(150.0, 230.0, vP.y));
          vec3 c = mix(vec3(0.45, 0.2, 0.75), vec3(0.75, 0.45, 1.0), n);
          outColor = vec4(c, a);
        }`,
    });
    this.storm = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 240, 128, 1, true), this.stormMat);
    this.storm.geometry.translate(0, 120, 0);
    this.storm.renderOrder = 5;
    this.storm.frustumCulled = false;
    this.group.add(this.storm);
    // next safe zone ring on the ground
    this.nextRing = new THREE.Mesh(new THREE.RingGeometry(0.995, 1, 160, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, fog: false }));
    this.nextRing.rotation.x = -Math.PI / 2;
    this.group.add(this.nextRing);
  }

  private resetDrop(i: number, anyY: boolean, cam: THREE.Vector3): void {
    const x = cam.x + (Math.random() - 0.5) * 70, z = cam.z + (Math.random() - 0.5) * 70;
    const y = cam.y + (anyY ? (Math.random() - 0.4) * 40 : 24 + Math.random() * 6);
    const o = i * 6;
    this.rainPos[o] = x; this.rainPos[o + 1] = y; this.rainPos[o + 2] = z;
    this.rainPos[o + 3] = x; this.rainPos[o + 4] = y + 0.7; this.rainPos[o + 5] = z;
  }

  update(dt: number, s: EnvState, cam: THREE.Vector3): void {
    this.time += dt;
    env.uTime.value = this.time;
    const ang = (s.dayTime - 0.25) * Math.PI * 2;
    const sunY = Math.sin(ang);
    const sunDir = new THREE.Vector3(Math.cos(ang), sunY, 0.35).normalize();
    const day = clamp(sunY * 3 + 0.35, 0, 1); // 1 day, 0 night
    const dusk = clamp(1 - Math.abs(sunY) * 4, 0, 1) * (sunY > -0.25 ? 1 : 0);
    const cloud = s.weather === 0 ? 0 : s.weather === 1 ? 0.45 : s.weather === 3 ? 0.6 : s.weather === 2 ? 0.75 : 0.95;
    const night = 1 - day;
    env.uNight.value = night;
    // the moon lights the night from the opposite side
    const lightDir = sunY > -0.05 ? sunDir : sunDir.clone().negate();
    env.uSunDir.value.copy(lightDir);
    const sunCol = new THREE.Color(1, 0.95, 0.85).lerp(new THREE.Color(1, 0.55, 0.3), dusk).multiplyScalar(lerp(0.25, 1.05, day) * (1 - cloud * 0.6));
    if (night > 0.6) sunCol.setRGB(0.25, 0.3, 0.45).multiplyScalar(1 - cloud * 0.6);
    env.uSunColor.value.copy(sunCol);
    const amb = new THREE.Color(0.5, 0.58, 0.7).multiplyScalar(lerp(0.32, 1, day)).lerp(new THREE.Color(0.55, 0.55, 0.58), cloud * 0.5 * day);
    env.uAmbient.value.copy(amb);

    let top = new THREE.Color(0.25, 0.5, 0.9).lerp(new THREE.Color(0.02, 0.03, 0.08), night);
    let hor = new THREE.Color(0.68, 0.82, 0.95).lerp(new THREE.Color(0.06, 0.07, 0.14), night).lerp(new THREE.Color(0.95, 0.55, 0.35), dusk * 0.7);
    const grey = new THREE.Color(0.55, 0.58, 0.62).multiplyScalar(lerp(0.12, 1, day));
    top = top.lerp(grey, cloud * 0.8); hor = hor.lerp(grey, cloud * 0.7);
    // lightning
    this.flash = Math.max(0, this.flash - dt * 3.5);
    if (s.weather === 4) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) { this.flashTimer = 4 + Math.random() * 9; this.flash = 1; this.onThunder?.(300 + Math.random() * 1500); }
    }
    const f = this.flash > 0.5 ? this.flash : this.flash * 0.3;
    env.uFlash.value = f * 0.6;
    if (f > 0) { top.lerp(new THREE.Color(0.9, 0.9, 1), f * 0.6); hor.lerp(new THREE.Color(0.9, 0.9, 1), f * 0.6); }
    (this.skyMat.uniforms.uTop!.value as THREE.Color).copy(top);
    (this.skyMat.uniforms.uHorizon!.value as THREE.Color).copy(hor);
    this.skyMat.uniforms.uCloud!.value = cloud;
    this.sky.position.copy(cam);

    // fog distance from view distance and weather
    const far = s.viewDistance * (1 - s.fog * 0.82) * (night > 0.7 ? 0.8 : 1);
    env.uFogFar.value = far;
    env.uFogNear.value = far * (s.fog > 0.5 ? 0.05 : 0.45);
    env.uFogColor.value.copy(hor);
    this.fog.color.copy(hor); this.fog.near = env.uFogNear.value; this.fog.far = far;
    env.uWet.value = s.weather === 2 || s.weather === 4 ? s.intensity : Math.max(0, env.uWet.value - dt * 0.02);
    env.uWind.value.set(s.windX, s.windZ);
    env.uStorm.value.set(s.stormX, s.stormZ, s.stormR, 0);

    this.sun.position.copy(cam).addScaledVector(lightDir, 100);
    this.sun.target.position.copy(cam);
    this.sun.color.copy(sunCol); this.sun.intensity = 1.6;
    this.hemi.color.copy(amb).multiplyScalar(1.4); this.hemi.groundColor.set(0x3a3025).multiplyScalar(lerp(0.3, 1, day));
    this.hemi.intensity = 1.2 + f * 2;

    // clouds drift with the wind and follow the camera in 24 m steps
    this.cloudOffset.x = (this.cloudOffset.x + (s.windX + 2) * dt) % 960;
    this.cloudOffset.y = (this.cloudOffset.y + s.windZ * dt) % 960;
    this.clouds.position.set(Math.round(cam.x / 960) * 960 + this.cloudOffset.x - 480 + 480, 150, Math.round(cam.z / 960) * 960 + this.cloudOffset.y);
    const cm = this.clouds.material as THREE.MeshLambertMaterial;
    cm.opacity = 0.55 + cloud * 0.4;
    cm.color.setRGB(1, 1, 1).lerp(new THREE.Color(0.5, 0.52, 0.56), cloud * 0.8).multiplyScalar(lerp(0.25, 1, day));
    cm.emissive.setRGB(0.4, 0.4, 0.42).multiplyScalar(lerp(0.15, 1, day));

    // rain
    const raining = s.weather === 2 || s.weather === 4;
    this.rain.visible = raining;
    if (raining) {
      const n = Math.floor((this.rainPos.length / 6) * clamp(s.intensity, 0.3, 1));
      this.rain.geometry.setDrawRange(0, n * 2);
      const vy = 18 * dt, vx = s.windX * 0.6 * dt, vz = s.windZ * 0.6 * dt;
      for (let i = 0; i < n; i++) {
        const o = i * 6;
        this.rainPos[o]! += vx; this.rainPos[o + 3]! += vx;
        this.rainPos[o + 1]! -= vy; this.rainPos[o + 4]! -= vy;
        this.rainPos[o + 2]! += vz; this.rainPos[o + 5]! += vz;
        this.rainPos[o + 3] = this.rainPos[o]! - s.windX * 0.03; this.rainPos[o + 5] = this.rainPos[o + 2]! - s.windZ * 0.03;
        if (this.rainPos[o + 1]! < cam.y - 16 || Math.abs(this.rainPos[o]! - cam.x) > 36 || Math.abs(this.rainPos[o + 2]! - cam.z) > 36) this.resetDrop(i, false, cam);
      }
      this.rain.geometry.getAttribute('position').needsUpdate = true;
      (this.rain.material as THREE.LineBasicMaterial).color.setRGB(0.65, 0.72, 0.82).multiplyScalar(lerp(0.35, 1, day));
    }

    // storm wall
    this.storm.position.set(s.stormX, 0, s.stormZ);
    this.storm.scale.set(Math.max(1, s.stormR), 1, Math.max(1, s.stormR));
    this.stormMat.uniforms.uRadius!.value = s.stormR;
    this.storm.visible = s.stormR < 2900;
    this.nextRing.visible = s.stormTR < s.stormR - 1;
    this.nextRing.position.set(s.stormTX, Math.max(cam.y - 30, 41), s.stormTZ);
    this.nextRing.scale.setScalar(Math.max(1, s.stormTR));
  }

  get lightning(): number { return this.flash; }
}

/** Little helper: a box list for a smoke beacon column etc. */
export const unitBox: Box = cbox(0, 0, 0, 1, 1, 1, '#ffffff');
