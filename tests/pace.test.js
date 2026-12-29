import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { paceGlow, STEPS_PER_SECOND } from '../src/pace.js';

const STEP = 1000 / STEPS_PER_SECOND;
function anim(target, iterations = Infinity, currentTime = 0) {
  return { currentTime, paused: false, pause() { this.paused = true; }, effect: { target, getComputedTiming: () => ({ iterations }) } };
}
function cardWith(make) {
  const card = { list: [], getAnimations(o) { return o?.subtree ? this.list : []; } };
  card.list = make(card);
  return card;
}
function setup(t) {
  mock.timers.enable({ apis: ['setInterval'] });
  let clock = 0;
  t.after(() => { paceGlow(cardWith(() => []), () => clock); mock.timers.reset(); });
  return { now: () => clock, run(steps, late = 0) { for (let i = 0; i < steps; i++) { clock += STEP + late; mock.timers.tick(Math.ceil(STEP)); } } };
}

test('paces endless glow on the card and leaves everything else alone', (t) => {
  const c = setup(t);
  const child = {};
  const card = cardWith((k) => [anim(k), anim(k, 1), anim(child)]);
  paceGlow(card, c.now);
  const [ring, once, inner] = card.list;
  assert.deepEqual([ring.paused, once.paused, inner.paused], [true, false, false]);
  c.run(3);
  assert.ok(Math.abs(ring.currentTime - 3 * STEP) < 0.01);
  assert.equal(once.currentTime, 0);
  assert.equal(inner.currentTime, 0);
});

test('late timers do not slow the glow down', (t) => {
  const c = setup(t);
  const card = cardWith((k) => [anim(k)]);
  paceGlow(card, c.now);
  c.run(2, 500);
  assert.ok(Math.abs(card.list[0].currentTime - 2 * (STEP + 500)) < 0.01);
});

test('switching glow drops the old animation and never runs two timers', (t) => {
  const c = setup(t);
  const card = cardWith((k) => [anim(k)]);
  paceGlow(card, c.now);
  const old = card.list[0];
  c.run(1);
  const was = old.currentTime;
  card.list = [anim(card)];
  paceGlow(card, c.now);
  c.run(2);
  assert.equal(old.currentTime, was);
  assert.ok(Math.abs(card.list[0].currentTime - 2 * STEP) < 0.01);
});

test('no glow means no timer', (t) => {
  const c = setup(t);
  const card = cardWith((k) => [anim(k)]);
  paceGlow(card, c.now);
  const ring = card.list[0];
  card.list = [];
  paceGlow(card, c.now);
  c.run(3);
  assert.equal(ring.currentTime, 0);
});
