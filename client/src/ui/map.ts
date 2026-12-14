import { getGenerator, MAP_SIZE, MAP_HALF } from '@los/shared';
import { h, show } from './dom';

export const MAP_PX = 512;
const STEP = MAP_SIZE / MAP_PX;

const cache = new Map<number, HTMLCanvasElement>();
/** Biome / height / road / building map rendered once per seed (4 m per pixel). */
export function mapCanvas(seed: number): HTMLCanvasElement {
  let c = cache.get(seed);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = MAP_PX;
  const img = getGenerator(seed).mapImage(MAP_PX, STEP);
  c.getContext('2d')!.putImageData(new ImageData(img as unknown as Uint8ClampedArray<ArrayBuffer>, MAP_PX, MAP_PX), 0, 0);
  cache.set(seed, c);
  return c;
}

export interface MapMarkers {
  me: { x: number; z: number; yaw: number } | null;
  storm: { x: number; z: number; r: number; tx: number; tz: number; tr: number } | null;
  airdrops: { x: number; z: number }[];
  vehicles: { x: number; z: number }[];
  ping: { x: number; z: number } | null;
}

/** Draws storm circles, airdrops and the player arrow over a map image. `toPx` maps world → canvas. */
export function drawMarkers(g: CanvasRenderingContext2D, m: MapMarkers, toPx: (x: number, z: number) => [number, number], scale: number, size: number): void {
  if (m.storm) {
    const [cx, cy] = toPx(m.storm.x, m.storm.z);
    // tint everything outside the current zone
    g.save();
    g.beginPath();
    g.rect(0, 0, size, size);
    g.arc(cx, cy, m.storm.r * scale, 0, Math.PI * 2, true);
    g.fillStyle = 'rgba(110, 40, 190, 0.38)';
    g.fill('evenodd');
    g.restore();
    g.lineWidth = 2;
    g.strokeStyle = '#b388ff';
    g.beginPath(); g.arc(cx, cy, m.storm.r * scale, 0, Math.PI * 2); g.stroke();
    const [tx, ty] = toPx(m.storm.tx, m.storm.tz);
    g.strokeStyle = '#ffffff';
    g.setLineDash([5, 4]);
    g.beginPath(); g.arc(tx, ty, m.storm.tr * scale, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
  }
  for (const v of m.vehicles) {
    const [x, y] = toPx(v.x, v.z);
    g.fillStyle = '#ecf0f1'; g.fillRect(x - 2, y - 2, 4, 4);
  }
  for (const a of m.airdrops) {
    const [x, y] = toPx(a.x, a.z);
    g.fillStyle = '#e74c3c'; g.strokeStyle = '#000'; g.lineWidth = 1;
    g.fillRect(x - 4, y - 4, 8, 8); g.strokeRect(x - 4, y - 4, 8, 8);
  }
  if (m.ping) {
    const [x, y] = toPx(m.ping.x, m.ping.z);
    g.fillStyle = '#f1c40f';
    g.beginPath(); g.moveTo(x, y); g.lineTo(x - 5, y - 12); g.lineTo(x + 5, y - 12); g.closePath(); g.fill();
  }
  if (m.me) {
    const [x, y] = toPx(m.me.x, m.me.z);
    g.save();
    g.translate(x, y);
    // yaw 0 faces -z (map up)
    g.rotate(-m.me.yaw);
    g.fillStyle = '#f1c40f'; g.strokeStyle = '#000'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(0, -8); g.lineTo(5.5, 6); g.lineTo(0, 3); g.lineTo(-5.5, 6); g.closePath(); g.fill(); g.stroke();
    g.restore();
  }
}

/** Full-screen map (M). Clicking places a ping marker that also shows on the minimap and compass. */
export class MapView {
  readonly el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private base: HTMLCanvasElement | null = null;
  private pois: { name: string; kind: string; x: number; z: number }[] = [];
  open = false;
  ping: { x: number; z: number } | null = null;
  private size = 720;

  constructor(root: HTMLElement) {
    this.el = h('div', 'panel mapview', root);
    this.canvas = h('canvas', '', this.el);
    this.g = this.canvas.getContext('2d')!;
    const legend = h('div', 'legend', this.el);
    legend.innerHTML = '<span>■ <b style="color:#f1c40f">You</b></span><span>◯ <b style="color:#b388ff">Safe zone</b></span><span>◌ Next zone</span><span><b style="color:#e74c3c">■</b> Airdrop</span><span>▫ Vehicle</span><span><b style="color:#f5d76e">▲</b> Watchtower</span><span>Click: place marker · Right-click: clear · M: close</span>';
    this.canvas.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (e.button === 2) { this.ping = null; return; }
      const r = this.canvas.getBoundingClientRect();
      const s = this.size / MAP_SIZE;
      this.ping = { x: (e.clientX - r.left) / s - MAP_HALF, z: (e.clientY - r.top) / s - MAP_HALF };
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    show(this.el, false);
  }

  setSeed(seed: number): void {
    this.base = mapCanvas(seed);
    // big landmarks first so they win label space; towers draw as small icons only
    const rank = (k: string) => (k === 'city' ? 0 : k === 'tower' ? 9 : k === 'subway' ? 5 : 1);
    this.pois = getGenerator(seed).layout.pois.map((p) => ({ name: p.name, kind: p.kind, x: p.x, z: p.z })).sort((a, b) => rank(a.kind) - rank(b.kind));
  }

  toggle(on = !this.open): void {
    this.open = on;
    show(this.el, on);
    if (on) {
      this.size = Math.floor(Math.min(window.innerWidth * 0.9, window.innerHeight * 0.86, 900));
      this.canvas.width = this.canvas.height = this.size;
    }
  }

  draw(m: MapMarkers): void {
    if (!this.open || !this.base) return;
    const g = this.g, S = this.size;
    g.imageSmoothingEnabled = false;
    g.drawImage(this.base, 0, 0, S, S);
    const s = S / MAP_SIZE;
    const toPx = (x: number, z: number): [number, number] => [(x + MAP_HALF) * s, (z + MAP_HALF) * s];
    // grid (256 m squares) with letters/numbers
    g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1;
    g.font = '11px monospace'; g.fillStyle = 'rgba(0,0,0,0.6)';
    for (let i = 0; i <= 8; i++) {
      const p = (i * S) / 8;
      g.beginPath(); g.moveTo(p, 0); g.lineTo(p, S); g.moveTo(0, p); g.lineTo(S, p); g.stroke();
      if (i < 8) { g.fillText(String.fromCharCode(65 + i), p + 3, 11); g.fillText(String(i + 1), 3, p + 22); }
    }
    g.font = 'bold 12px "Trebuchet MS", sans-serif';
    g.textAlign = 'center';
    const placed: [number, number, number, number][] = [];
    for (const p of this.pois) {
      const [px, py] = toPx(p.x, p.z);
      if (p.kind === 'tower') {
        const x = px, y = py;
        g.fillStyle = '#f5d76e'; g.strokeStyle = 'rgba(0,0,0,0.8)'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 4, y + 3); g.lineTo(x - 4, y + 3); g.closePath(); g.fill(); g.stroke();
        continue;
      }
      const w = g.measureText(p.name).width + 6, hh = 16;
      const x = Math.min(S - w / 2 - 2, Math.max(w / 2 + 2, px)), y = Math.min(S - 6, Math.max(16, py));
      const box: [number, number, number, number] = [x - w / 2, y - 12, w, hh];
      if (placed.some((b) => box[0] < b[0] + b[2] && b[0] < box[0] + box[2] && box[1] < b[1] + b[3] && b[1] < box[1] + box[3])) continue;
      placed.push(box);
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(p.name, x, y);
      g.fillStyle = '#fff'; g.fillText(p.name, x, y);
    }
    g.textAlign = 'left';
    drawMarkers(g, { ...m, ping: this.ping }, toPx, s, S);
  }
}
