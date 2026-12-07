import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtBytes, monthKeys, monthSeries, bigMonths, cleanups, scanDelta, reclaimPlan, disposable, nasPlan, uniqueVolumes, GB } from '../src/storagemath.js';

test('fmtBytes', () => {
  assert.equal(fmtBytes(0), '0 B');
  assert.equal(fmtBytes(1536), '2 KB');
  assert.equal(fmtBytes(1.5 * GB), '1.5 GB');
  assert.equal(fmtBytes(250 * GB), '250 GB');
  assert.equal(fmtBytes(3.2 * 1024 * GB), '3.2 TB');
});

test('monthKeys wraps years', () => {
  assert.deepEqual(monthKeys('2026-02', 4), ['2025-11', '2025-12', '2026-01', '2026-02']);
});

test('monthSeries stacks and counts older', () => {
  const s = monthSeries({ movies: { '2026-01': 10, '2025-01': 5 }, adult: { '2026-02': 7 } }, ['movies', 'adult'], 2, '2026-02');
  assert.deepEqual(s.keys, ['2026-01', '2026-02']);
  assert.equal(s.rows[0].total, 10);
  assert.equal(s.rows[1].parts.adult, 7);
  assert.equal(s.older, 5);
});

test('bigMonths flags spikes with the main category', () => {
  const months = { adult: { '2026-03': 400 * GB }, movies: { '2026-01': 10 * GB, '2026-02': 12 * GB, '2026-03': 20 * GB, '2026-04': 8 * GB } };
  const s = monthSeries(months, ['adult', 'movies'], 4, '2026-04');
  const b = bigMonths(s);
  assert.equal(b.length, 1);
  assert.equal(b[0].key, '2026-03');
  assert.equal(b[0].cat, 'adult');
});

test('cleanups finds big drops and jumps', () => {
  const h = [
    { at: 1, d: { F: [1000 * GB, 100 * GB] } },
    { at: 2, d: { F: [1000 * GB, 300 * GB] } }, // freed 200
    { at: 3, d: { F: [1000 * GB, 250 * GB] } } // added 50
  ];
  const c = cleanups(h);
  assert.equal(c.length, 2);
  assert.equal(c[0].bytes, -50 * GB);
  assert.equal(c[1].bytes, 200 * GB);
});

test('scanDelta', () => {
  assert.equal(scanDelta([{ at: 1, totals: {} }]), null);
  const d = scanDelta([{ at: 1, totals: { movies: 10 } }, { at: 2, totals: { movies: 4, tv: 3 } }]);
  assert.equal(d.delta.movies, -6);
  assert.equal(d.delta.tv, 3);
});

test('reclaimPlan orders actions by size', () => {
  const scan = {
    junk: [
      { kind: 'build', path: 'F:\\code\\a\\node_modules', bytes: 2 * GB },
      { kind: 'marked', reason: 'Recycle Bin', path: 'C:\\$Recycle.Bin', bytes: 1 * GB },
      { kind: 'marked', reason: 'marked', path: 'D:\\Media\\_junk (delete me)', bytes: 5 * GB }
    ],
    dupes: [{ path: 'D:\\x.mkv', reclaim: 3 * GB, count: 2 }],
    reencode: { save: 0.5, cats: { movies: { count: 2, bytes: 20 * GB } }, folders: [] },
    downloadsOld: { count: 0, bytes: 0, top: [] }
  };
  const p = reclaimPlan(scan, { pendingGb: 7, pendingCount: 3 });
  assert.deepEqual(p.map((a) => a.id), ['reencode', 'queue', 'marked', 'dupes', 'build', 'recycle']);
});

test('disposable lists reclaimable categories', () => {
  const d = disposable({ categories: [{ id: 'adult', reclaim: true }, { id: 'code', reclaim: false }, { id: 'games', reclaim: true }], totals: { adult: { bytes: 5 }, code: { bytes: 9 }, games: { bytes: 7 } } });
  assert.deepEqual(d.map((x) => x.id), ['games', 'adult']);
});

test('nasPlan picks a drive that keeps 15% free and skips C and the games drive', () => {
  const drives = [
    { letter: 'Y', kind: 'network', total: 4000 * GB, free: 3500 * GB },
    { letter: 'C', kind: 'fixed', total: 2000 * GB, free: 1500 * GB },
    { letter: 'S', kind: 'fixed', total: 4000 * GB, free: 3000 * GB },
    { letter: 'D', kind: 'fixed', total: 1000 * GB, free: 600 * GB },
    { letter: 'F', kind: 'fixed', total: 4000 * GB, free: 700 * GB }
  ];
  const p = nasPlan(drives);
  assert.equal(p.need, 500 * GB);
  assert.equal(p.best, null); // D would end at 10%, F at 5%
  drives[3].free = 900 * GB;
  assert.equal(nasPlan(drives).best.letter, 'D');
});

test('two shares of one NAS disk count once', () => {
  const d = [{ letter: 'Y', kind: 'network', total: 4 * GB, free: 3 * GB }, { letter: 'Z', kind: 'network', total: 4 * GB, free: 3 * GB }, { letter: 'D', kind: 'fixed', total: 4 * GB, free: 3 * GB }];
  assert.equal(uniqueVolumes(d).length, 2);
  assert.equal(nasPlan(d).need, 1 * GB);
});
