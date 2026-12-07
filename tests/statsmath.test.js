import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempLevel, zoomFor, BASE } from '../src/statsmath.js';

test('temperature bar fills and shifts from green to red', () => {
  const cool = tempLevel(40, 87, 95);
  assert.equal(cool.state, 'ok');
  assert.equal(cool.hue, 140);
  const warm = tempLevel(80, 87, 95);
  assert.equal(warm.state, 'warm');
  assert.ok(warm.hue < 60 && warm.hue > 0);
  const over = tempLevel(89, 87, 95);
  assert.equal(over.state, 'over');
  assert.equal(over.f, 1);
  assert.equal(over.hue, 0);
  assert.equal(tempLevel(96, 87, 95).state, 'crit');
});

test('temperature bar handles missing readings', () => {
  assert.equal(tempLevel(null, 87, 95), null);
  assert.equal(tempLevel(60, null, null), null);
  assert.equal(tempLevel(10, 87, 95).f, 0);
});

test('zoom follows window width and is clamped', () => {
  assert.equal(zoomFor(BASE.small, 'small'), 1);
  assert.equal(zoomFor(720, 'small'), 2);
  assert.equal(zoomFor(2160, 'large'), 2);
  assert.equal(zoomFor(100, 'small'), 0.75);
  assert.equal(zoomFor(99999, 'large'), 3);
});

import { buildPrompt, CATEGORIES } from '../src/statsmath.js';

test('copy prompt carries the details Claude needs', () => {
  const e = { text: 'NVIDIA driver error', why: 'Often fixed by updating.', category: 'gpu', log: 'System', source: 'nvlddmkm', id: 14, level: 'Error', date: '2026-11-18T21:00', first: '2026-11-18T09:00', count: 3, raw: 'The description for Event ID 14 from source nvlddmkm...' };
  const s = { host: 'MY-PC', cpu: { name: 'Intel Core i7' }, gpu: { name: 'RTX 4080' }, mem: { total: 32 * 1024 ** 3 } };
  const p = buildPrompt(e, s);
  for (const bit of ['NVIDIA driver error', 'Graphics driver crash', 'nvlddmkm', 'event ID 14', '3 times', 'RTX 4080', '32 GB RAM', 'Event ID 14 from source', 'DDU']) {
    assert.ok(p.includes(bit), `missing: ${bit}`);
  }
});

test('unknown categories fall back to the generic bucket', () => {
  const p = buildPrompt({ text: 'X reported an error', category: 'nope', count: 1, date: 'now' }, null);
  assert.ok(p.includes(CATEGORIES.other.label));
  assert.ok(p.includes('once in the last 24 hours'));
});
