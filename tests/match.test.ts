import { expect, it } from 'vitest';
import { initPhysics, Match } from '../shared/src/index';

it('a headless bot match plays through to a single winner', async () => {
  await initPhysics();
  const m = new Match({ fillBots: 6, stormScale: 0.3, countdown: 1, seed: 4242 });
  for (let i = 0; i < 6; i++) m.addBot();
  m.startMatch();
  expect(m.phase).toBe('playing');
  for (let i = 0; i < 30 * 900 && m.phase === 'playing'; i++) m.step();
  expect(m.phase).toBe('ended');
  const res = m.results!;
  expect(res.length).toBe(6);
  expect(res.filter((r) => r.place === 1).length).toBe(1);
  expect(new Set(res.map((r) => r.place)).size).toBe(6);
}, 240_000);
