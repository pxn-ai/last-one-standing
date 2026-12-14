/**
 * Last One Standing – authoritative game server.
 * A fixed 30 Hz simulation (shared/src/sim/match.ts) with binary snapshots over WebSockets.
 *
 *   npm run dev:server                 # port 8787
 *   npm run dev:server -- --fast       # faster storm and day cycle (testing)
 *   PORT=9000 npm start                # production: also serves client/dist if it exists
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  decodeInput, initPhysics, Match, MSG_INPUT, NET, type ClientMessage, type MatchConfig, type ServerMessage, type SPlayer,
} from '@los/shared';

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1]! : d; };

const port = Number(process.env.PORT ?? opt('port', String(NET.defaultPort)));
const fast = flag('fast');
const cfg: Partial<MatchConfig> = {
  seed: Number(opt('seed', String(Math.floor(Math.random() * 1e6)))),
  fillBots: Number(opt('bots', '8')),
  maxPlayers: Number(opt('max', '24')),
  stormScale: Number(opt('storm', fast ? '0.3' : '1')),
  dayLength: fast ? 240 : Number(opt('day', '1200')),
  countdown: fast ? 3 : 5,
  autoRematch: 0,
};

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = resolve(here, '../../client/dist');
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

const http = createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, phase: match?.phase, players: match?.players.size })); return; }
  if (!existsSync(dist)) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('Last One Standing server. Run the client with `npm run dev` and open the Vite URL.'); return; }
  const url = decodeURIComponent((req.url ?? '/').split('?')[0]!);
  let file = normalize(join(dist, url));
  if (!file.startsWith(dist)) { res.writeHead(403); res.end(); return; }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});

await initPhysics();
let match = new Match(cfg);
const sockets = new Map<WebSocket, SPlayer | null>();

const wss = new WebSocketServer({ server: http, maxPayload: 64 * 1024 });
wss.on('connection', (ws) => {
  sockets.set(ws, null);
  ws.binaryType = 'arraybuffer';
  const conn = {
    sendJson: (m: ServerMessage) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); },
    sendBin: (b: ArrayBuffer) => { if (ws.readyState === ws.OPEN && ws.bufferedAmount < 2e6) ws.send(b); },
  };
  ws.on('message', (data, isBinary) => {
    const p = sockets.get(ws) ?? null;
    try {
      if (isBinary) {
        const buf = data as ArrayBuffer;
        if (!p || new Uint8Array(buf)[0] !== MSG_INPUT) return;
        match.pushInput(p, decodeInput(buf));
        return;
      }
      const m = JSON.parse(String(data)) as ClientMessage;
      if (m.t === 'join') {
        if (p) return;
        if (match.players.size >= match.cfg.maxPlayers) {
          const bot = [...match.players.values()].reverse().find((q) => q.bot);
          if (bot && match.phase === 'lobby') match.removePlayer(bot.id);
        }
        const np = match.addPlayer(String(m.name ?? 'Survivor'), conn);
        if (m.autopilot) match.handleMessage(np, { t: 'cmd', c: 'autopilot' });
        sockets.set(ws, np);
        console.log(`[join] ${np.name} (#${np.id}) — ${match.humans().length} human(s)`);
        return;
      }
      if (p) match.handleMessage(p, m);
    } catch (e) {
      console.warn('bad message', e);
    }
  });
  ws.on('close', () => {
    const p = sockets.get(ws);
    sockets.delete(ws);
    if (p) { console.log(`[leave] ${p.name}`); match.removePlayer(p.id); }
    if (match.humans().length === 0 && match.phase !== 'lobby') {
      // nobody left watching: start fresh so the next visitor lands in a lobby
      match.vs.rw.free();
      match = new Match({ ...cfg, seed: Math.floor(Math.random() * 1e6) });
    }
  });
});

let lastPhase = match.phase;
match.onEvents = undefined;
const step = 1000 / NET.tickRate;
let acc = 0, last = performance.now(), slow = 0;
setInterval(() => {
  const now = performance.now();
  acc += Math.min(250, now - last);
  last = now;
  while (acc >= step) {
    const t0 = performance.now();
    match.step();
    const ms = performance.now() - t0;
    if (ms > step) slow++;
    acc -= step;
    if (match.phase !== lastPhase) {
      console.log(`[match] ${lastPhase} -> ${match.phase}${match.phase === 'ended' ? ` winner: ${[...match.players.values()].find((q) => q.id === match.winner)?.name ?? '-'}` : ''}`);
      lastPhase = match.phase;
    }
  }
}, 4);
setInterval(() => { if (slow) console.log(`[perf] ${slow} slow ticks in the last 30 s`); slow = 0; }, 30000);

http.listen(port, () => console.log(`Last One Standing server on http://localhost:${port} (ws same port)${fast ? ' [fast]' : ''} seed ${match.cfg.seed}`));
