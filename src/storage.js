// Storage dashboard window: drives, space over time, what landed when, what you have,
// ways to get space back, biggest folders and the NAS move plan.
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  CAT_COLORS, fmtBytes, GB, monthLabel, monthSeries, nowMonthKey, bigMonths, driveHistory, cleanups,
  scanDelta, reclaimPlan, disposable, nasPlan, uniqueVolumes
} from './storagemath.js';
import { normalize } from './config.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const content = $('#content');
const DRIVE_COLORS = ['#0a84ff', '#30d158', '#ff9f0a', '#bf5af2', '#ff375f', '#64d2ff', '#ffd60a', '#ac8e68'];
const S = { data: null, hidden: new Set(['system', 'apps']), months: 24, poll: 0, cfg: null, acts: [], reported: 0 };

const catLabel = (id) => S.data?.scan?.categories?.find((c) => c.id === id)?.label || id;
const ago = (secs) => {
  const m = Math.round((Date.now() / 1000 - secs) / 60);
  if (m < 2) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};
const dateOf = (secs) => new Date(secs * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

// ---------- sections ----------
function hero(d) {
  const drives = d.drives || [];
  const vols = uniqueVolumes(drives);
  const total = vols.reduce((s, x) => s + x.total, 0);
  const free = vols.reduce((s, x) => s + x.free, 0);
  const acts = reclaimPlan(d.scan, d.encode);
  const back = acts.reduce((s, a) => s + a.bytes, 0);
  const disp = disposable(d.scan).reduce((s, x) => s + x.bytes, 0);
  const tightest = [...drives].filter((x) => x.kind !== 'removable').sort((a, b) => a.free / a.total - b.free / b.total)[0];
  const title = tightest && tightest.free / tightest.total < 0.1
    ? `${tightest.letter}: is down to ${fmtBytes(tightest.free)} free`
    : `${fmtBytes(free)} free across ${vols.length} drive${vols.length === 1 ? '' : 's'}`;
  return `<section class="s" id="drives">
    <div class="hero">
      <div><h1>${esc(title)}</h1><p class="lede">${fmtBytes(total - free)} used of ${fmtBytes(total)}. ${d.scan ? `Last scan ${ago(d.scan.at)}: ${d.scan.files.toLocaleString()} files.` : 'The first scan hasn’t run yet. It starts a few minutes after launch, or press Scan now.'}</p></div>
      <div class="kpis">
        <div class="kpi"><b>${fmtBytes(free)}</b><span>free right now</span></div>
        <div class="kpi good"><b>${d.scan ? fmtBytes(back) : '—'}</b><span>easy to get back</span></div>
        <div class="kpi"><b>${d.scan ? fmtBytes(disp) : '—'}</b><span>could go if you had to</span></div>
      </div>
    </div>
    <div class="drives">${drives.map((x) => driveCard(x, d.scan)).join('') || '<div class="empty">No drives found.</div>'}</div>
    ${d.scan ? legend(false) : ''}
  </section>`;
}

function driveCard(x, scan) {
  const sd = scan?.drives?.find((s) => s.letter === x.letter);
  const used = x.total - x.free;
  const pct = x.total ? x.free / x.total : 0;
  let segs = '';
  if (sd?.cats) {
    const cats = (scan.categories || []).map((c) => c.id).filter((c) => sd.cats[c]);
    const sum = cats.reduce((s, c) => s + sd.cats[c], 0) || 1;
    segs = cats.map((c) => {
      const w = (sd.cats[c] / sum) * (used / x.total) * 100;
      return w > 0.15 ? `<i style="width:${w.toFixed(2)}%;background:${CAT_COLORS[c]}" data-tip="<b>${esc(catLabel(c))}</b><br>${fmtBytes(sd.cats[c])} on ${x.letter}:"></i>` : '';
    }).join('');
  } else {
    segs = `<i style="width:${((used / x.total) * 100).toFixed(2)}%;background:#8e8e93" data-tip="${fmtBytes(used)} used"></i>`;
  }
  const tops = (sd?.top || []).slice(0, 4).map((t) => `<div class="r" data-reveal="${esc(t.path)}" title="Show in Explorer"><span>${esc(t.path.slice(3) || t.path)}</span><span>${fmtBytes(t.bytes)}</span></div>`).join('');
  return `<div class="drive">
    <div class="dh"><span class="dl">${esc(x.letter)}:</span><span class="dn">${esc(x.label || (x.kind === 'network' ? 'Network drive' : 'Local disk'))}</span>
      ${x.kind === 'network' ? '<span class="badge nas">NAS</span>' : ''}${pct < 0.1 ? '<span class="badge low">Low</span>' : ''}</div>
    <div class="stack">${segs}</div>
    <div class="nums"><span><b>${fmtBytes(x.free)}</b> free</span><span>${fmtBytes(used)} of ${fmtBytes(x.total)}</span></div>
    ${tops ? `<div class="tops">${tops}</div>` : ''}
  </div>`;
}

function legend(toggle) {
  const cats = (S.data.scan?.categories || []).map((c) => c.id).filter((c) => S.data.scan.totals?.[c]);
  return `<div class="legend">${cats.map((c) => toggle
    ? `<button type="button" data-cat="${c}" aria-pressed="${!S.hidden.has(c)}"><i class="sw" style="background:${CAT_COLORS[c]}"></i>${esc(catLabel(c))}</button>`
    : `<span style="display:inline-flex;align-items:center;gap:6px"><i class="sw" style="background:${CAT_COLORS[c]}"></i>${esc(catLabel(c))}</span>`).join('')}</div>`;
}

function overTime(d) {
  const hist = driveHistory(d.history);
  const pts = Object.values(hist).reduce((s, p) => s + p.length, 0);
  const evs = cleanups(d.history).map((e) => `<div class="ev"><span class="amt ${e.bytes > 0 ? 'down' : 'up'}">${e.bytes > 0 ? '−' : '+'}${fmtBytes(Math.abs(e.bytes))}</span><span>${e.bytes > 0 ? 'Cleared' : 'Added'} on ${esc(e.letter)}:</span><span class="w">${dateOf(e.at)}</span></div>`).join('');
  return `<section class="s" id="over-time"><h2>Used space over time</h2>
    <p class="lede">One line per drive. This builds up from the day this version was installed${pts < 4 ? ', so check back in a few days for a real trend. For the past, see “What landed when” below.' : '.'}</p>
    <div class="two"><div class="panel"><div class="fig" id="fig-time"></div></div>
    <div class="panel"><h2 style="font-size:15px">Big jumps and cleanups</h2><p class="hint">Changes of 20 GB or more between samples.</p><div class="events">${evs || '<div class="hint">Nothing that big yet.</div>'}</div></div></div>
  </section>`;
}

function drawTime(el) {
  const hist = driveHistory(S.data.history);
  const letters = Object.keys(hist).sort();
  const W = el.clientWidth, H = el.clientHeight, L = 54, R = 16, T = 10, B = 26;
  const all = letters.flatMap((l) => hist[l]);
  if (all.length < 2) { el.innerHTML = '<div class="empty">The first samples are in. A line appears after the next one (every 20 minutes when something changes, or every 6 hours).</div>'; return; }
  const t0 = Math.min(...all.map((p) => p.at)), t1 = Math.max(...all.map((p) => p.at));
  const yMax = Math.max(...all.map((p) => p.total)) * 1.02;
  const x = (t) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v) => T + (1 - v / yMax) * (H - T - B);
  const ticks = 4;
  let g = '';
  for (let i = 0; i <= ticks; i++) {
    const v = (yMax / ticks) * i;
    g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"></line><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${fmtBytes(v, 0)}</text>`;
  }
  const xt = W < 520 ? 2 : 5;
  for (let i = 0; i <= xt; i++) {
    const t = t0 + ((t1 - t0) / xt) * i;
    g += `<text x="${x(t)}" y="${H - 6}" text-anchor="middle">${new Date(t * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</text>`;
  }
  const lines = letters.map((l, i) => {
    const c = DRIVE_COLORS[i % DRIVE_COLORS.length];
    const p = hist[l];
    const d = p.map((q, j) => `${j ? 'L' : 'M'}${x(q.at).toFixed(1)},${y(q.used).toFixed(1)}`).join('');
    const last = p[p.length - 1];
    return `<path d="${d}" fill="none" stroke="${c}" stroke-width="2"></path><circle cx="${x(last.at)}" cy="${y(last.used)}" r="3.5" fill="${c}" data-tip="<b>${l}:</b> ${fmtBytes(last.used)} used of ${fmtBytes(last.total)}"></circle>
      <text x="${Math.min(x(last.at) + 6, W - R - 14)}" y="${y(last.used) - 6}" style="fill:${c};font-weight:600">${l}:</text>`;
  }).join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${g}${lines}</svg>`;
}

function landed(d) {
  if (!d.scan) return '';
  const series = monthSeries(d.scan.months, (d.scan.categories || []).map((c) => c.id), S.months, nowMonthKey());
  const big = bigMonths({ ...series, rows: series.rows.map((r) => ({ ...r, parts: Object.fromEntries(Object.entries(r.parts).filter(([c]) => !S.hidden.has(c))), total: Object.entries(r.parts).filter(([c]) => !S.hidden.has(c)).reduce((s, [, b]) => s + b, 0) })) });
  const chips = big.map((b) => `<div class="ev"><span class="amt up">${fmtBytes(b.total)}</span><span>${monthLabel(b.key)} · mostly ${esc(catLabel(b.cat).toLowerCase())} (${Math.round(b.share * 100)}%)</span><span class="w"></span></div>`).join('');
  return `<section class="s" id="landed"><h2>What landed when</h2>
    <p class="lede">Everything on your drives today, stacked by the month it arrived (each file’s creation date). Download sprees and big installs stand out; anything you already deleted won’t show here, but cleanups appear in the chart above from now on.</p>
    <div class="two"><div class="panel"><div class="fig" id="fig-months"></div>${legend(true)}
      <p class="hint" style="margin:10px 0 0">${series.older ? `Older than ${monthLabel(series.keys[0])}: ${fmtBytes(series.older)}. ` : ''}Click a category to hide or show it. Windows and apps are hidden by default.
      <button type="button" class="link" id="months-toggle">${S.months === 24 ? 'Show 5 years' : 'Show 2 years'}</button></p></div>
    <div class="panel"><h2 style="font-size:15px">Big months</h2><p class="hint">At least double a normal month and over 25 GB.</p><div class="events">${chips || '<div class="hint">No standout months.</div>'}</div></div></div>
  </section>`;
}

function drawMonths(el) {
  const sc = S.data.scan;
  const cats = (sc.categories || []).map((c) => c.id).filter((c) => !S.hidden.has(c));
  const series = monthSeries(sc.months, cats, S.months, nowMonthKey());
  const W = el.clientWidth, H = el.clientHeight, L = 54, R = 8, T = 10, B = 26;
  const yMax = Math.max(GB, ...series.rows.map((r) => r.total)) * 1.05;
  const bw = (W - L - R) / series.rows.length;
  const y = (v) => T + (1 - v / yMax) * (H - T - B);
  let g = '';
  for (let i = 0; i <= 4; i++) {
    const v = (yMax / 4) * i;
    g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"></line><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${fmtBytes(v, 0)}</text>`;
  }
  const every = Math.ceil(series.rows.length / (W < 520 ? 4 : W < 900 ? 8 : 12));
  series.rows.forEach((r, i) => {
    let acc = 0;
    const x0 = L + i * bw + bw * 0.14, w = Math.max(1, bw * 0.72);
    const tipRows = cats.filter((c) => r.parts[c]).sort((a, b) => r.parts[b] - r.parts[a]).slice(0, 6).map((c) => `<div class="tr"><span>${esc(catLabel(c))}</span><span>${fmtBytes(r.parts[c])}</span></div>`).join('');
    const tip = `<b>${monthLabel(r.key)}</b> · ${fmtBytes(r.total)}${tipRows}`;
    for (const c of cats) {
      const v = r.parts[c];
      if (!v) continue;
      const y1 = y(acc + v), y0 = y(acc);
      g += `<rect x="${x0.toFixed(1)}" y="${y1.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(0.5, y0 - y1).toFixed(1)}" fill="${CAT_COLORS[c]}" data-tip="${esc(tip)}"></rect>`;
      acc += v;
    }
    if (!r.total) g += `<rect x="${x0}" y="${T}" width="${w}" height="${H - T - B}" fill="transparent" data-tip="${esc(`<b>${monthLabel(r.key)}</b> · nothing`)}"></rect>`;
    if (i % every === 0) g += `<text x="${x0 + w / 2}" y="${H - 6}" text-anchor="middle">${monthLabel(r.key, true)}${r.key.endsWith('-01') || i === 0 ? ` ’${r.key.slice(2, 4)}` : ''}</text>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${g}</svg>`;
}

function have(d) {
  if (!d.scan) return '';
  const delta = scanDelta(d.scans);
  const totals = d.scan.totals || {};
  const all = Object.values(totals).reduce((s, x) => s + x.bytes, 0) || 1;
  const rows = (d.scan.categories || []).filter((c) => totals[c.id]?.bytes).sort((a, b) => totals[b.id].bytes - totals[a.id].bytes).map((c) => {
    const t = totals[c.id];
    const dl = delta?.delta?.[c.id];
    return `<tr><td><span style="display:inline-flex;align-items:center;gap:8px"><i class="sw" style="background:${CAT_COLORS[c.id]}"></i>${esc(c.label)}</span>${c.reclaim ? ' <span class="tag">could go</span>' : ''}
      <div class="mini"><i style="width:${((t.bytes / all) * 100).toFixed(1)}%;background:${CAT_COLORS[c.id]}"></i></div></td>
      <td class="n">${fmtBytes(t.bytes)}</td><td class="n">${t.count ? t.count.toLocaleString() : '—'}</td><td class="n">${((t.bytes / all) * 100).toFixed(1)}%</td>
      <td class="n" style="color:${dl > 0 ? '#ffb37a' : dl < 0 ? 'var(--ok)' : 'var(--fg3)'}">${dl ? `${dl > 0 ? '+' : '−'}${fmtBytes(Math.abs(dl))}` : '—'}</td></tr>`;
  }).join('');
  const disp = disposable(d.scan);
  return `<section class="s" id="have"><h2>What you have</h2>
    <p class="lede">“Could go” marks things you could delete or re-download if you needed the room: ${disp.slice(0, 4).map((x) => `${esc(catLabel(x.id).toLowerCase())} ${fmtBytes(x.bytes)}`).join(', ')}.</p>
    <div class="panel"><table><thead><tr><th>Category</th><th class="n">Size</th><th class="n">Files</th><th class="n">Share</th><th class="n">${delta ? `Since ${dateOf(delta.from)}` : 'Change'}</th></tr></thead><tbody>${rows}</tbody></table></div>
  </section>`;
}

function back(d) {
  if (!d.scan) return '';
  const acts = reclaimPlan(d.scan, d.encode);
  S.acts = acts;
  const done = d.encode?.done;
  const linked = !!(S.cfg?.supabase?.token && S.cfg?.supabase?.url && S.cfg?.supabase?.key);
  const ask = (i) => `<div class="ask"><button type="button" class="btn ghost" data-claude-copy="${i}">Copy for Claude</button>${linked ? `<button type="button" class="btn ghost" data-claude-send="${i}">Send to Claude</button>` : ''}</div>`;
  const list = (a) => (a.list || []).length ? `<div class="list">${a.list.slice(0, 60).map((x) => `<div class="lrow"><span class="p" title="${esc(x.path)}">${esc(x.path)}</span><span class="n">${fmtBytes(x.bytes)}${x.note ? ` · ${esc(x.note)}` : x.count ? ` · ${x.count} files` : ''}</span><button type="button" class="link" data-reveal="${esc(x.path)}">Show</button></div>`).join('')}</div>` : '';
  return `<section class="s" id="back"><h2>Get space back</h2>
    <p class="lede">Biggest wins first. Nothing here deletes anything by itself: each card says how, and “Show” opens the folder in Explorer.</p>
    <div class="acts">${acts.map((a) => `<details class="act"><summary><span class="gb">${a.estimate ? '≈ ' : ''}${fmtBytes(a.bytes)}<small>${a.estimate ? 'estimate' : 'to free'}</small></span>
      <span><div class="at">${esc(a.title)}</div><div class="ad">${esc(a.detail)}</div><div class="how">${esc(a.how)}</div></span><span class="chev">${(a.list || []).length ? '›' : ''}</span></summary>${ask(acts.indexOf(a))}${list(a)}</details>`).join('') || '<div class="panel empty">Nothing obvious to clean up. Nice.</div>'}</div>
    ${done?.ok ? `<p class="saved">The encode runner has finished ${done.ok.toLocaleString()} re-encode${done.ok === 1 ? '' : 's'}${done.savedGb ? `, saving about ${fmtBytes(done.savedGb * GB)}` : ''}.${done.fail ? ` ${done.fail} failed and kept their originals.` : ''}</p>` : ''}
    <p class="hint" style="margin-top:12px">Also worth a look: TV you’ve already watched (Plex shows it as watched), and installed games you haven’t played in months (Steam → Library → sort by last played). Neither is detected automatically yet.</p>
  </section>`;
}

function biggest(d) {
  if (!d.scan) return '';
  const sub = (d.scan.sub || []).slice(0, 15).map((x) => `<tr class="clickable" data-reveal="${esc(x.path)}"><td><span class="p">${esc(x.path)}</span></td><td class="n">${fmtBytes(x.bytes)}</td></tr>`).join('');
  const files = (d.scan.largest || []).slice(0, 15).map((x) => `<tr class="clickable" data-reveal="${esc(x.path)}"><td><span style="display:inline-flex;align-items:center;gap:8px;min-width:0"><i class="sw" style="background:${CAT_COLORS[x.cat] || '#888'}"></i><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.path.split('\\').pop())}</span></span><div class="hint" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.path)}</div></td><td class="n">${fmtBytes(x.bytes)}</td></tr>`).join('');
  return `<section class="s" id="biggest"><h2>Biggest folders and files</h2><p class="lede">Click a row to show it in Explorer.</p>
    <div class="two" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><div class="panel"><table><thead><tr><th>Folder</th><th class="n">Size</th></tr></thead><tbody>${sub}</tbody></table></div>
    <div class="panel"><table><thead><tr><th>File</th><th class="n">Size</th></tr></thead><tbody>${files}</tbody></table></div></div></section>`;
}

const codeBlock = (label, text) => `<div class="code"><div class="lbl">${esc(label)}</div><pre>${esc(text)}</pre><button type="button" class="btn ghost cp" data-copytext="${esc(text)}">Copy</button></div>`;

function nas(d) {
  const plan = nasPlan(d.drives, d.gamesDrive || 'S');
  const nasDrives = plan.nas;
  if (!nasDrives.length) return '';
  const dest = plan.best;
  const src = nasDrives.map((x) => `${x.letter}:`).join(' and ');
  const cmds = dest
    ? nasDrives.map((x) => `robocopy ${x.letter}:\\ ${dest.letter}:\\NAS-copy\\${x.letter} /E /COPY:DAT /DCOPY:T /R:2 /W:5 /MT:8 /XD "$RECYCLE.BIN" "System Volume Information" /LOG+:${dest.letter}:\\NAS-copy\\copy-log.txt`).join('\n')
    : '';
  return `<section class="s" id="nas"><h2>Network drives: copy them to a local disk</h2>
    <p class="lede">Your network drives (${src}) hold ${fmtBytes(plan.need)}. ${dest ? `${dest.letter}: can take all of it and still keep ${fmtBytes(dest.after)} (${Math.round(dest.afterPct * 100)}%) free.` : 'No single drive keeps 15% free after taking all of it. Clear some space first (see above) or split it across drives.'}</p>
    <div class="panel"><ol class="steps"><li>Run the copy below. It’s safe to re-run: it only copies what’s new or changed, and logs to <b>copy-log.txt</b>.</li>
      <li>Rescan here and check the copy is the same size as the source.</li>
      <li>Open a few files from each folder to be sure they work before you wipe or repurpose the network drive.</li></ol>
      ${cmds ? codeBlock('PowerShell (Windows, normal window)', cmds) : '<p class="hint">The copy command appears here once one drive (not C: or the games drive) has room for all of it with 15% to spare.</p>'}
    </div>
  </section>`;
}

// ---------- render ----------
const figs = new Map();
function mountFig(id, draw) {
  const el = document.getElementById(id);
  if (!el) return;
  draw(el);
  const ro = new ResizeObserver(() => draw(el));
  ro.observe(el);
  figs.set(id, ro);
}
function render() {
  const d = S.data;
  if (!d) { content.innerHTML = '<div class="empty">Loading…</div>'; return; }
  const y = content.scrollTop;
  for (const ro of figs.values()) ro.disconnect();
  figs.clear();
  content.innerHTML = hero(d) + overTime(d) + landed(d) + have(d) + back(d) + biggest(d) + nas(d);
  mountFig('fig-time', drawTime);
  if (d.scan) mountFig('fig-months', drawMonths);
  content.scrollTop = y;
  renderStatus();
}

function renderStatus() {
  const st = S.data?.status;
  const when = $('#scan-when');
  when.textContent = S.data?.scan ? `Scanned ${ago(S.data.scan.at)} · took ${Math.max(1, Math.round(S.data.scan.seconds / 60))} min` : '';
  const el = $('#scan-status');
  const btn = $('#scan');
  if (st?.running) {
    el.innerHTML = `<span class="bar"><i></i></span>${st.files.toLocaleString()} files · ${fmtBytes(st.bytes)} · ${esc((st.current || '').slice(0, 3))}`;
    btn.textContent = 'Stop';
  } else {
    el.textContent = st?.error && st.error !== 'cancelled' ? `Last scan failed: ${st.error}` : '';
    btn.textContent = 'Scan now';
  }
}

async function load() {
  if (!S.cfg) { try { S.cfg = normalize(await invoke('get_config')); } catch { S.cfg = normalize({}); } }
  try { S.data = await invoke('storage_overview'); } catch (e) { content.innerHTML = `<div class="empty">Couldn’t read storage data: ${esc(e)}</div>`; return; }
  render();
  reportScan();
  if (S.data.status?.running) startPolling();
}
function startPolling() {
  clearInterval(S.poll);
  S.poll = setInterval(async () => {
    try {
      const st = await invoke('storage_status');
      S.data.status = st;
      renderStatus();
      if (!st.running) { clearInterval(S.poll); load(); }
    } catch { clearInterval(S.poll); }
  }, 2000);
}

// ---------- Claude: copy a card as a request, send it straight to Claude, keep a live report ----------
function claudeText(a) {
  const d = S.data || {};
  const when = d.scan?.at ? new Date(d.scan.at * 1000).toLocaleString() : 'unknown';
  const items = (a.list || []).slice(0, 200).map((x) => `- ${x.path}  (${fmtBytes(x.bytes)}${x.note ? `, ${x.note}` : ''})`).join('\n');
  return `From my Glass Widget storage dashboard (scan ${when}):\n\n${a.title}: about ${fmtBytes(a.bytes)} to free.\n${a.detail}\nSuggested: ${a.how}\n${items ? `\nItems:\n${items}\n` : ''}\nPlease help me clean this up. Check before deleting anything that isn't clearly junk.`;
}
async function rpc(fn, body) {
  const sb = S.cfg.supabase;
  return JSON.parse(await invoke('post_json', { url: `${sb.url.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, apikey: sb.key, body: JSON.stringify(body) }));
}
// After each scan, push a compact summary so any Claude session can see the PC's storage (pc_reports).
async function reportScan() {
  const sb = S.cfg?.supabase;
  const d = S.data;
  if (!sb?.token || !sb.url || !sb.key || !d?.scan?.at || S.reported === d.scan.at) return;
  S.reported = d.scan.at;
  const acts = reclaimPlan(d.scan, d.encode).map((a) => ({ id: a.id, title: a.title, bytes: a.bytes, detail: a.detail, how: a.how, list: (a.list || []).slice(0, 100) }));
  const drives = (d.drives || []).map((x) => ({ letter: x.letter, kind: x.kind, total: x.total, free: x.free, label: x.label }));
  try { await rpc('widget_report', { p_token: sb.token, p_device: d.host || 'PC', p_kind: 'storage', p_data: { scanAt: d.scan.at, drives, totals: d.scan.totals, actions: acts, largest: (d.scan.largest || []).slice(0, 30) } }); } catch (e) { console.warn('report', e); }
}

// ---------- interactions ----------
document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.closest('#scan')) {
    if (S.data?.status?.running) { await invoke('storage_cancel'); return; }
    if (await invoke('storage_scan')) { S.data.status = { running: true, files: 0, bytes: 0, current: '' }; renderStatus(); startPolling(); }
    return;
  }
  const cat = t.closest('[data-cat]');
  if (cat) { const c = cat.dataset.cat; S.hidden.has(c) ? S.hidden.delete(c) : S.hidden.add(c); render(); return; }
  if (t.closest('#months-toggle')) { S.months = S.months === 24 ? 60 : 24; render(); return; }
  const cc = t.closest('[data-claude-copy]'), cs = t.closest('[data-claude-send]');
  if (cc || cs) {
    e.preventDefault(); e.stopPropagation();
    const a = S.acts[Number((cc || cs).dataset.claudeCopy ?? (cc || cs).dataset.claudeSend)];
    if (!a) return;
    const btn = cc || cs, label = btn.textContent;
    try {
      if (cc) { await navigator.clipboard.writeText(claudeText(a)); btn.textContent = 'Copied'; }
      else { const r = await rpc('widget_ask', { p_token: S.cfg.supabase.token, p_source: 'glass-storage', p_title: a.title, p_body: claudeText(a) }); btn.textContent = r?.ok ? 'Sent ✓' : 'Failed'; }
    } catch (err) { btn.textContent = 'Failed'; flashTip(e, String(err)); }
    setTimeout(() => { btn.textContent = label; }, 1800);
    return;
  }
  const cp = t.closest('[data-copytext]');
  if (cp) { try { await navigator.clipboard.writeText(cp.dataset.copytext); cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy'; }, 1400); } catch { cp.textContent = 'Select + Ctrl+C'; } return; }
  const rv = t.closest('[data-reveal]');
  if (rv) { invoke('reveal_path', { path: rv.dataset.reveal }).catch((err) => flashTip(e, String(err))); return; }
  const a = t.closest('.jump a');
  if (a) { e.preventDefault(); document.querySelector(a.getAttribute('href'))?.scrollIntoView(); }
});

const tip = $('#tip');
document.addEventListener('mousemove', (e) => {
  const el = e.target.closest?.('[data-tip]');
  if (!el) { tip.hidden = true; return; }
  tip.innerHTML = el.dataset.tip; // built from escaped strings above
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(window.innerWidth - r.width - 8, e.clientX + 14)}px`;
  tip.style.top = `${Math.min(window.innerHeight - r.height - 8, e.clientY + 14)}px`;
});
function flashTip(e, text) {
  tip.textContent = text; tip.hidden = false;
  tip.style.left = `${e.clientX + 12}px`; tip.style.top = `${e.clientY + 12}px`;
  setTimeout(() => { tip.hidden = true; }, 2000);
}

$('#tb-min').addEventListener('click', () => getCurrentWindow().minimize());
$('#tb-max').addEventListener('click', () => getCurrentWindow().toggleMaximize());
$('#tb-close').addEventListener('click', () => getCurrentWindow().close());
window.addEventListener('keydown', (e) => { if (e.key === 'F5') { e.preventDefault(); load(); } });

load();
setInterval(() => { if (!S.data?.status?.running) load(); }, 10 * 60 * 1000);
