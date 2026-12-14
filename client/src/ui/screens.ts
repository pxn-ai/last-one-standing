import type { LobbyPlayer, PlayerStats } from '@los/shared';
import { esc, fmtTime, h, show } from './dom';

export interface Settings { name: string; sensitivity: number; volume: number; viewDistance: number; invertY: boolean; fov: number; server: string; bots: number; quick: boolean }

const DEFAULTS: Settings = {
  name: '', sensitivity: 1, volume: 0.7, viewDistance: 9, invertY: false, fov: 75,
  server: `ws://${location.hostname || 'localhost'}:8787`, bots: 11, quick: false,
};

export function loadSettings(): Settings {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('los.settings') ?? '{}') }; } catch { return { ...DEFAULTS }; }
}
export function saveSettings(s: Settings): void { try { localStorage.setItem('los.settings', JSON.stringify(s)); } catch { /* private mode */ } }

const KEYS: [string, string][] = [
  ['W A S D', 'Move / steer glider and vehicles'], ['Mouse', 'Look'], ['Left / Right click', 'Fire / aim down sights'], ['Space', 'Jump · swim up · handbrake · helicopter climb'],
  ['Shift', 'Sprint'], ['C / Ctrl', 'Crouch (toggle / hold) · helicopter descend'], ['E', 'Interact · loot · open crate · enter vehicle'], ['F', 'Leave vehicle'],
  ['R', 'Reload'], ['1-5 · wheel', 'Hotbar'], ['Tab', 'Inventory'], ['M', 'Map'], ['V', 'First / third person'],
  ['H · Q', 'Heal · adrenaline'], ['G · B', 'Repair or refuel vehicle · place barricade'], ['X', 'Switch seat'], ['L', 'Flashlight'], ['Esc', 'Pause'],
];

/** Menus outside the match: main menu, lobby, loading, pause, results. */
export class Screens {
  private root: HTMLElement;
  private cur: HTMLElement | null = null;
  settings = loadSettings();
  onSolo: () => void = () => {};
  onOnline: (url: string) => void = () => {};
  onCmd: (c: 'start' | 'addBot' | 'removeBot' | 'rematch') => void = () => {};
  onLeave: () => void = () => {};
  onResume: () => void = () => {};
  onSettings: (s: Settings) => void = () => {};
  private countdownEl: HTMLElement | null = null;
  private loadingEl: HTMLElement | null = null;
  private lobbyList: HTMLElement | null = null;
  private lobbyCtl: HTMLElement | null = null;

  constructor(root: HTMLElement) { this.root = root; }

  private screen(dim = true): HTMLElement {
    this.close();
    this.cur = h('div', `screen${dim ? ' dim' : ''}`, this.root);
    return this.cur;
  }
  close(): void { this.cur?.remove(); this.cur = null; this.countdownEl = this.loadingEl = this.lobbyList = this.lobbyCtl = null; }
  get isOpen(): boolean { return !!this.cur; }

  mainMenu(error = ''): void {
    const s = this.screen();
    const m = h('div', 'menu interactive', s);
    h('div', 'title', m, 'Last One');
    h('div', 'title', m, 'Standing');
    h('div', 'subtitle', m, 'Voxel battle royale · drop in, loot up, outlast the storm');
    h('div', 'label', m, 'Your name');
    const name = h('input', '', m);
    name.type = 'text'; name.maxLength = 16; name.placeholder = 'Survivor'; name.value = this.settings.name;
    name.style.width = '100%';
    const row1 = h('div', 'row', m);
    const solo = h('button', 'primary', row1, 'Play solo vs bots');
    const bots = h('select', '', row1);
    for (const n of [3, 7, 11, 15, 19, 23]) { const o = h('option', '', bots, `${n} bots`); o.value = String(n); if (n === this.settings.bots) o.selected = true; }
    const quick = h('select', '', row1);
    for (const [v, l] of [['0', 'Full match'], ['1', 'Quick match']]) { const o = h('option', '', quick, l); o.value = v!; if ((v === '1') === this.settings.quick) o.selected = true; }
    h('div', 'label', m, 'Online server').style.marginTop = '14px';
    const row2 = h('div', 'row', m);
    const url = h('input', '', row2);
    url.type = 'text'; url.value = this.settings.server; url.style.flex = '1';
    const join = h('button', '', row2, 'Join');
    const err = h('div', 'err', m, error);
    const row3 = h('div', 'row', m);
    const set = h('button', 'small', row3, 'Settings');
    const keys = h('div', 'keys', m);
    for (const [k, d] of KEYS) { h('b', '', keys, k); h('span', '', keys, d); }
    const save = () => { this.settings.name = name.value.trim(); this.settings.server = url.value.trim(); this.settings.bots = Number(bots.value); this.settings.quick = quick.value === '1'; saveSettings(this.settings); };
    solo.onclick = () => { save(); this.onSolo(); };
    join.onclick = () => { save(); if (!/^wss?:\/\//.test(this.settings.server)) { err.textContent = 'Server address must start with ws:// or wss://'; return; } this.onOnline(this.settings.server); };
    set.onclick = () => { save(); this.settingsMenu(() => this.mainMenu()); };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') solo.click(); });
  }

  connecting(msg: string): void {
    const s = this.screen();
    const m = h('div', 'menu', s);
    h('div', 'subtitle', m, msg);
  }

  lobby(players: LobbyPlayer[], host: number, me: number, phase: string, countdown: number, online: boolean): void {
    if (!this.lobbyList) {
      const s = this.screen();
      const m = h('div', 'menu interactive', s);
      m.style.minWidth = '460px';
      h('div', 'title', m, 'Lobby').style.fontSize = '38px';
      h('div', 'subtitle', m, online ? 'Waiting for players. The host starts the match; empty slots are filled with bots.' : 'Solo match against bots');
      this.lobbyList = h('div', 'lobby-list', m);
      this.lobbyCtl = h('div', 'row', m);
      this.countdownEl = h('div', 'countdown', m);
      this.countdownEl.style.textAlign = 'center';
      const leave = h('button', 'small', m, 'Leave');
      leave.onclick = () => this.onLeave();
    }
    this.lobbyList.innerHTML = players.map((p) => `<div class="${p.bot ? 'bot' : ''}"><span>${esc(p.name)}${p.id === me ? ' (you)' : ''}</span><span>${p.id === host ? '<span class="tag host">host</span>' : p.bot ? '<span class="tag">bot</span>' : '<span class="tag">player</span>'}</span></div>`).join('');
    const ctl = this.lobbyCtl!;
    const isHost = host === me;
    const want = `${isHost}|${phase}`;
    if (ctl.dataset.k !== want) {
      ctl.dataset.k = want;
      ctl.innerHTML = '';
      if (isHost && phase === 'lobby') {
        const start = h('button', 'primary', ctl, 'Start match');
        start.onclick = () => this.onCmd('start');
        h('button', '', ctl, '+ Bot').onclick = () => this.onCmd('addBot');
        h('button', '', ctl, '− Bot').onclick = () => this.onCmd('removeBot');
      } else if (phase === 'lobby') h('div', 'hint', ctl, 'Waiting for the host to start…');
    }
    this.countdownEl!.textContent = phase === 'countdown' ? String(Math.max(1, Math.ceil(countdown))) : '';
  }

  loading(frac: number, label: string): void {
    if (!this.loadingEl) {
      const s = this.screen();
      const m = h('div', 'menu', s);
      h('div', 'title', m, 'Dropping in').style.fontSize = '38px';
      h('div', 'subtitle', m, 'Streaming terrain around your drop point');
      const bar = h('div', 'bar', m);
      h('div', 'fill', bar).style.background = '#f1c40f';
      h('div', 'txt', bar);
      this.loadingEl = bar;
    }
    (this.loadingEl.firstChild as HTMLElement).style.width = `${Math.round(frac * 100)}%`;
    (this.loadingEl.lastChild as HTMLElement).textContent = label;
  }

  pause(): void {
    const s = this.screen();
    const m = h('div', 'menu interactive', s);
    h('div', 'title', m, 'Paused').style.fontSize = '38px';
    h('div', 'hint', m, 'The match keeps running while you are paused.');
    const c = h('div', 'col', m);
    c.style.marginTop = '14px';
    h('button', 'primary', c, 'Resume').onclick = () => this.onResume();
    h('button', '', c, 'Settings').onclick = () => this.settingsMenu(() => this.pause());
    h('button', '', c, 'Leave match').onclick = () => this.onLeave();
  }

  settingsMenu(back: () => void): void {
    const s = this.screen();
    const m = h('div', 'menu interactive', s);
    h('div', 'title', m, 'Settings').style.fontSize = '38px';
    const st = this.settings;
    const slider = (label: string, min: number, max: number, step: number, val: number, fmt: (v: number) => string, set: (v: number) => void) => {
      const r = h('div', 'row', m);
      h('div', 'label', r, label).style.width = '150px';
      const i = h('input', '', r);
      i.type = 'range'; i.min = String(min); i.max = String(max); i.step = String(step); i.value = String(val);
      const out = h('span', 'hint', r, fmt(val));
      i.oninput = () => { set(Number(i.value)); out.textContent = fmt(Number(i.value)); saveSettings(st); this.onSettings(st); };
    };
    slider('Mouse sensitivity', 0.2, 3, 0.05, st.sensitivity, (v) => v.toFixed(2), (v) => (st.sensitivity = v));
    slider('Volume', 0, 1, 0.05, st.volume, (v) => `${Math.round(v * 100)}%`, (v) => (st.volume = v));
    slider('View distance', 5, 14, 1, st.viewDistance, (v) => `${v} chunks (${v * 16} m)`, (v) => (st.viewDistance = v));
    slider('Field of view', 60, 100, 1, st.fov, (v) => `${v}°`, (v) => (st.fov = v));
    const r = h('div', 'row', m);
    const cb = h('input', '', r);
    cb.type = 'checkbox'; cb.checked = st.invertY;
    h('span', 'label', r, 'Invert mouse Y');
    cb.onchange = () => { st.invertY = cb.checked; saveSettings(st); this.onSettings(st); };
    h('button', '', m, 'Back').onclick = back;
  }

  results(stats: PlayerStats[], winnerName: string, me: number, online: boolean, isHost: boolean): void {
    const s = this.screen();
    const m = h('div', 'menu results interactive', s);
    const mine = stats.find((x) => x.id === me);
    const won = mine?.place === 1;
    h('div', 'winner', m, won ? 'Winner winner!' : `#${mine?.place ?? '?'} · ${winnerName} wins`);
    h('div', 'subtitle', m, won ? 'You are the last one standing' : 'Match over');
    if (mine) {
      const big = h('div', 'big', m);
      const cell = (v: string, l: string) => { const d = h('div', '', big); h('b', '', d, v); h('span', 'label', d, l); };
      cell(`#${mine.place}`, 'Place');
      cell(fmtTime(mine.survival), 'Survived');
      cell(String(mine.kills), 'Eliminations');
      cell(String(Math.round(mine.damage)), 'Damage');
      cell(`${(mine.distance / 1000).toFixed(2)} km`, 'Distance');
    }
    const t = h('table', '', m);
    t.innerHTML = `<tr><th>#</th><th>Player</th><th>Kills</th><th>Damage</th><th>Headshots</th><th>Survived</th><th>Distance</th></tr>` +
      stats.slice(0, 16).map((p) => `<tr class="${p.id === me ? 'me' : ''}"><td>${p.place}</td><td>${esc(p.name)}${p.bot ? ' <span class="tag">bot</span>' : ''}</td><td>${p.kills}</td><td>${Math.round(p.damage)}</td><td>${p.headshots}</td><td>${fmtTime(p.survival)}</td><td>${Math.round(p.distance)} m</td></tr>`).join('');
    const row = h('div', 'row', m);
    const re = h('button', 'primary', row, online && !isHost ? 'Rematch (any player can start)' : 'Instant rematch');
    re.onclick = () => this.onCmd('rematch');
    h('button', '', row, 'Main menu').onclick = () => this.onLeave();
  }
}

export { show };
