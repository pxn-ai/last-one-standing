import * as THREE from 'three';
import { tileIndex } from '@los/shared';

/** Uniforms shared by every world material, updated once per frame by the sky/weather system. */
export const env = {
  uAtlas: { value: null as THREE.DataArrayTexture | null },
  uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
  uSunColor: { value: new THREE.Color(1, 0.96, 0.88) },
  uAmbient: { value: new THREE.Color(0.55, 0.62, 0.72) },
  uFogColor: { value: new THREE.Color(0.65, 0.78, 0.9) },
  uFogNear: { value: 60 },
  uFogFar: { value: 220 },
  uTime: { value: 0 },
  uNight: { value: 0 },
  uFlash: { value: 0 },
  uWet: { value: 0 },
  uStorm: { value: new THREE.Vector4(0, 0, 0, 1e6) },
  uWind: { value: new THREE.Vector2(1, 0) },
};

const common = /* glsl */ `
uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uAmbient; uniform vec3 uFogColor;
uniform float uFogNear; uniform float uFogFar; uniform float uTime; uniform float uNight; uniform float uFlash; uniform float uWet;
uniform vec4 uStorm;
vec3 applyFog(vec3 col, vec3 wp, float dist) {
  float f = smoothstep(uFogNear, uFogFar, dist);
  // height fog: valleys stay a little hazier
  f = max(f, clamp((48.0 - wp.y) / 120.0, 0.0, 0.25) * smoothstep(20.0, 120.0, dist));
  vec3 c = mix(col, uFogColor, f);
  float sd = length(wp.xz - uStorm.xy) - uStorm.z;
  if (sd > 0.0) c = mix(c, vec3(0.42, 0.22, 0.62), clamp(0.25 + sd / 300.0, 0.0, 0.55));
  return c;
}
vec3 lightFace(vec3 n, float lvl) {
  float face = n.y > 0.5 ? 1.0 : n.y < -0.5 ? 0.5 : abs(n.x) > 0.5 ? 0.8 : 0.66;
  float sky = lvl > 1.5 ? 1.0 : lvl > 0.5 ? 0.62 : 0.34;
  float diff = max(dot(n, uSunDir), 0.0);
  vec3 l = uAmbient * face * sky + uSunColor * diff * sky * 0.75 + vec3(uFlash);
  return l;
}
`;

const voxelVert = /* glsl */ `
in vec2 data;
out vec2 vUv; out vec3 vNormal; out vec3 vWorld; flat out float vTile; out float vLight; out float vDist;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz; vUv = uv; vNormal = normal; vTile = data.x; vLight = data.y;
  vec4 mv = viewMatrix * wp;
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const voxelFrag = (translucent: boolean) => /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uAtlas;
uniform float uWaterTile;
${common}
in vec2 vUv; in vec3 vNormal; in vec3 vWorld; flat in float vTile; in float vLight; in float vDist;
out vec4 outColor;
void main() {
  vec2 uv = vec2(vUv.x, -vUv.y);
  bool water = abs(vTile - uWaterTile) < 0.5;
  if (water) uv += vec2(uTime * 0.05, uTime * 0.03) + 0.06 * vec2(sin(vWorld.z * 0.7 + uTime * 1.3), cos(vWorld.x * 0.6 + uTime));
  vec4 t = texture(uAtlas, vec3(uv, vTile));
  ${translucent ? '' : 'if (t.a < 0.5) discard;'}
  vec3 n = normalize(vNormal);
  vec3 col;
  if (vLight > 2.5) col = t.rgb * (1.0 + uNight * 0.9);
  else col = t.rgb * lightFace(n, vLight);
  if (uWet > 0.0 && n.y > 0.5 && !water) col *= 1.0 - uWet * 0.18;
  float a = ${translucent ? 'water ? 0.78 : t.a' : '1.0'};
  if (water) {
    vec3 v = normalize(cameraPosition - vWorld);
    float fres = pow(1.0 - max(dot(v, n), 0.0), 3.0);
    col = mix(col, uFogColor * 0.9 + vec3(0.05), fres * 0.6);
    vec3 h = normalize(uSunDir + v);
    col += uSunColor * pow(max(dot(h, n), 0.0), 80.0) * 0.6 * (1.0 - uNight);
  }
  outColor = vec4(applyFog(col, vWorld, vDist), a);
}`;

function voxelMaterial(translucent: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { ...env, uWaterTile: { value: tileIndex('water') } },
    vertexShader: voxelVert,
    fragmentShader: voxelFrag(translucent),
    transparent: translucent,
    depthWrite: !translucent,
    side: translucent ? THREE.DoubleSide : THREE.FrontSide,
  });
}

let solidMat: THREE.ShaderMaterial | null = null;
let transMat: THREE.ShaderMaterial | null = null;
export const solidMaterial = () => (solidMat ??= voxelMaterial(false));
export const transMaterial = () => (transMat ??= voxelMaterial(true));

// ---------------------------------------------------------------- foliage (instanced cross quads)
const foliageVert = /* glsl */ `
in vec4 inst; // x, y, z, tile
uniform vec2 uWind; uniform float uTime;
out vec2 vUv; flat out float vTile; out vec3 vWorld; out float vDist;
void main() {
  vec3 p = position;
  float sway = sin(uTime * 2.0 + inst.x * 0.7 + inst.z * 0.9) * 0.08 * p.y * (0.6 + length(uWind) * 0.08);
  p.x += sway * uWind.x; p.z += sway * uWind.y;
  vec4 wp = modelMatrix * vec4(p + inst.xyz, 1.0);
  vWorld = wp.xyz; vUv = uv; vTile = inst.w;
  vec4 mv = viewMatrix * wp; vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;
const foliageFrag = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uAtlas;
${common}
in vec2 vUv; flat in float vTile; in vec3 vWorld; in float vDist;
out vec4 outColor;
void main() {
  vec4 t = texture(uAtlas, vec3(vUv.x, 1.0 - vUv.y, vTile));
  if (t.a < 0.5) discard;
  vec3 col = t.rgb * (uAmbient * 0.95 + uSunColor * 0.45 + vec3(uFlash));
  outColor = vec4(applyFog(col, vWorld, vDist), 1.0);
}`;
let foliageMat: THREE.ShaderMaterial | null = null;
export const foliageMaterial = () => (foliageMat ??= new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3, uniforms: env, vertexShader: foliageVert, fragmentShader: foliageFrag, side: THREE.DoubleSide,
}));

/** Two crossed quads, 1 block tall, pivot at the block's bottom centre. */
export function crossQuadGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const s = 0.45;
  const pos = [
    -s, 0, -s, s, 0, s, s, 1, s, -s, 1, -s,
    -s, 0, s, s, 0, -s, s, 1, -s, -s, 1, s,
  ].map((v, i) => (i % 3 === 1 ? v : v + 0.5));
  const uv = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1];
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  return g;
}

// ---------------------------------------------------------------- simple lit material for models
/** Vertex-coloured, flat shaded material for voxel models (players, vehicles, items). */
export function modelMaterial(): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
}
