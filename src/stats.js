import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { normalize, applyAppearance } from './config.js';
import { paceGlow } from './pace.js';
import { clamp, tempLevel, zoomFor, buildPrompt, BASE, ZMIN, ZMAX } from './statsmath.js';

const card = document.getElementById('card');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hist = { cpu: [], gpu: [] };
let last = null, events = null, cfg = null, shown = [], copied = null;

const gb = (b) => (b / 1024 ** 3).toFixed(b > 100 * 1024 ** 3 ? 0 : 1);
function rate(bps) {
  const b = bps * 8;
  if (b > 1e9) return (b / 1e9).toFixed(1) + ' Gb/s';
  if (b > 1e6) return (b / 1e6).toFixed(1) + ' Mb/s';
  if (b > 1e3) return (b / 1e3).toFixed(0) + ' Kb/s';
  return Math.round(b) + ' b/s';
}
function tbar(t, hot, crit) {
  const lv = tempLevel(t, hot, crit);
  if (!lv) return '';
  return `<div class="tb ${lv.state}" title="Healthy up to ${tempStr(hot)} · slows itself down at ${tempStr(crit)}"><i style="width:${(lv.f * 100).toFixed(1)}%;--h:${lv.hue}"></i></div><div class="lim">max ${tempStr(hot)}</div>`;
}
function tempStr(t) {
  if (t == null) return '';
  return cfg?.units === 'celsius' ? `${Math.round(t)}°C` : cfg?.units === 'both' ? `${Math.round(t)}°C · ${Math.round(t * 9 / 5 + 32)}°F` : `${Math.round(t * 9 / 5 + 32)}°F`;
}
function ring(pct, color) {
  const p = Math.max(0, Math.min(100, pct || 0));
  return `<svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,.16)" stroke-width="3.2"></circle><circle cx="18" cy="18" r="15" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="${(p * 0.9425).toFixed(1)} 94.25"></circle></svg>`;
}
function spark(arr, color) {
  if (arr.length < 2) return '';
  const pts = arr.map((v, i) => `${((i / 59) * 100).toFixed(1)},${(34 - (v / 100) * 32).toFixed(1)}`).join(' ');
  return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.4" vector-effect="non-scaling-stroke" stroke-linejoin="round"></polyline>`;
}
function ago(dateStr) {
  const t = Date.parse(dateStr);
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}
function uptime(s) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `up ${d}d ${h}h` : `up ${h}h ${m}m`;
}

const ICON_EXPAND = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"></path></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"></path></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"></path></svg>';
const ICON_COLLAPSE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"></path></svg>';

function render() {
  if (!last) { card.innerHTML = '<div class="row"><span class="k">Reading sensors…</span></div>'; fit(); return; }
  const s = last, g = s.gpu || null;
  const memPct = (s.mem.used / s.mem.total) * 100;
  const gpuPct = g?.util ?? null;
  const al = (events || []).filter((e) => e.severity !== 'low' || cfg?.stats?.showLow !== false).slice(0, 20);
  const more = (events || []).length - al.length;
  const serious = (events || []).filter((e) => e.severity === 'high' || e.severity === 'med').length;
  const large = mode === 'large';
  const left = `
      <div class="meters">
        <div class="m"><div class="ring">${ring(s.cpu.usage, '#8ec5ff')}<div class="v">${Math.round(s.cpu.usage)}%</div></div><div class="l">CPU</div><div class="s">${s.cpu.temp != null ? tempStr(s.cpu.temp) : (s.cpu.mhz / 1000).toFixed(1) + ' GHz'}</div>${tbar(s.cpu.temp, s.cpu.temp_hot, s.cpu.temp_crit)}</div>
        <div class="m"><div class="ring">${ring(gpuPct, '#7ef0b0')}<div class="v">${gpuPct == null ? '–' : gpuPct + '%'}</div></div><div class="l">GPU</div><div class="s">${g ? tempStr(g.temp) + (g.power_w ? ` · ${Math.round(g.power_w)} W` : '') : 'No NVIDIA GPU'}</div>${g ? tbar(g.temp, g.temp_hot, g.temp_crit) : ''}</div>
        <div class="m"><div class="ring">${ring(memPct, '#ffcf6b')}<div class="v">${Math.round(memPct)}%</div></div><div class="l">RAM</div><div class="s">${gb(s.mem.used)} / ${gb(s.mem.total)} GB</div></div>
      </div>
      <svg class="spark" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">${spark(hist.cpu, '#8ec5ff')}${spark(hist.gpu, '#7ef0b0')}</svg>
      ${g && g.mem_total ? `<div class="row"><span class="k">VRAM</span><span>${gb(g.mem_used)} / ${gb(g.mem_total)} GB${g.fan != null ? ` · fan ${g.fan}%` : ''}</span></div>` : ''}
      <div class="row"><span class="k">Network</span><span>↓ ${rate(s.net.rx_bps)} &nbsp; ↑ ${rate(s.net.tx_bps)}</span></div>`;
  const sys = `
      ${s.top?.length ? `<div class="sec"><h2><span>Busiest apps</span></h2>${s.top.map((p) => `<div class="row"><span class="k">${esc(p.name.replace(/\.exe$/i, ''))}</span><span>${p.cpu.toFixed(0)}% CPU</span></div>`).join('')}</div>` : ''}
      <div class="sec"><h2><span>Drives</span></h2>${s.disks.map((d) => { const pct = (1 - d.free / d.total) * 100; return `<div class="disk"><span>${esc(d.mount.replace(/\\$/, ''))}</span><div class="bar"><i class="${pct > 95 ? 'bad' : pct > 85 ? 'warn' : ''}" style="width:${pct.toFixed(1)}%"></i></div><span>${gb(d.free)} GB free</span></div>`; }).join('')}</div>`;
  shown = al;
  const attention = events == null ? '<div class="row"><span class="k">Checking the event log…</span></div>'
    : al.length ? al.map((e, i) => `<div class="alert"><span class="dot ${e.severity}"></span><div class="at"><b>${esc(e.text)}${e.count > 1 ? ` <em>×${e.count}</em>` : ''}</b>${e.why ? `<p>${esc(e.why)}</p>` : ''}<small>${ago(e.date)}</small></div><button type="button" class="copy${isCopied(e) ? ' done' : ''}" data-copy="${i}" title="Copy a prompt about this for Claude" aria-label="Copy a prompt about this for Claude">${isCopied(e) ? ICON_CHECK : ICON_COPY}</button></div>`).join('') + (more > 0 ? `<div class="row"><span class="k">+${more} minor (turn on “Include minor issues” in Settings)</span></div>` : '')
    : '<div class="ok">All clear in the last 24 hours.</div>';
  const right = `<div class="vr"></div><div class="col scroll" data-scroll="sys">${sys}</div><div class="vr"></div>
      <div class="col att"><h2 class="ah"><span>Needs attention</span><button type="button" id="ev">Event Viewer</button></h2><div class="scroll" data-scroll="att">${attention}</div></div>`;
  const scrolls = {};
  card.querySelectorAll('[data-scroll]').forEach((el) => { scrolls[el.dataset.scroll] = el.scrollTop; });
  card.innerHTML = `
    <div class="top"><h1>${esc(s.host || 'This PC')}</h1><span class="up">${uptime(s.uptime)}</span>
      ${!large && serious ? `<button type="button" class="issue" id="issues" title="Show what needs attention"><i></i>${serious} ${serious === 1 ? 'issue' : 'issues'}</button>` : ''}
      <button type="button" class="mode" id="mode" title="${large ? 'Smaller panel' : 'Show apps, drives and issues'}" aria-label="${large ? 'Smaller panel' : 'Wider panel'}">${large ? ICON_COLLAPSE : ICON_EXPAND}</button></div>
    <div class="cols ${large ? 'wide' : ''}"><div class="col" id="lcol">${left}</div>${large ? right : ''}</div>
    <div class="grip" id="grip" title="Drag to zoom"></div>`;
  if (large) {
    // The wide panel keeps the small panel's height; the extra columns scroll.
    const h = card.querySelector('#lcol').offsetHeight;
    card.querySelectorAll('.cols.wide > .col:not(#lcol)').forEach((c) => { c.style.height = h + 'px'; });
  }
  card.querySelectorAll('[data-scroll]').forEach((el) => { el.scrollTop = scrolls[el.dataset.scroll] || 0; });
  fit();
}

// ---------- size & zoom ----------
// The panel is laid out at a fixed base width and scaled as a whole, so
// dragging the window edge zooms everything like a vector drawing.
let mode = localStorage.getItem('gs-mode') === 'large' ? 'large' : 'small';
let zoom = clamp(parseFloat(localStorage.getItem('gs-zoom')) || 1, ZMIN, ZMAX);
let lastW = 0, lastH = 0, settle = 0;

function applyZoom() {
  card.style.width = BASE[mode] + 'px';
  card.style.transform = `scale(${zoom})`;
}
function fit(force = false) {
  const W = Math.round(BASE[mode] * zoom), H = Math.ceil(card.offsetHeight * zoom);
  if (force || Math.abs(W - lastW) > 1 || Math.abs(H - lastH) > 1) {
    lastW = W; lastH = H;
    invoke('stats_fit', { width: W, height: H }).catch(() => {});
  }
}
function setMode(m) {
  mode = m;
  localStorage.setItem('gs-mode', m);
  applyZoom(); render(); fit(true);
}
window.addEventListener('resize', () => {
  // Width drives the zoom; height always follows the content.
  zoom = zoomFor(window.innerWidth, mode);
  localStorage.setItem('gs-zoom', String(zoom));
  applyZoom();
  clearTimeout(settle);
  settle = setTimeout(() => fit(true), 250);
});

async function poll() {
  try {
    last = await invoke('system_stats');
    hist.cpu.push(last.cpu.usage); if (hist.cpu.length > 60) hist.cpu.shift();
    if (last.gpu?.util != null) { hist.gpu.push(last.gpu.util); if (hist.gpu.length > 60) hist.gpu.shift(); }
  } catch (e) { console.error(e); }
  render();
}
async function pollEvents() {
  try { events = await invoke('system_events', { hours: 24 }); } catch { events = []; }
  render();
}
async function loadCfg() {
  try { cfg = normalize(await invoke('get_config')); } catch { cfg = normalize({}); }
  applyAppearance(card, cfg.appearance);
  paceGlow(card);
}

card.addEventListener('click', (e) => {
  if (e.target.closest('#ev')) invoke('open_event_viewer');
  if (e.target.closest('#mode')) setMode(mode === 'large' ? 'small' : 'large');
  if (e.target.closest('#issues')) setMode('large');
  const cp = e.target.closest('[data-copy]');
  if (cp) copyPrompt(cp, shown[+cp.dataset.copy]);
});

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* window may not have focus */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}
const keyOf = (e) => `${e.source}|${e.id}|${e.text}`;
const isCopied = (e) => copied && copied.key === keyOf(e) && Date.now() < copied.until;
async function copyPrompt(btn, ev) {
  if (!ev) return;
  const ok = await copyText(buildPrompt(ev, last));
  if (!ok) { btn.textContent = '!'; return; }
  // Remembered across re-renders so the check mark survives the 2 s refresh.
  copied = { key: keyOf(ev), until: Date.now() + 1600 };
  btn.innerHTML = ICON_CHECK; btn.classList.add('done');
  setTimeout(() => { if (btn.isConnected) { btn.innerHTML = ICON_COPY; btn.classList.remove('done'); } }, 1600);
}
card.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.target.closest('#grip')) return;
  e.stopImmediatePropagation();
  getCurrentWindow().startResizeDragging('SouthEast').catch(() => {});
}, true);
card.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button, #grip, .scroll')) return;
  const sx = e.screenX, sy = e.screenY;
  const move = (m) => { if (Math.hypot(m.screenX - sx, m.screenY - sy) > 4) { window.removeEventListener('pointermove', move); invoke('start_drag'); } };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
});

(async () => {
  await loadCfg();
  applyZoom();
  render();
  fit(true);
  poll(); pollEvents();
  setInterval(poll, 2000);
  setInterval(pollEvents, 5 * 60 * 1000);
  listen('config-changed', async () => { await loadCfg(); render(); });
  // Ctrl+Alt+2: Small -> Wide -> Hidden (shows again as Small).
  listen('stats-cycle', () => {
    if (mode === 'small') { setMode('large'); return; }
    setMode('small');
    getCurrentWindow().hide().catch(() => {});
  });
})();
