import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openUrl } from '@tauri-apps/plugin-opener';
import { enable as autoOn, disable as autoOff, isEnabled as autoIs } from '@tauri-apps/plugin-autostart';
import { normalize, toSave, applyAppearance, acrylicFor, PRESETS, GLOWS, LINKS, SUPABASE_DEFAULT, THEME_KEYS } from './config.js';
import { occurrences } from './calendar.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const svg = (d, w = 16, sw = 1.9) => `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

// The settings window is opaque (see show_settings), so always paint our own backdrop.
document.body.classList.add('no-mica');

const NAV = [
  { id: 'appearance', label: 'Appearance', color: 'linear-gradient(160deg,#bf5af2,#7d3cf0)', icon: '<circle cx="12" cy="12" r="8"></circle><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"></path>' },
  { id: 'calendars', label: 'Calendars', color: 'linear-gradient(160deg,#ff5f57,#ff2d55)', icon: '<rect x="4" y="5" width="16" height="15" rx="3"></rect><path d="M4 10h16M9 3v4M15 3v4"></path>' },
  { id: 'widgets', label: 'Widgets', color: 'linear-gradient(160deg,#32d74b,#1fae3d)', icon: '<rect x="4" y="4" width="7" height="7" rx="2"></rect><rect x="13" y="4" width="7" height="7" rx="2"></rect><rect x="4" y="13" width="7" height="7" rx="2"></rect><rect x="13" y="13" width="7" height="7" rx="2"></rect>' },
  { id: 'weather', label: 'Weather & Clock', color: 'linear-gradient(160deg,#40c8ff,#0a84ff)', icon: '<circle cx="9" cy="9" r="3"></circle><path d="M9 2v1.5M2 9h1.5M4 4l1 1M14 4l-1 1"></path><path d="M10 20h8a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.5 1.4A2.8 2.8 0 0 0 10 20z"></path>' },
  { id: 'about', label: 'About', color: 'linear-gradient(160deg,#8e8e93,#5a5a60)', icon: '<circle cx="12" cy="12" r="8"></circle><path d="M12 11v5M12 8h.01"></path>' }
];

const QUICK_TZ = [['Israel', 'Asia/Jerusalem'], ['Kyiv', 'Europe/Kyiv'], ['London', 'Europe/London'], ['New York', 'America/New_York'], ['Los Angeles', 'America/Los_Angeles'], ['Tokyo', 'Asia/Tokyo']];
const ALL_TZ = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return QUICK_TZ.map((q) => q[1]); } })();
function tzNow(tz) {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', weekday: 'short' }).format(new Date()); } catch { return ''; }
}
const CAL_COLORS = ['#a5d8ff', '#0a84ff', '#5e5ce6', '#bf5af2', '#ff375f', '#e8590c', '#ff9f0a', '#ffd60a', '#30d158', '#64d2ff'];
const WICON = { activity: 'ttt', homecut: 'cut', workout: 'workout', plants: 'plants', slava: 'slava', nofo: 'nofo', storage: 'storage' };
const WIDGETS = [
  { id: 'homecut', name: 'Home Cut', color: 'linear-gradient(160deg,#ff9f0a,#ff6b00)', desc: 'Calories left, macros against your targets, water, and whether you’ve worked out — log water or a workout with one tap.', icon: '<path d="M6.5 6.5l11 11"></path><path d="M3 10l3-3 1 1 3-3 1 1-3 3 1 1-3 3z"></path><path d="M21 14l-3 3-1-1-3 3-1-1 3-3-1-1 3-3z"></path>' },
  { id: 'workout', name: 'Home workout', color: '', desc: 'Today’s home session from a simple weekly split (push, pull, core, legs, shoulders, walk, rest) with sets and reps, and one tap to log it. Works without 2b.', icon: '' },
  { id: 'activity', name: 'TTT · Activity', color: '', desc: 'Everything you got done today, your streak, and a heat map of the last few months — so a 40-thing day actually shows.', icon: '' },
  { id: 'plants', name: 'Plants', color: 'linear-gradient(160deg,#32d74b,#1a9e3a)', desc: 'Which plants are due for a check or water, and what’s next.', icon: '<path d="M12 21v-8"></path><path d="M12 13c0-4 3-7 8-7 0 5-3 7-8 7z"></path><path d="M12 15c0-3-2-6-7-6 0 4 3 6 7 6z"></path>' },
  { id: 'slava', name: 'Slava', color: 'linear-gradient(160deg,#ffd60a,#0a84ff)', desc: 'Your next Ukrainian step, whether you’ve practiced today, streak and words due.', icon: '<path d="M4 5h9a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H4z"></path><path d="M20 5h-2v12"></path>' },
  { id: 'storage', name: 'Storage', color: '', desc: 'Free space on every drive (NAS included) and how much is easy to get back. Click it for the full storage dashboard. Works without 2b.', icon: '' },
  { id: 'nofo', name: 'nofo', color: 'linear-gradient(160deg,#ff453a,#c60c30)', desc: 'What’s on tonight and the next few days from your nofo list.', icon: '<circle cx="12" cy="12" r="8"></circle><path d="M12 8v4l2.5 2.5"></path>' }
];

const S = { cfg: null, pane: 'appearance', calStatus: {}, conn: null, geo: [], autostart: false };

// ---------- persistence ----------
let saveT = null;
function save(immediate = false) {
  clearTimeout(saveT);
  const go = async () => {
    S.cfg.appearance.acrylic = acrylicFor(S.cfg.appearance);
    try {
      await invoke('save_config', { config: toSave(S.cfg) });
    } catch (e) {
      toast(`Couldn’t save: ${e}`);
    }
  };
  if (immediate) go();
  else saveT = setTimeout(go, 160);
}
let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), 2200);
}
const open = (url) => openUrl(url).catch(() => toast('Couldn’t open the link'));

// ---------- building blocks ----------
const sw = (id, checked, label) => `<label class="switch"><input type="checkbox" id="${id}" ${checked ? 'checked' : ''} aria-label="${esc(label)}"><span></span></label>`;
const seg = (name, value, opts) => `<div class="seg" role="group" data-seg="${name}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${String(v) === String(value)}">${l}</button>`).join('')}</div>`;
const slider = (id, value, min, max, step, capL, capR, fmt) => {
  const p = ((value - min) / (max - min)) * 100;
  return `<div class="slider"><span class="cap">${capL}</span><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}" style="--p:${p}%" data-fmt="${fmt}"><span class="cap">${capR}</span></div>`;
};
const cdot = (id, color, label) => `<span class="cdot" style="background:${esc(color)}"><input type="color" id="${id}" value="${esc(color)}" aria-label="${esc(label)}"></span>`;

// ---------- nav ----------
function renderNav() {
  $('#nav').innerHTML = NAV.map((n) => {
    let badge = '';
    if (n.id === 'calendars') badge = String(S.cfg.calendars.length || '');
    if (n.id === 'widgets') badge = String(['homecut', 'workout', 'activity', 'plants', 'slava', 'nofo', 'storage'].filter((k) => S.cfg.widgets[k]).length || '');
    return `<button class="nav-i" data-pane="${n.id}" ${S.pane === n.id ? 'aria-current="page"' : ''}><span class="nav-ic" style="background:${n.color}">${svg(n.icon, 15)}</span>${n.label}<span class="nav-badge">${badge}</span></button>`;
  }).join('');
}
$('#nav').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pane]');
  if (!b) return;
  S.pane = b.dataset.pane;
  renderNav();
  renderPane();
  $('#content').scrollTop = 0;
});

// ---------- panes ----------
function renderPane(still = false) {
  const c = $('#content');
  const top = c.scrollTop;
  c.innerHTML = `<div class="pane${still ? ' still' : ''}">${PANES[S.pane]()}</div>`;
  if (still) c.scrollTop = top;
  AFTER[S.pane]?.();
}

function paneAppearance() {
  const ap = S.cfg.appearance;
  const presetBtns = Object.entries(PRESETS).filter(([, p]) => !p.stops).map(([k, p]) => {
    const bg = p.white ? 'linear-gradient(135deg,rgba(255,255,255,.55),rgba(255,255,255,.15)),#2a2f4a' : `linear-gradient(135deg,${p.a},${p.b})`;
    return `<button class="sw" data-preset="${k}" aria-pressed="${ap.preset === k}"><i style="background:${bg}">${ap.preset === k ? svg('<path d="M5 12l5 5 9-10"></path>', 18, 2.6) : ''}</i>${p.name}</button>`;
  }).join('');
  const themeBtns = THEME_KEYS.map((k) => { const p = PRESETS[k]; return `<button class="sw" data-preset="${k}" aria-pressed="${ap.preset === k}"><i style="background:linear-gradient(${p.angle}deg, ${p.stops.join(', ')})">${ap.preset === k ? svg('<path d="M5 12l5 5 9-10"></path>', 18, 2.6) : ''}</i>${p.name}</button>`; }).join('')
    + `<button class="sw" data-preset="customgrad" aria-pressed="${ap.preset === 'customgrad'}"><i style="background:linear-gradient(${ap.angle}deg, ${(ap.stops || []).join(', ')})">${ap.preset === 'customgrad' ? svg('<path d="M5 12l5 5 9-10"></path>', 18, 2.6) : svg('<path d="M12 5v14M5 12h14"></path>', 18, 2.4)}</i>Your gradient</button>`;
  const stops = ap.stops || [];
  const customGrad = ap.preset === 'customgrad' ? `
      <div class="row"><div class="row-l"><div class="row-t">Colors</div><div class="row-d">Two to four colors, blended in order.</div></div><div class="row-r">${stops.map((c, i) => cdot(`stop-${i}`, c, `Gradient color ${i + 1}`)).join('')}${stops.length < 4 ? `<button class="btn" id="stop-add" aria-label="Add a color">+</button>` : ''}${stops.length > 2 ? `<button class="btn" id="stop-del" aria-label="Remove last color">−</button>` : ''}</div></div>
      <div class="row"><div class="row-l"><div class="row-t">Direction</div></div>${seg('angle', ap.angle, [[90, '→'], [135, '↘'], [180, '↓'], [225, '↙'], [45, '↗']])}</div>` : '';
  const isTheme = !!PRESETS[ap.preset]?.stops || ap.preset === 'customgrad';
  const flowRows = isTheme ? `
      <div class="row"><div class="row-l"><div class="row-t">Flow</div><div class="row-d">Let the colors drift slowly across the glass.</div></div>${sw('flow', ap.flow, 'Flowing gradient')}</div>
      ${ap.flow ? `<div class="row col"><div class="row-t">Flow speed</div>${slider('flowSpeed', ap.flowSpeed || 1, 0.25, 3, 0.05, 'Slow', 'Fast', 'x')}</div>` : ''}` : '';
  const customBg = `conic-gradient(from 200deg, #ff375f, #ff9f0a, #ffd60a, #30d158, #64d2ff, #5e5ce6, #bf5af2, #ff375f)`;
  const glowCards = Object.entries(GLOWS).map(([k, n]) => `<button class="gl" data-glow="${k}" aria-pressed="${ap.glow === k}"><span class="gp glass glow-${k}" data-gp></span><span class="gn">${n}</span></button>`).join('');
  return `
    <div class="pane-h"><h1>Appearance</h1><p>Changes apply to the widget on your desktop as you make them.</p></div>
    <div class="stage"><div class="mini glass with-base" id="mini">
      <div class="r"><div><div class="tm">5:29<small>PM</small></div><div class="dt">Wednesday, November 18</div></div>
      <div class="wx"><b>51°</b><span>Cloudy · H 62° L 38°</span></div></div>
      <div class="hr"></div>
      <div class="hrs">${['6 PM', '7 PM', '8 PM', '9 PM', '10 PM'].map((h, i) => `<div><span>${h}</span><b>${49 - i}°</b></div>`).join('')}</div>
    </div></div>

    <div class="group-t">Gradient themes</div>
    <div class="group">
      <div class="row col"><div class="swatches themes">${themeBtns}</div></div>
      ${customGrad}${flowRows}
    </div>

    <div class="group-t">Solid colors</div>
    <div class="group">
      <div class="row col">
        <div class="swatches">${presetBtns}<button class="sw" data-preset="custom" aria-pressed="${ap.preset === 'custom'}"><i style="background:${customBg}">${ap.preset === 'custom' ? svg('<path d="M5 12l5 5 9-10"></path>', 18, 2.6) : ''}</i>Custom</button></div>
      </div>
      ${ap.preset === 'custom' ? `
      <div class="row"><div class="row-l"><div class="row-t">Color</div></div><div class="row-r">${cdot('colorA', ap.colorA, 'Glass color')}</div></div>
      <div class="row"><div class="row-l"><div class="row-t">Gradient</div><div class="row-d">Blend into a second color across the glass.</div></div><div class="row-r">${ap.gradient ? cdot('colorB', ap.colorB, 'Second color') : ''}${sw('gradient', ap.gradient, 'Gradient')}</div></div>` : ''}
      <div class="row col"><div class="row-t">Opacity</div>${slider('opacity', ap.opacity, 0, 1, 0.01, 'Clear', 'Rich', 'pct')}</div>
      <div class="row col"><div class="row-t">Shine</div>${slider('highlight', ap.highlight, 0, 0.5, 0.01, 'Matte', 'Glossy', 'pct2')}</div>
      <div class="row"><div class="row-l"><div class="row-t">Material</div><div class="row-d">Acrylic blurs your wallpaper the most. Blur is lighter. Mica follows Windows and dims when you click away.</div></div>${seg('material', ap.material, [['acrylic', 'Acrylic'], ['blur', 'Blur'], ['mica', 'Mica']])}</div>
      ${ap.material === 'acrylic' ? `<div class="row"><div class="row-l"><div class="row-t">Stay glassy when not focused</div><div class="row-d">Windows normally swaps acrylic for flat gray when you click away. Keep this on to stay glass all the time.</div></div>${sw('alwaysGlass', ap.alwaysGlass, 'Stay glassy when not focused')}</div>` : ''}
    </div>

    <div class="group-t">Glow border</div>
    <div class="group">
      <div class="row col"><div class="glows">${glowCards}</div></div>
      ${!['none', 'rainbow', 'theme', 'wave'].includes(ap.glow) ? `<div class="row"><div class="row-l"><div class="row-t">Color${['duo', 'twin'].includes(ap.glow) ? 's' : ''}</div><div class="row-d">Match it to your RGB.</div></div><div class="row-r">${cdot('glowColor', ap.glowColor, 'Glow color')}${['duo', 'twin'].includes(ap.glow) ? cdot('glowColor2', ap.glowColor2, 'Second glow color') : ''}</div></div>` : ''}
      ${ap.glow !== 'none' && ap.glow !== 'solid' ? `<div class="row col"><div class="row-t">Speed</div>${slider('glowSpeed', ap.glowSpeed, 0.25, 3, 0.05, 'Slow', 'Fast', 'x')}</div>` : ''}
      <div class="row"><div class="row-l"><div class="row-t">Sync with music &amp; room RGB</div><div class="row-d">Coming with the room lighting setup: audio-reactive edges and one pattern across fans, strips and this widget.</div></div><span class="status busy">Soon</span></div>
      ${ap.glow !== 'none' ? `<div class="row col"><div class="row-t">Thickness</div>${slider('glowWidth', ap.glowWidth, 1, 8, 0.5, 'Fine', 'Bold', 'px')}</div>` : ''}
    </div>`;
}
function afterAppearance() {
  const ap = S.cfg.appearance;
  applyAppearance($('#mini'), ap);
  document.querySelectorAll('[data-gp]').forEach((el) => {
    const g = el.parentElement.dataset.glow;
    applyAppearance(el, { ...ap, glow: g, opacity: 0.3, preset: ap.preset });
  });
}

function hostOf(u) {
  try {
    return new URL(u.replace(/^webcal:/, 'https:')).hostname.replace(/^www\./, '');
  } catch {
    return 'link';
  }
}
function paneCalendars() {
  const cals = S.cfg.calendars;
  const list = cals.length
    ? `<div class="group">${cals.map((c, i) => {
        const st = S.calStatus[i];
        const status = !st ? '' : st.busy ? `<span class="status busy">Checking…</span>` : st.ok ? `<span class="status ok">${svg('<path d="M5 12l5 5 9-10"></path>', 13, 2.6)}${st.count} events</span>` : `<span class="status bad">Can’t load</span>`;
        return `<div class="row indent">
          <span class="cal-dot" style="background:${esc(c.color)}"></span>
          <div class="row-l"><div class="row-t">${esc(c.name || 'Untitled')}</div><div class="row-d">${esc(hostOf(c.ics))}${st && !st.ok && !st.busy ? ` · ${esc(st.error)}` : st?.next ? ` · next: ${esc(st.next)}` : ''}</div></div>
          <div class="row-r">${status}<button class="btn" data-edit="${i}">Edit</button>${sw(`cal-on-${i}`, c.enabled !== false, `Show ${c.name}`)}</div>
        </div>`;
      }).join('')}</div>`
    : `<div class="group"><div class="empty-state"><div class="big">${svg('<rect x="4" y="5" width="16" height="15" rx="3"></rect><path d="M4 10h16M9 3v4M15 3v4"></path>', 26, 1.8)}</div><h3>No calendars yet</h3><div>Add Google, Outlook or iCloud calendars — it takes about a minute.</div></div></div>`;
  return `
    <div class="pane-h"><h1>Calendars</h1><p>Events show in the expanded view and as “Next” on the compact widget. Each calendar connects with its private iCal link — read-only, nothing to sign in to.</p></div>
    ${list}
    <div style="margin-top:14px;display:flex;gap:10px"><button class="btn primary" id="add-cal">${svg('<path d="M12 5v14M5 12h14"></path>', 15, 2.2)}Add calendar</button>${cals.length ? `<button class="btn" id="test-cals">Check all</button>` : ''}</div>
    <p class="hint">Calendars refresh every 5 minutes. Google can take a few hours to show changes in these links — that delay is on Google’s side.</p>`;
}
function afterCalendars() {
  S.cfg.calendars.forEach((c, i) => {
    if (!S.calStatus[i]) testCalendar(i);
  });
}
async function checkIcs(url) {
  const txt = await invoke('fetch_text', { url: url.trim() });
  if (!/BEGIN:VCALENDAR/.test(txt)) throw new Error('That link didn’t return a calendar');
  const now = new Date();
  const evs = occurrences(txt, now, new Date(now.getTime() + 42 * 864e5)).sort((a, b) => a.start - b.start);
  return { count: evs.length, next: evs[0]?.title || '' };
}
async function testCalendar(i) {
  const c = S.cfg.calendars[i];
  S.calStatus[i] = { busy: true };
  if (S.pane === 'calendars') renderPane();
  try {
    S.calStatus[i] = { ok: true, ...(await checkIcs(c.ics)) };
  } catch (e) {
    S.calStatus[i] = { ok: false, error: String(e.message || e).slice(0, 80) };
  }
  if (S.pane === 'calendars') renderPane();
}

function paneWidgets() {
  const sb = S.cfg.supabase;
  const conn = S.conn || lastConn();
  const connStatus = !sb.token
    ? `<span class="status busy">Not connected</span>`
    : S.connBusy ? `<span class="status busy"><i class="spin" aria-hidden="true"></i>Testing…</span>`
    : !conn ? `<span class="status busy"><i class="spin" aria-hidden="true"></i>Checking…</span>`
    : conn.ok ? `<span class="status ok">${svg('<path d="M5 12l5 5 9-10"></path>', 13, 2.6)}Connected</span>`
    : `<span class="status bad">${esc(conn.error)}</span>`;
  return `
    <div class="pane-h"><h1>Widgets</h1><p>Add your own dashboards under the clock. Click any tile on the desktop to open the full page.</p></div>
    <div class="group-t">2b connection</div>
    <div class="group">
      <div class="row"><span class="row-ic" style="background:linear-gradient(160deg,#5e5ce6,#3634a3)">${svg('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"></path><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"></path>', 16)}</span>
        <div class="row-l"><div class="row-t">Your data</div><div class="row-d">${conn?.ok ? esc(conn.summary) : 'Home Cut, Activity, Plants, Slava and nofo all read live from your 2b database.'}</div></div>${connStatus}</div>
      <div class="row col">
        <div class="field-wrap"><input class="field mono" id="token" type="password" placeholder="Paste your widget token (starts with gw_)" value="${esc(sb.token)}" spellcheck="false" autocomplete="off"><button class="btn ghost eye" id="eye" type="button" aria-label="Show token">${svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="3"></circle>', 16)}</button></div>
        <div style="display:flex;gap:10px;align-items:center"><button class="btn" id="test-conn" ${S.connBusy ? 'disabled aria-busy="true"' : ''}>${S.connBusy ? '<i class="spin" aria-hidden="true"></i>Testing…' : 'Test connection'}</button><span class="hint" style="margin:0">The token only lets the widget read these dashboards and log a workout. It lives in this PC’s settings file.</span></div>
      </div>
    </div>
    <div class="group-t">Tiles</div>
    <div class="group">${WIDGETS.map((w) => `
      <div class="row"><img class="row-app" src="/icons/${WICON[w.id]}-192.png" alt="" width="30" height="30">
        <div class="row-l"><div class="row-t">${w.name}</div><div class="row-d">${w.desc}</div></div>
        <div class="row-r"><button class="btn ghost" data-open="${w.id}">Open</button>${sw(`w-${w.id}`, S.cfg.widgets[w.id], `Show ${w.name}`)}</div>
      </div>`).join('')}
    </div>
    <div class="group-t">PC stats panel</div>
    <div class="group">
      <div class="row"><span class="row-ic" style="background:linear-gradient(160deg,#30d158,#0a84ff)">${svg('<rect x="4" y="4" width="16" height="16" rx="2"></rect><rect x="9" y="9" width="6" height="6"></rect><path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2"></path>', 16)}</span>
        <div class="row-l"><div class="row-t">Show PC stats</div><div class="row-d">A second glass panel with CPU, GPU and RAM load, temperatures, network, drives, and recent Windows errors explained in plain English. Drag it anywhere.</div></div>${sw('stats-on', S.cfg.stats.enabled, 'Show PC stats panel')}</div>
      ${S.cfg.stats.enabled ? `<div class="row"><div class="row-l"><div class="row-t">Include minor issues</div><div class="row-d">App crashes and service hiccups, not just serious problems.</div></div>${sw('stats-low', S.cfg.stats.showLow !== false, 'Include minor issues')}</div>` : ''}
    </div>
    ${S.cfg.widgets.homecut ? `<div class="group-t">Home Cut</div><div class="group"><div class="row"><div class="row-l"><div class="row-t">Daily water goal</div><div class="row-d">The water bar fills toward this. Tap +8 or +16 on the tile to log a glass.</div></div>${seg('water', S.cfg.widgets.waterGoal, [[64, '64 oz'], [80, '80 oz'], [100, '100 oz'], [128, '128 oz']])}</div></div>` : ''}
    <details class="group" style="margin-top:22px"><summary class="row" style="cursor:default;list-style:none"><div class="row-l"><div class="row-t">Advanced</div><div class="row-d">Database address and public key — already set for your 2b project.</div></div></summary>
      <div class="row col"><input class="field mono" id="sb-url" value="${esc(sb.url)}" spellcheck="false"><input class="field mono" id="sb-key" value="${esc(sb.key)}" spellcheck="false"><div><button class="btn" id="sb-reset">Reset to defaults</button></div></div>
    </details>`;
}
function afterWidgets() {
  // Re-check quietly whenever the pane opens; the last result shows meanwhile.
  if (S.cfg.supabase.token && !S.conn && !S.connBusy) testConnection({ quiet: true });
}
const CONN_KEY = 'gw-conn';
function lastConn() {
  try {
    const c = JSON.parse(localStorage.getItem(CONN_KEY) || 'null');
    return c && c.token === S.cfg.supabase.token ? c : null;
  } catch { return null; }
}
async function testConnection({ quiet = false } = {}) {
  const sb = S.cfg.supabase;
  if (!sb.token || S.connBusy) return;
  S.connBusy = true;
  if (S.pane === 'widgets') renderPane(true);
  const started = Date.now();
  let result;
  try {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const txt = await invoke('post_json', { url: `${sb.url.replace(/\/$/, '')}/rest/v1/rpc/widget_snapshot`, apikey: sb.key, body: JSON.stringify({ p_token: sb.token, p_today: today }) });
    const j = JSON.parse(txt);
    result = { ok: true, summary: `${j.plants?.length ?? 0} plants · ${j.cut?.today?.meals ?? 0} meals logged today · ${Object.keys(j.feed || {}).length} mirrored feeds` };
  } catch (e) {
    const msg = String(e);
    result = { ok: false, error: /invalid widget token/.test(msg) ? 'Token not recognized' : 'Can’t reach 2b' };
  }
  // Keep the spinner up long enough to register, even when 2b answers instantly.
  const wait = 700 - (Date.now() - started);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  S.connBusy = false;
  S.conn = result;
  try { localStorage.setItem(CONN_KEY, JSON.stringify({ ...result, token: sb.token, at: Date.now() })); } catch { /* storage unavailable */ }
  if (S.pane === 'widgets') renderPane(true);
  if (!quiet) toast(result.ok ? 'Connected to 2b' : result.error);
}

function paneWeather() {
  const c = S.cfg;
  return `
    <div class="pane-h"><h1>Weather & Clock</h1><p>Forecasts come from Open-Meteo and refresh every 15 minutes.</p></div>
    <div class="group-t">Location</div>
    <div class="group">
      <div class="row"><span class="row-ic" style="background:linear-gradient(160deg,#40c8ff,#0a84ff)">${svg('<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"></path><circle cx="12" cy="10" r="2.5"></circle>', 16)}</span>
        <div class="row-l"><div class="row-t">${esc(c.location.name)}</div><div class="row-d">${(+c.location.lat).toFixed(3)}, ${(+c.location.lon).toFixed(3)}</div></div></div>
      <div class="row col"><input class="field" id="geo" type="search" placeholder="Search for a city or neighborhood…" autocomplete="off">
        <div id="geo-res">${S.geo.length ? `<div class="results">${S.geo.map((g, i) => `<button data-geo="${i}"><span>${esc(g.name)}</span><small>${esc([g.admin1, g.country].filter(Boolean).join(', '))}</small></button>`).join('')}</div>` : ''}</div></div>
    </div>
    <div class="group-t">World clocks</div>
    <div class="group">
      ${(c.clocks || []).map((k, i) => `<div class="row"><span class="row-ic" style="background:linear-gradient(160deg,#ff9f0a,#ff375f)">${svg('<circle cx="12" cy="12" r="8"></circle><path d="M12 8v4l3 2"></path>', 16)}</span>
        <div class="row-l"><input class="field inline-name" data-clock-name="${i}" value="${esc(k.name)}" aria-label="Clock name"><div class="row-d">${esc(k.tz.replace(/_/g, ' '))} · ${esc(tzNow(k.tz))}</div></div>
        <div class="row-r"><button class="btn ghost" data-clock-del="${i}" aria-label="Remove ${esc(k.name)}">Remove</button>${sw(`clock-on-${i}`, k.enabled !== false, `Show ${k.name}`)}</div></div>`).join('')}
      <div class="row col">
        <div class="chips-row" style="display:flex;flex-wrap:wrap">${QUICK_TZ.filter(([, tz]) => !(c.clocks || []).some((k) => k.tz === tz)).map(([n, tz]) => `<button type="button" class="qchip" data-addtz="${tz}" data-addname="${n}">+ ${n}</button>`).join('')}</div>
        <input class="field" id="tz" type="search" placeholder="Or search any city or time zone…" autocomplete="off">
        <div id="tz-res"></div>
      </div>
    </div>
    <p class="hint">World clocks show under the date on the widget. Turn any of them off without deleting it.</p>
    <div class="group-t">Display</div>
    <div class="group">
      <div class="row"><div class="row-l"><div class="row-t">Temperature</div><div class="row-d">Both shows °F with °C beside it — handy for learning the conversion.</div></div>${seg('units', c.units, [['fahrenheit', '°F'], ['celsius', '°C'], ['both', 'Both']])}</div>
      <div class="row"><div class="row-l"><div class="row-t">Clock</div></div>${seg('clock', c.clock24h ? '24' : '12', [['12', '12-hour'], ['24', '24-hour']])}</div>
    </div>`;
}

function paneAbout() {
  return `
    <div class="pane-h"><h1>About</h1><p>Glass Widget — a liquid-glass desktop widget for time, weather, calendars and your own dashboards.</p></div>
    <div class="group">
      <div class="row"><div class="row-l"><div class="row-t">Start with Windows</div><div class="row-d">Launch quietly to the tray when you sign in.</div></div>${sw('autostart', S.autostart, 'Start with Windows')}</div>
    </div>
    <div class="group-t">Keyboard shortcuts</div>
    <div class="group">
      <div class="row"><div class="row-l"><div class="row-t">Keyboard shortcuts</div><div class="row-d">Cycle the widget and the PC stats panel from anywhere.</div></div>${sw('sc-on', S.cfg.shortcuts.enabled !== false, 'Size keyboard shortcuts')}</div>
      ${S.cfg.shortcuts.enabled !== false ? [['widget', 'Widget', 'Small → Medium → Large → Hidden'], ['stats', 'PC stats', 'Small → Wide → Hidden']].map(([k, n, d]) => `<div class="row"><div class="row-l"><div class="row-t">${n}</div><div class="row-d">${d}</div></div><input class="field mono keycap" data-sc="${k}" value="${esc(prettyCombo(S.cfg.shortcuts[k]))}" readonly aria-label="${n} shortcut — click, then press keys"></div>`).join('') : ''}
    </div>
    <p class="hint">Click a shortcut, then press the keys you want (include Ctrl, Alt or Shift). Press Esc to cancel.</p>
    <div class="group-t">Files</div>
    <div class="group">
      <div class="row"><div class="row-l"><div class="row-t">Settings file</div><div class="row-d">Everything here is saved to <span class="kbd">config.json</span>.</div></div><button class="btn" id="cfg-folder">Show in Explorer</button></div>
      <div class="row"><div class="row-l"><div class="row-t">Source</div><div class="row-d">Gabriel-is/glass-widget</div></div><button class="btn" data-url="https://github.com/Gabriel-is/glass-widget">Open on GitHub</button></div>
    </div>
    <p class="hint">Tip: drag the widget anywhere by its glass. Lock it in place from the tray icon. Press <span class="kbd">Esc</span> to collapse the calendar view.</p>`;
}

function prettyCombo(c) { return String(c || '').split('+').map((x) => x.length === 1 ? x.toUpperCase() : x[0].toUpperCase() + x.slice(1)).join(' + '); }
const PANES = { appearance: paneAppearance, calendars: paneCalendars, widgets: paneWidgets, weather: paneWeather, about: paneAbout };
const AFTER = { appearance: afterAppearance, calendars: afterCalendars, widgets: afterWidgets };

// ---------- events (delegated) ----------
const content = $('#content');
content.addEventListener('click', (e) => {
  const t = e.target;
  const ap = S.cfg.appearance;
  const preset = t.closest('[data-preset]');
  if (preset) { ap.preset = preset.dataset.preset; save(); renderPane(); return; }
  const glow = t.closest('[data-glow]');
  if (glow) { ap.glow = glow.dataset.glow; save(); renderPane(); return; }
  const segBtn = t.closest('[data-seg] button');
  if (segBtn) {
    const name = segBtn.parentElement.dataset.seg, v = segBtn.dataset.v;
    if (name === 'material') ap.material = v;
    if (name === 'angle') ap.angle = Number(v);
    if (name === 'units') S.cfg.units = v;
    if (name === 'clock') S.cfg.clock24h = v === '24';
    if (name === 'water') S.cfg.widgets.waterGoal = Number(v);
    save();
    renderPane();
    return;
  }
  if (t.closest('#stop-add')) { ap.stops = [...(ap.stops || []), '#ffd23f'].slice(0, 4); save(); renderPane(); return; }
  if (t.closest('#stop-del')) { ap.stops = (ap.stops || []).slice(0, -1); save(); renderPane(); return; }
  if (t.closest('#add-cal')) return openCalSheet(-1);
  if (t.closest('#test-cals')) { S.calStatus = {}; return renderPane(); }
  const ed = t.closest('[data-edit]');
  if (ed) return openCalSheet(+ed.dataset.edit);
  if (t.closest('#test-conn')) return testConnection();
  if (t.closest('#eye')) { const f = $('#token'); f.type = f.type === 'password' ? 'text' : 'password'; return; }
  const op = t.closest('[data-open]');
  if (op) return op.dataset.open === 'storage' ? invoke('open_storage') : open(LINKS[op.dataset.open]);
  const u = t.closest('[data-url]');
  if (u) return open(u.dataset.url);
  if (t.closest('#cfg-folder')) return invoke('open_config_folder');
  if (t.closest('#sb-reset')) { Object.assign(S.cfg.supabase, { url: SUPABASE_DEFAULT.url, key: SUPABASE_DEFAULT.key }); save(); renderPane(); return; }
  const at = t.closest('[data-addtz]');
  if (at) { S.cfg.clocks.push({ name: at.dataset.addname, tz: at.dataset.addtz, enabled: true }); save(); renderPane(); toast(`${at.dataset.addname} clock added`); return; }
  const cd = t.closest('[data-clock-del]');
  if (cd) { S.cfg.clocks.splice(+cd.dataset.clockDel, 1); save(); renderPane(); return; }
  const g = t.closest('[data-geo]');
  if (g) {
    const r = S.geo[+g.dataset.geo];
    S.cfg.location = { name: r.name, lat: r.latitude, lon: r.longitude };
    S.geo = [];
    save();
    renderPane();
    toast(`Weather set to ${r.name}`);
  }
});

content.addEventListener('input', (e) => {
  const t = e.target;
  const ap = S.cfg.appearance;
  if (t.type === 'range') {
    const v = parseFloat(t.value);
    t.style.setProperty('--p', `${((v - t.min) / (t.max - t.min)) * 100}%`);
    if (t.id in ap) ap[t.id] = v;
    afterAppearance();
    save();
    return;
  }
  if (t.type === 'color') {
    t.parentElement.style.background = t.value;
    if (t.id.startsWith('stop-')) { const i = +t.id.slice(5); ap.stops = [...(ap.stops || [])]; ap.stops[i] = t.value; }
    else if (t.id in ap) ap[t.id] = t.value;
    afterAppearance();
    save();
    return;
  }
  if (t.id === 'token') { S.cfg.supabase.token = t.value.trim(); S.conn = null; save(); return; }
  if (t.id === 'sb-url') { S.cfg.supabase.url = t.value.trim(); save(); return; }
  if (t.id === 'sb-key') { S.cfg.supabase.key = t.value.trim(); save(); return; }
  if (t.id === 'geo') return geoSearch(t.value);
  if (t.dataset.clockName != null) { S.cfg.clocks[+t.dataset.clockName].name = t.value; save(); return; }
  if (t.id === 'tz') {
    const q = t.value.trim().toLowerCase().replace(/\s+/g, '_');
    const hits = q.length < 2 ? [] : ALL_TZ.filter((z) => z.toLowerCase().includes(q)).slice(0, 6);
    $('#tz-res').innerHTML = hits.length ? `<div class="results">${hits.map((z) => `<button data-addtz="${z}" data-addname="${esc(z.split('/').pop().replace(/_/g, ' '))}"><span>${esc(z.split('/').pop().replace(/_/g, ' '))}</span><small>${esc(z)} · ${esc(tzNow(z))}</small></button>`).join('')}</div>` : (q.length >= 2 ? `<p class="hint">No time zone matches — try a big nearby city.</p>` : '');
    return;
  }
});

content.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.type !== 'checkbox') return;
  if (t.id === 'gradient') { S.cfg.appearance.gradient = t.checked; save(); renderPane(); return; }
  if (t.id === 'flow') { S.cfg.appearance.flow = t.checked; save(); renderPane(); return; }
  if (t.id === 'alwaysGlass') { S.cfg.appearance.alwaysGlass = t.checked; save(); return; }
  if (t.id.startsWith('w-')) { S.cfg.widgets[t.id.slice(2)] = t.checked; save(); renderNav(); renderPane(); return; }
  if (t.id.startsWith('clock-on-')) { S.cfg.clocks[+t.id.slice(9)].enabled = t.checked; save(); return; }
  if (t.id.startsWith('cal-on-')) { S.cfg.calendars[+t.id.slice(7)].enabled = t.checked; save(); return; }
  if (t.id === 'stats-on') { S.cfg.stats.enabled = t.checked; save(); renderPane(); return; }
  if (t.id === 'stats-low') { S.cfg.stats.showLow = t.checked; save(); return; }
  if (t.id === 'sc-on') { S.cfg.shortcuts.enabled = t.checked; save(); renderPane(); return; }
  if (t.id === 'autostart') {
    try { t.checked ? await autoOn() : await autoOff(); S.autostart = t.checked; toast(t.checked ? 'Will start with Windows' : 'Won’t start with Windows'); }
    catch { t.checked = !t.checked; toast('Couldn’t change that'); }
  }
});
content.addEventListener('focusout', (e) => {
  if (e.target.id === 'token' && S.cfg.supabase.token) testConnection();
});

let geoT;
function geoSearch(q) {
  clearTimeout(geoT);
  if (q.trim().length < 2) { S.geo = []; $('#geo-res').innerHTML = ''; return; }
  geoT = setTimeout(async () => {
    try {
      const txt = await invoke('fetch_text', { url: `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q.trim())}&count=6&language=en&format=json` });
      S.geo = JSON.parse(txt).results || [];
    } catch { S.geo = []; }
    $('#geo-res').innerHTML = S.geo.length ? `<div class="results">${S.geo.map((g, i) => `<button data-geo="${i}"><span>${esc(g.name)}</span><small>${esc([g.admin1, g.country].filter(Boolean).join(', '))}</small></button>`).join('')}</div>` : `<p class="hint">No matches yet…</p>`;
  }, 280);
}

// ---------- calendar sheet ----------
const GUIDES = {
  google: {
    label: 'Google',
    btn: ['Open Google Calendar settings', 'https://calendar.google.com/calendar/u/0/r/settings'],
    steps: [
      'Click the button above. Google Calendar opens to <b>Settings</b>.',
      'In the left column under <b>Settings for my calendars</b>, click the calendar you want.',
      'Scroll down to <b>Integrate calendar</b> and copy <b>Secret address in iCal format</b> (it ends in <span class="k">basic.ics</span>).',
      'Paste it below. Keep it private — anyone with this link can see that calendar.'
    ],
    note: 'Calendars you subscribed to <i>by URL</i> (like a work Outlook feed) don’t get a secret address. Use the original link instead — pick <b>Outlook</b> above.'
  },
  outlook: {
    label: 'Outlook / Microsoft 365',
    btn: ['Open Outlook calendar sharing', 'https://outlook.office.com/calendar/options/calendar/SharedCalendars'],
    steps: [
      'Click the button above and sign in to Outlook on the web.',
      'Under <b>Publish a calendar</b>, pick the calendar and set permissions to <b>Can view all details</b>.',
      'Click <b>Publish</b>, then copy the <b>ICS</b> link (not the HTML one).',
      'Paste it below.'
    ],
    note: 'Already subscribed to your work calendar in Google? That same .ics link works here — find it in Google Calendar under that calendar’s settings.'
  },
  icloud: {
    label: 'iCloud',
    btn: ['Open iCloud Calendar', 'https://www.icloud.com/calendar/'],
    steps: [
      'Open iCloud Calendar (button above) or Calendar on your iPhone or Mac.',
      'Click the share icon next to the calendar and turn on <b>Public Calendar</b>.',
      'Copy the link — it starts with <span class="k">webcal://</span>, which works fine.',
      'Paste it below.'
    ]
  },
  other: {
    label: 'Other',
    steps: ['Any calendar that offers an iCal / ICS subscription link works — Proton, Fastmail, sports schedules, school calendars.', 'Paste the <span class="k">https://</span> or <span class="k">webcal://</span> link below.']
  }
};

function openCalSheet(index) {
  const editing = index >= 0;
  const c = editing ? { ...S.cfg.calendars[index] } : { name: '', ics: '', color: CAL_COLORS[S.cfg.calendars.length % CAL_COLORS.length], enabled: true };
  let provider = /outlook|office/.test(c.ics) ? 'outlook' : /icloud/.test(c.ics) ? 'icloud' : editing && c.ics && !/google/.test(c.ics) ? 'other' : 'google';
  let tested = null;
  const back = $('#sheet');

  const draw = () => {
    const g = GUIDES[provider];
    back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-t">
      <h2 id="sheet-t">${editing ? 'Edit calendar' : 'Add a calendar'}</h2>
      <p class="sub">${editing ? 'Update the name, color or link.' : 'Where does this calendar live?'}</p>
      ${seg('provider', provider, Object.entries(GUIDES).map(([k, v]) => [k, v.label]))}
      <div class="guide">
        ${g.btn ? `<button class="btn" data-url="${g.btn[1]}">${g.btn[0]} ${svg('<path d="M7 17L17 7M9 7h8v8"></path>', 13, 2)}</button>` : ''}
        <ol class="steps">${g.steps.map((s) => `<li><span>${s}</span></li>`).join('')}</ol>
        ${g.note ? `<p class="hint" style="margin-top:12px">${g.note}</p>` : ''}
      </div>
      <div class="form">
        <label>Calendar link<input class="field mono" id="c-ics" value="${esc(c.ics)}" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" spellcheck="false" autocomplete="off"></label>
        <div class="two"><label>Name<input class="field" id="c-name" value="${esc(c.name)}" placeholder="Personal, Work, Family…"></label><button class="btn" id="c-test">Test link</button></div>
        <div class="test-out" id="c-out">${tested ? (tested.ok ? `<span class="status ok">${svg('<path d="M5 12l5 5 9-10"></path>', 13, 2.6)}Found ${tested.count} events in the next 6 weeks${tested.next ? ` — next: ${esc(tested.next)}` : ''}</span>` : `<span class="status bad">${esc(tested.error)}</span>`) : ''}</div>
        <label>Color<div class="palette">${CAL_COLORS.map((col) => `<button type="button" data-col="${col}" style="background:${col}" aria-label="Color ${col}" aria-pressed="${col === c.color}"></button>`).join('')}</div></label>
      </div>
      <div class="sheet-actions">
        <div>${editing ? `<button class="btn danger" id="c-del">Remove</button>` : ''}</div>
        <div class="right"><button class="btn" id="c-cancel">Cancel</button><button class="btn primary" id="c-save">${editing ? 'Save' : 'Add calendar'}</button></div>
      </div>
    </div>`;
  };
  const close = () => { back.hidden = true; back.innerHTML = ''; back.onclick = back.oninput = back.onkeydown = null; };
  draw();
  back.hidden = false;
  setTimeout(() => $('#c-ics')?.focus(), 50);

  back.oninput = (e) => {
    if (e.target.id === 'c-ics') { c.ics = e.target.value.trim(); tested = null; $('#c-out').innerHTML = ''; }
    if (e.target.id === 'c-name') c.name = e.target.value;
  };
  back.onkeydown = (e) => { if (e.key === 'Escape') close(); };
  back.onclick = async (e) => {
    const t = e.target;
    if (t === back || t.closest('#c-cancel')) return close();
    const pv = t.closest('[data-seg="provider"] button');
    if (pv) { provider = pv.dataset.v; draw(); return; }
    const col = t.closest('[data-col]');
    if (col) { c.color = col.dataset.col; back.querySelectorAll('[data-col]').forEach((b) => b.setAttribute('aria-pressed', String(b === col))); return; }
    const u = t.closest('[data-url]');
    if (u) return open(u.dataset.url);
    if (t.closest('#c-test')) {
      if (!c.ics) { $('#c-out').innerHTML = `<span class="status bad">Paste a link first</span>`; return; }
      $('#c-out').innerHTML = `<span class="status busy">Checking…</span>`;
      try { tested = { ok: true, ...(await checkIcs(c.ics)) }; } catch (err) { tested = { ok: false, error: String(err.message || err).slice(0, 120) }; }
      draw();
      return;
    }
    if (t.closest('#c-del')) {
      S.cfg.calendars.splice(index, 1);
      S.calStatus = {};
      save(true); close(); renderNav(); renderPane(); toast('Calendar removed');
      return;
    }
    if (t.closest('#c-save')) {
      if (!/^(https|webcal):\/\//i.test(c.ics)) { $('#c-out').innerHTML = `<span class="status bad">That doesn’t look like a calendar link — it should start with https:// or webcal://</span>`; return; }
      if (!c.name.trim()) c.name = provider === 'google' ? 'Google' : GUIDES[provider].label.split(' ')[0];
      if (editing) S.cfg.calendars[index] = c; else S.cfg.calendars.push(c);
      S.calStatus = {};
      save(true); close(); renderNav(); renderPane(); toast(editing ? 'Calendar updated' : `${c.name} added`);
    }
  };
}

// ---------- window chrome ----------
$('#tb-min').addEventListener('click', () => getCurrentWindow().minimize());
$('#tb-close').addEventListener('click', () => getCurrentWindow().close());

// ---------- boot ----------
(async function boot() {
  let raw = {};
  try { raw = await invoke('get_config'); } catch {}
  S.cfg = normalize(raw);
  try { S.autostart = await autoIs(); } catch {}
  renderNav();
  renderPane();
})();

// Record a shortcut: focus a keycap field and press a combo.
content.addEventListener('keydown', (e) => {
  const f = e.target.closest && e.target.closest('[data-sc]');
  if (!f) return;
  e.preventDefault();
  if (e.key === 'Escape') { f.blur(); renderPane(); return; }
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
  const mods = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'super'].filter(Boolean);
  if (!mods.length) { toast('Include Ctrl, Alt or Shift'); return; }
  let key = e.code.startsWith('Digit') ? e.code.slice(5) : e.code.startsWith('Key') ? e.code.slice(3).toLowerCase() : e.code.startsWith('Numpad') ? 'num' + e.code.slice(6).toLowerCase() : e.code.toLowerCase();
  const combo = [...mods, key].join('+');
  S.cfg.shortcuts[f.dataset.sc] = combo;
  f.value = prettyCombo(combo);
  save();
  toast(`Shortcut set: ${prettyCombo(combo)}`);
  f.blur();
});
