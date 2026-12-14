import './styles.css';
import { Game } from './game/Game';
import { saveSettings } from './ui/screens';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const ui = document.getElementById('ui') as HTMLElement;
const game = new Game(canvas, ui);
const screens = game.screens;
const params = new URLSearchParams(location.search);

const playerName = () => {
  const n = (params.get('name') ?? screens.settings.name).trim();
  return n || `Survivor${Math.floor(Math.random() * 900 + 100)}`;
};

function fail(err: unknown): void {
  game.leave();
  screens.mainMenu(err instanceof Error ? err.message : String(err));
}

screens.onSolo = () => {
  game.audio.unlock();
  const s = screens.settings;
  game.startSolo(playerName(), {
    bots: Number(params.get('bots') ?? s.bots), quick: params.has('quick') ? params.get('quick') !== '0' : s.quick,
    seed: params.has('seed') ? Number(params.get('seed')) : undefined, autopilot: params.get('autopilot') === '1',
  }).catch(fail);
};
screens.onOnline = (url) => {
  game.audio.unlock();
  game.autoStart = params.get('start') === '1';
  game.startOnline(url, playerName(), params.get('autopilot') === '1').catch(fail);
};
screens.onCmd = (c) => {
  game.audio.uiSound('click');
  game.transport?.send({ t: 'cmd', c });
};
screens.onLeave = () => { game.leave(); screens.mainMenu(); };
screens.onResume = () => game.resume();
screens.onSettings = (s) => { saveSettings(s); game.applySettings(s); };

// Automation and debugging hooks (used by the headless verification script).
declare global { interface Window { __los: unknown } }
window.__los = {
  game,
  state: () => game.debugState(),
  inventory: (on: boolean) => game.toggleInventory(on),
  map: (on: boolean) => game.toggleMap(on),
  thirdPerson: (on: boolean) => { game.thirdPerson = on; },
  look: (yaw: number, pitch: number) => { game.yaw = yaw; game.pitch = pitch; },
  send: (m: Parameters<NonNullable<typeof game.transport>['send']>[0]) => game.transport?.send(m),
};

const autostart = params.get('play');
if (autostart === 'solo') screens.onSolo();
else if (autostart === 'online') screens.onOnline(params.get('server') ?? screens.settings.server);
else screens.mainMenu();
