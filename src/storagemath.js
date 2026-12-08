// Pure helpers for the storage dashboard (tested in tests/storagemath.test.js).

export const CAT_COLORS = {
  movies: '#0a84ff',
  tv: '#5e5ce6',
  private: '#ff375f',
  video: '#64d2ff',
  games: '#30d158',
  code: '#ffd60a',
  buildjunk: '#ff9f0a',
  photos: '#bf5af2',
  music: '#ac8e68',
  docs: '#a2d2ff',
  archives: '#ff6b3d',
  apps: '#8e8e93',
  junk: '#ff453a',
  other: '#636366',
  system: '#3a3a3c'
};

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
export function fmtBytes(b, digits) {
  let n = Math.max(0, Number(b) || 0);
  let i = 0;
  while (n >= 1024 && i < UNITS.length - 1) { n /= 1024; i++; }
  const d = digits ?? (n >= 100 || i < 2 ? 0 : 1);
  return `${n.toFixed(d)} ${UNITS[i]}`;
}
export const GB = 1024 ** 3;

/** "2026-03" → "Mar 2026" (or "Mar" when short). */
export function monthLabel(key, short = false) {
  const [y, m] = key.split('-').map(Number);
  const name = new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short' });
  return short ? name : `${name} ${y}`;
}

/** The last `n` month keys ending at `endKey` (inclusive), oldest first. */
export function monthKeys(endKey, n) {
  let [y, m] = endKey.split('-').map(Number);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

export function nowMonthKey(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Stacked monthly "landed on disk" series.
 * months: { cat: { "YYYY-MM": bytes } }. Returns { keys, cats, rows: [{key, total, parts:{cat:bytes}}], older }.
 */
export function monthSeries(months, cats, n, endKey) {
  const keys = monthKeys(endKey, n);
  const first = keys[0];
  const rows = keys.map((key) => ({ key, total: 0, parts: {} }));
  let older = 0;
  for (const cat of cats) {
    for (const [k, b] of Object.entries(months?.[cat] || {})) {
      const i = keys.indexOf(k);
      if (i >= 0) { rows[i].parts[cat] = (rows[i].parts[cat] || 0) + b; rows[i].total += b; }
      else if (k < first) older += b;
    }
  }
  return { keys, cats, rows, older };
}

/** Months that stand out: ≥ 2× the median month and ≥ 25 GB. Biggest category named. */
export function bigMonths(series, minBytes = 25 * GB) {
  const totals = series.rows.map((r) => r.total).filter((t) => t > 0).sort((a, b) => a - b);
  if (!totals.length) return [];
  const median = totals[Math.floor(totals.length / 2)];
  return series.rows
    .filter((r) => r.total >= minBytes && r.total >= 2 * median)
    .map((r) => {
      const [cat, bytes] = Object.entries(r.parts).sort((a, b) => b[1] - a[1])[0] || ['other', 0];
      return { key: r.key, total: r.total, cat, share: r.total ? bytes / r.total : 0 };
    })
    .sort((a, b) => b.total - a.total)
    .slice(0, 6);
}

/** Used space per drive over time from drives.jsonl samples. */
export function driveHistory(history, now) {
  const by = {};
  for (const s of history || []) {
    for (const [l, [total, free]] of Object.entries(s.d || {})) {
      (by[l] ||= []).push({ at: s.at, used: total - free, total });
    }
  }
  for (const l of Object.keys(by)) by[l].sort((a, b) => a.at - b.at);
  return by;
}

/** Drops in used space of ≥ minBytes between consecutive samples (cleanups / deletions). */
export function cleanups(history, minBytes = 20 * GB) {
  const by = driveHistory(history);
  const out = [];
  for (const [l, pts] of Object.entries(by)) {
    for (let i = 1; i < pts.length; i++) {
      const d = pts[i - 1].used - pts[i].used;
      if (d >= minBytes) out.push({ letter: l, at: pts[i].at, bytes: d });
      const up = pts[i].used - pts[i - 1].used;
      if (up >= minBytes) out.push({ letter: l, at: pts[i].at, bytes: -up });
    }
  }
  return out.sort((a, b) => b.at - a.at).slice(0, 12);
}

/** Change per category between the last two scans. */
export function scanDelta(scans) {
  if (!scans || scans.length < 2) return null;
  const a = scans[scans.length - 2], b = scans[scans.length - 1];
  const cats = new Set([...Object.keys(a.totals || {}), ...Object.keys(b.totals || {})]);
  const out = {};
  for (const c of cats) out[c] = (b.totals?.[c] || 0) - (a.totals?.[c] || 0);
  return { from: a.at, to: b.at, delta: out };
}

/** Ways to get space back, biggest first. */
export function reclaimPlan(scan, encode) {
  const acts = [];
  if (!scan) return acts;
  const sum = (arr) => arr.reduce((s, x) => s + (x.bytes || 0), 0);
  const OLD_BIN = 'Recycle bin left by another or old account';
  const marked = (scan.junk || []).filter((j) => j.kind === 'marked' && j.reason !== 'Recycle Bin' && j.reason !== OLD_BIN);
  const oldBins = (scan.junk || []).filter((j) => j.reason === OLD_BIN);
  const recycle = (scan.junk || []).filter((j) => j.reason === 'Recycle Bin');
  const build = (scan.junk || []).filter((j) => j.kind === 'build');
  if (encode?.pendingGb > 0.5) {
    acts.push({ id: 'queue', title: 'Re-encodes already queued', bytes: encode.pendingGb * GB, detail: `${encode.pendingCount} videos waiting for the encode runner on the 3090.`, how: 'Leave the runner going (run-encode.ps1). Originals are deleted automatically once each file passes the quality checks.' });
  }
  const re = scan.reencode?.cats || {};
  const reBytes = Object.values(re).reduce((s, x) => s + x.bytes, 0);
  if (reBytes > 0) {
    const save = scan.reencode.save ?? 0.45;
    const parts = Object.entries(re).sort((a, b) => b[1].bytes - a[1].bytes).map(([c, x]) => `${x.count} ${c === 'private' ? 'private' : c === 'tv' ? 'TV' : c === 'movies' ? 'movie' : 'other'}`).join(', ');
    acts.push({ id: 'reencode', title: 'Videos not yet in HEVC', bytes: reBytes * save, estimate: true, detail: `${parts} files that look like H.264 by name (${fmtBytes(reBytes)}). Roughly ${Math.round(save * 100)}% comes back; measure each with ffprobe first and skip low-bitrate, 4K and HDR files.`, how: 'Re-encode the worthwhile ones to HEVC (HandBrake or ffmpeg), check them, then delete the originals.', list: scan.reencode.folders });
  }
  if (sum(marked)) acts.push({ id: 'marked', title: 'Folders already marked junk', bytes: sum(marked), detail: `${marked.length} “_junk (delete me)”, “_reencode originals” or quarantine folders set aside earlier.`, how: 'Look them over, then delete.', list: marked });
  if (sum(build)) acts.push({ id: 'build', title: 'Build junk in code projects', bytes: sum(build), detail: `${build.length} node_modules, target, .venv and cache folders. They rebuild on the next install or build.`, how: 'Safe to delete any project you’re not actively working on. npm install / cargo build brings them back.', list: build });
  const dupes = scan.dupes || [];
  const dupeBytes = dupes.reduce((s, d) => s + d.reclaim, 0);
  if (dupeBytes) acts.push({ id: 'dupes', title: 'Likely duplicates', bytes: dupeBytes, detail: `${dupes.length} big files that exist more than once with the same name and size.`, how: 'Check which copy to keep.', list: dupes.map((d) => ({ path: d.path, bytes: d.reclaim, note: `${d.count} copies` })) });
  if (scan.downloadsOld?.bytes) acts.push({ id: 'downloads', title: 'Old installers and archives in Downloads', bytes: scan.downloadsOld.bytes, detail: `${scan.downloadsOld.count} setup files, zips and ISOs older than 30 days.`, how: 'Installers you already ran are safe to delete.', list: scan.downloadsOld.top });
  if (sum(oldBins)) acts.push({ id: 'oldbins', title: 'Recycle bins from old Windows accounts', bytes: sum(oldBins), detail: `${oldBins.length} recycle-bin folder${oldBins.length === 1 ? '' : 's'} owned by another account or an old Windows install. Emptying your Recycle Bin doesn't touch these.`, how: 'Delete them from an admin PowerShell (paths in the list); they hold only already-deleted files.', list: oldBins.map((j) => ({ path: j.path, bytes: j.bytes })) });
  if (sum(recycle)) acts.push({ id: 'recycle', title: 'Recycle Bin', bytes: sum(recycle), detail: 'Already deleted, still taking space (your account only).', how: 'Right-click the Recycle Bin → Empty Recycle Bin, then Scan now.', list: recycle });
  return acts.sort((a, b) => b.bytes - a.bytes);
}

/** Space you could free if you had to: the disposable categories. */
export function disposable(scan) {
  const cats = (scan?.categories || []).filter((c) => c.reclaim).map((c) => c.id);
  return cats.map((c) => ({ id: c, bytes: scan.totals?.[c]?.bytes || 0 })).filter((x) => x.bytes > 0).sort((a, b) => b.bytes - a.bytes);
}

/** Mapped shares of one NAS disk (e.g. Y: and Z:) report the same total and
 *  free space; count that volume once. */
export function uniqueVolumes(drives) {
  const seen = new Set();
  return (drives || []).filter((d) => {
    if (d.kind !== 'network') return true;
    const k = `${d.total}:${d.free}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Where the NAS contents could go: local fixed drives that keep ≥ 15% free afterwards,
 * most free space first. Games drive excluded (games only).
 */
export function nasPlan(drives, gamesDrive = 'S') {
  const nas = (drives || []).filter((d) => d.kind === 'network');
  const vols = uniqueVolumes(nas);
  const local = (drives || []).filter((d) => d.kind === 'fixed' && d.letter.toUpperCase() !== String(gamesDrive || '').toUpperCase() && d.letter.toUpperCase() !== 'C');
  const need = vols.reduce((s, d) => s + (d.total - d.free), 0);
  const fits = local
    .map((d) => ({ ...d, after: d.free - need, afterPct: (d.free - need) / d.total }))
    .filter((d) => d.afterPct >= 0.15)
    .sort((a, b) => b.after - a.after);
  return { nas, need, fits, best: fits[0] || null };
}
