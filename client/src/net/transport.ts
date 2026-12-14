import {
  decodeSnapshot, encodeInput, initPhysics, Match, MSG_SNAPSHOT, NET,
  type ClientMessage, type InputFrame, type MatchConfig, type ServerMessage, type Snapshot,
} from '@los/shared';

export interface TransportHandlers {
  onMessage(m: ServerMessage): void;
  onSnapshot(s: Snapshot, bytes: number): void;
  onClose(reason: string): void;
}

export interface Transport {
  readonly kind: 'online' | 'solo';
  send(m: ClientMessage): void;
  sendInput(f: InputFrame): void;
  close(): void;
  /** bytes received in the last second (for the net graph) */
  readonly bytesPerSec: number;
}

class Meter {
  private acc = 0; private t0 = performance.now(); value = 0;
  add(n: number): void {
    this.acc += n;
    const now = performance.now();
    if (now - this.t0 > 1000) { this.value = this.acc / ((now - this.t0) / 1000); this.acc = 0; this.t0 = now; }
  }
}

/** Online play: binary snapshots and inputs over a WebSocket to the authoritative Node server. */
export class WsTransport implements Transport {
  readonly kind = 'online' as const;
  private ws: WebSocket;
  private meter = new Meter();
  private closed = false;
  get bytesPerSec(): number { return this.meter.value; }

  static connect(url: string, name: string, h: TransportHandlers, autopilot = false): Promise<WsTransport> {
    return new Promise((resolve, reject) => {
      const t = new WsTransport(url, h);
      const timer = setTimeout(() => { reject(new Error(`Could not reach ${url}`)); t.close(); }, 6000);
      t.ws.addEventListener('open', () => {
        clearTimeout(timer);
        t.send({ t: 'join', name, autopilot });
        resolve(t);
      });
      t.ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`Could not reach ${url}`)); });
    });
  }

  private constructor(url: string, private h: TransportHandlers) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.ws.addEventListener('message', (e) => {
      if (typeof e.data === 'string') { this.meter.add(e.data.length); this.h.onMessage(JSON.parse(e.data) as ServerMessage); return; }
      const buf = e.data as ArrayBuffer;
      this.meter.add(buf.byteLength);
      if (new Uint8Array(buf)[0] === MSG_SNAPSHOT) this.h.onSnapshot(decodeSnapshot(buf), buf.byteLength);
    });
    this.ws.addEventListener('close', () => { if (!this.closed) this.h.onClose('Disconnected from the server'); this.closed = true; });
  }

  send(m: ClientMessage): void { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }
  sendInput(f: InputFrame): void { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(encodeInput(f)); }
  close(): void { this.closed = true; this.ws.close(); }
}

/**
 * Solo play: the very same authoritative Match runs inside the browser tab, with bots, and talks
 * to the client through an in-memory connection that still goes through the binary codec.
 */
export class LocalTransport implements Transport {
  readonly kind = 'solo' as const;
  readonly match: Match;
  private player;
  private timer = 0;
  private meter = new Meter();
  private queue: (() => void)[] = [];
  get bytesPerSec(): number { return this.meter.value; }

  static async create(name: string, cfg: Partial<MatchConfig>, h: TransportHandlers, autopilot = false): Promise<LocalTransport> {
    await initPhysics();
    return new LocalTransport(name, cfg, h, autopilot);
  }

  private constructor(name: string, cfg: Partial<MatchConfig>, private h: TransportHandlers, autopilot: boolean) {
    this.match = new Match(cfg);
    const conn = {
      sendJson: (m: ServerMessage) => { const copy = JSON.parse(JSON.stringify(m)) as ServerMessage; this.queue.push(() => this.h.onMessage(copy)); },
      sendBin: (b: ArrayBuffer) => { this.meter.add(b.byteLength); this.queue.push(() => this.h.onSnapshot(decodeSnapshot(b), b.byteLength)); },
    };
    this.player = this.match.addPlayer(name, conn);
    if (autopilot) this.match.handleMessage(this.player, { t: 'cmd', c: 'autopilot' });
    const step = 1000 / NET.tickRate;
    let last = performance.now(), acc = 0;
    this.timer = window.setInterval(() => {
      const now = performance.now();
      acc += Math.min(200, now - last);
      last = now;
      let n = 0;
      while (acc >= step && n < 4) { this.match.step(); acc -= step; n++; }
      if (n === 4) acc = 0;
      this.flush();
    }, 8);
    queueMicrotask(() => this.flush());
  }

  private flush(): void {
    const q = this.queue; this.queue = [];
    for (const f of q) f();
  }

  send(m: ClientMessage): void { this.match.handleMessage(this.player, JSON.parse(JSON.stringify(m)) as ClientMessage); }
  sendInput(f: InputFrame): void { this.match.pushInput(this.player, { ...f }); }
  close(): void { clearInterval(this.timer); this.match.vs.rw.free(); }
}
