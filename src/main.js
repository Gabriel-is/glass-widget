import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openUrl } from '@tauri-apps/plugin-opener';
import { icon } from './icons.js';
import { weatherUrl, shapeWeather } from './weather.js';
import { occurrences } from './calendar.js';
import { normalize, applyAppearance } from './config.js';
import { paceGlow } from './pace.js';
import { renderTiles, enabledTiles, setStorage } from './tiles.js';

const card = document.getElementById('card');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
  cfg: null,
  weather: null,
  weatherError: null,
  events: [],
  calErrors: [],
  snap: null,
  snapError: null,
  expanded: false,
  size: 'medium',
  panel: 'calendar',
  lastCompact: 'medium',
  calKey: '',
  lastHeight: 0,
  ics: [],
  range: null,
  viewDay: null,
  viewMonth: null
};

// ---------- formatting ----------
const h12 = () => !S.cfg?.clock24h;
function clockParts(d) {
  const parts = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: h12() }).formatToParts(d);
  const hm = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim();
  const ap = parts.find((p) => p.type === 'dayPeriod')?.value ?? '';
  return { hm, ap };
}
const fmtTime = (d) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: h12() }).format(d);
const fmtDate = (d) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(d);
const hourLabel = (iso) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: h12() }).format(new Date(iso));
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

function eventsOn(day) {
  const a = startOfDay(day), b = addDays(day, 1);
  return S.events.filter((e) => e.start < b && e.end > a).sort((x, y) => (x.allDay === y.allDay ? x.start - y.start : x.allDay ? -1 : 1));
}
const whenLabel = (e) => (e.allDay ? 'All day' : `${fmtTime(e.start)} – ${fmtTime(e.end)}`);

function worldClocks(now) {
  const list = (S.cfg.clocks || []).filter((c) => c.enabled !== false && c.tz);
  if (!list.length) return '';
  const here = ymd(now);
  return list
    .map((c) => {
      try {
        const t = new Intl.DateTimeFormat('en-US', { timeZone: c.tz, hour: 'numeric', minute: '2-digit', hour12: h12() }).format(now);
        const d = new Intl.DateTimeFormat('en-CA', { timeZone: c.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
        const day = d > here ? ' <span class="wc-d">tmrw</span>' : d < here ? ' <span class="wc-d">yest</span>' : '';
        return `<span class="wc"><span class="wc-n">${esc(c.name)}</span> ${t}${day}</span>`;
      } catch {
        return '';
      }
    })
    .join('');
}

// ---------- data ----------
async function loadConfig() {
  let raw = {};
  try {
    raw = await invoke('get_config');
  } catch (e) {
    console.error(e);
  }
  S.cfg = normalize(raw);
  applyAppearance(card, S.cfg.appearance);
  paceGlow(card);
}

async function loadWeather() {
  try {
    const txt = await invoke('fetch_text', { url: weatherUrl(S.cfg) });
    S.weather = shapeWeather(JSON.parse(txt), hourLabel, S.cfg.units);
    S.weatherError = null;
  } catch (e) {
    S.weatherError = String(e);
  }
  render();
}

async function loadCalendars() {
  const cals = (S.cfg.calendars || []).filter((c) => c.ics && c.ics.trim() && c.enabled !== false);
  const errors = [];
  const texts = [];
  await Promise.all(
    cals.map(async (c) => {
      try {
        texts.push({ text: await invoke('fetch_text', { url: c.ics.trim() }), meta: { cal: c.name, color: c.color || '#a5d8ff' } });
      } catch (e) {
        errors.push(`${c.name}: ${e}`);
      }
    })
  );
  S.ics = texts;
  S.calErrors = errors;
  S.range = null;
  ensureRange();
  render();
}

// Expand recurring events for the window around what's on screen (re-expands from cache when you browse).
function ensureRange() {
  const now = new Date();
  const focus = S.viewMonth || new Date(now.getFullYear(), now.getMonth(), 1);
  const from = addDays(new Date(Math.min(focus, new Date(now.getFullYear(), now.getMonth(), 1))), -14);
  const to = addDays(new Date(Math.max(new Date(focus.getFullYear(), focus.getMonth() + 1, 1), addDays(now, 45))), 14);
  if (S.range && S.range.from <= from && S.range.to >= to) return;
  const all = [];
  for (const { text, meta } of S.ics) {
    try {
      all.push(...occurrences(text, from, to, meta));
    } catch (e) {
      console.error(e);
    }
  }
  S.events = all;
  S.range = { from, to };
}

async function rpc(fn, body) {
  const sb = S.cfg.supabase;
  const txt = await invoke('post_json', {
    url: `${sb.url.replace(/\/$/, '')}/rest/v1/rpc/${fn}`,
    apikey: sb.key,
    body: JSON.stringify(body)
  });
  return JSON.parse(txt);
}

async function loadStorage() {
  if (!S.cfg?.widgets?.storage) return;
  try { setStorage(await invoke('storage_overview')); render(); } catch (e) { console.error(e); }
}

async function loadSnapshot() {
  if (!enabledTiles(S.cfg).length || !S.cfg.supabase.token) {
    S.snap = null;
    render();
    return;
  }
  try {
    S.snap = await rpc('widget_snapshot', { p_token: S.cfg.supabase.token, p_today: ymd(new Date()) });
    S.snapError = null;
  } catch (e) {
    S.snapError = String(e);
  }
  render();
}

// ---------- views ----------
function weatherBlockCompact() {
  const w = S.weather;
  if (!w) {
    return `<div class="col wx"><span class="cond ${S.weatherError ? 'err' : 'dim'}">${S.weatherError ? 'Weather unavailable' : 'Loading weather…'}</span></div>`;
  }
  return `
    <div class="col wx">
      <div class="now">${icon(w.icon, 52)}<span class="temp">${w.temp}</span></div>
      <span class="cond">${esc(w.label)}</span>
      <span class="hl dim">H ${w.hi} · L ${w.lo} · ${esc(S.cfg.location.name)}</span>
    </div>`;
}

function nextEventLine(now) {
  if (!(S.cfg.calendars || []).some((c) => c.ics)) return 'Add a calendar in Settings';
  const upcoming = S.events
    .filter((e) => !e.allDay && e.start > now && e.start < addDays(startOfDay(now), 2))
    .sort((a, b) => a.start - b.start)[0];
  if (!upcoming) return 'Nothing else today';
  const tomorrow = upcoming.start >= addDays(startOfDay(now), 1);
  return `Next: ${esc(upcoming.title)} · ${tomorrow ? 'Tomorrow ' : ''}${fmtTime(upcoming.start)}`;
}

const SIZES = [['small', 'S', 'Small'], ['medium', 'M', 'Medium'], ['large', 'L', 'Large']];
function sizeSwitch(extra = '') {
  const keys = S.cfg.shortcuts?.enabled === false ? null : S.cfg.shortcuts || {};
  const combo = (k, d) => (keys ? ` (${(keys[k] || d).replace(/\b\w/g, (c) => c.toUpperCase())})` : '');
  return `<div class="sizes ${extra}" role="group" aria-label="Widget size">${SIZES.map(([id, l, name], i) =>
    `<button type="button" data-size="${id}" aria-pressed="${S.size === id}" title="${name}${combo(id, 'ctrl+alt+' + (i + 1))}" aria-label="${name}">${l}</button>`).join('')}</div>`;
}

function renderCompact(now) {
  const { hm, ap } = clockParts(now);
  const hours = S.weather?.hours ?? [];
  const tiles = S.size === 'medium' ? renderTiles(S.cfg, S.snap, S.snapError, now, false) : '';
  card.classList.remove('expanded');
  card.classList.add('compact');
  card.classList.toggle('small', S.size === 'small');
  card.innerHTML = `
    ${sizeSwitch('float')}
    <div class="hit" id="hit">
      <div class="row">
        <div class="col">
          <div class="time"><span class="hm">${hm}</span><span class="ap">${ap}</span></div>
          <span class="date">${fmtDate(now)}</span>
          ${worldClocks(now) ? `<div class="wcs">${worldClocks(now)}</div>` : ''}
        </div>
        ${weatherBlockCompact()}
      </div>
      <div class="divider"></div>
      <div class="hours">${hours.map((h) => `<div class="h"><span class="t">${h.t}</span><span class="v">${h.temp}</span></div>`).join('')}</div>
      <div class="foot">
        <span>${nextEventLine(now)}</span>
        <span class="more">Calendar ${icon('chevron', 16, 2)}</span>
      </div>
    </div>
    ${tiles}`;
}

function dayTitle(d, now) {
  const diff = Math.round((startOfDay(d) - startOfDay(now)) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric' }).format(d);
}

function compass(deg) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg || 0) % 360) / 45) % 8];
}
function weatherDetail(w) {
  const d = w.detail;
  const hrs = d.next24.filter((_, i) => i % 4 === 0).slice(0, 6);
  const temps = d.next24.map((h) => h.raw);
  const tmin = Math.min(...temps), tmax = Math.max(...temps);
  const W = 100, H = 40;
  const pts = d.next24.map((h, i) => `${((i / Math.max(1, d.next24.length - 1)) * W).toFixed(2)},${(H - ((h.raw - tmin) / Math.max(1, tmax - tmin)) * (H - 6) - 3).toFixed(2)}`).join(' ');
  const wkMin = Math.min(...d.week.map((x) => x.loRaw)), wkMax = Math.max(...d.week.map((x) => x.hiRaw));
  const span = Math.max(1, wkMax - wkMin);
  const dayName = (ds, i) => (i === 0 ? 'Today' : new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(new Date(`${ds}T12:00`)));
  return `<div class="grid3 wx-grid">
    <section class="panel">
      <div class="ph"><h2>Now in ${esc(S.cfg.location.name)}</h2><button class="today-pill" type="button" id="wx-back">Calendar</button></div>
      <div class="wx-now">${icon(w.icon, 56, 1.3)}<div><div class="wx-big">${w.temp}</div><div>${esc(w.label)}</div></div></div>
      <div class="wx-stats">
        <div><span class="dim">Feels like</span><b>${d.feels}</b></div>
        <div><span class="dim">Humidity</span><b>${Math.round(d.humidity ?? 0)}%</b></div>
        <div><span class="dim">Wind</span><b>${Math.round(d.wind ?? 0)} ${esc(d.windUnit)} ${compass(d.windDir)}</b></div>
        <div><span class="dim">UV index</span><b>${d.uv == null ? '–' : Math.round(d.uv)}</b></div>
        <div><span class="dim">High / low</span><b>${w.hi} / ${w.lo}</b></div>
        <div><span class="dim">Rain chance</span><b>${d.week[0]?.pop ?? 0}%</b></div>
      </div>
      <div class="note">${w.today ? `Sunrise ${fmtTime(new Date(w.today.sunrise))} · Sunset ${fmtTime(new Date(w.today.sunset))}` : ''}</div>
    </section>
    <section class="panel">
      <h2>Next 24 hours</h2>
      <svg class="wx-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="#fff" stroke-width="1.2" vector-effect="non-scaling-stroke" stroke-linejoin="round"></polyline></svg>
      <div class="wx-hours">${hrs.map((h) => `<div><span class="dim">${h.t}</span>${icon(h.icon, 20, 1.6)}<b>${h.temp}</b><span class="pop">${h.pop == null ? '' : h.pop + '%'}</span></div>`).join('')}</div>
    </section>
    <section class="panel">
      <h2>7-day</h2>
      <div class="wx-week">${d.week.map((x, i) => `<div class="wk"><span class="wd">${dayName(x.date, i)}</span>${icon(x.icon, 18, 1.6)}<span class="pop">${x.pop ? x.pop + '%' : ''}</span><span class="lo">${x.lo}</span><span class="rng"><i style="left:${(((x.loRaw - wkMin) / span) * 100).toFixed(1)}%;right:${(((wkMax - x.hiRaw) / span) * 100).toFixed(1)}%"></i></span><span class="hi">${x.hi}</span></div>`).join('')}</div>
    </section>
  </div>`;
}

function renderExpanded(now) {
  const { hm, ap } = clockParts(now);
  const w = S.weather;
  const day = S.viewDay || startOfDay(now);
  const month = S.viewMonth || new Date(now.getFullYear(), now.getMonth(), 1);
  ensureRange();
  const dayEvents = eventsOn(day);
  const next = eventsOn(addDays(day, 1));
  const cals = (S.cfg.calendars || []).filter((c) => c.ics && c.enabled !== false);
  const hasCal = cals.length > 0;
  const isToday = dayKey(day) === dayKey(now);

  let agenda;
  if (!hasCal) {
    agenda = `<div class="empty">No calendars yet. Open <b>Settings → Calendars</b> to add one — it walks you through it.</div>`;
  } else if (!dayEvents.length) {
    agenda = `<div class="empty">Nothing on the calendar ${isToday ? 'today' : 'this day'}.</div>`;
  } else {
    agenda = dayEvents
      .map((e) => `
        <div class="ev ${!e.allDay && e.end < now ? 'past' : ''}">
          <span class="bar" style="background:${esc(e.color)}"></span>
          <div class="col"><span class="title">${esc(e.title)}</span><span class="when">${whenLabel(e)}</span></div>
        </div>`)
      .join('');
  }
  const firstNext = next.find((e) => !e.allDay);
  const nextName = isToday ? 'Tomorrow' : new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(addDays(day, 1));
  const nextLine = hasCal ? `${nextName}: ${next.length} event${next.length === 1 ? '' : 's'}${firstNext ? ` · first at ${fmtTime(firstNext.start)}` : ''}` : '';
  const errLine = S.calErrors.length ? `<div class="note err">${esc(S.calErrors.join(' · '))}</div>` : '';

  const gridStart = addDays(month, -month.getDay());
  const dots = new Map();
  for (const e of S.events) {
    for (let d = startOfDay(e.start); d < e.end; d = addDays(d, 1)) if (!dots.has(dayKey(d))) dots.set(dayKey(d), e.color);
  }
  const lastOfMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const cells = Math.ceil((month.getDay() + lastOfMonth.getDate()) / 7) * 7;
  let monthHtml = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => `<span class="dow">${d}</span>`).join('');
  for (let i = 0; i < cells; i++) {
    const d = addDays(gridStart, i);
    const today = dayKey(d) === dayKey(now);
    const sel = dayKey(d) === dayKey(day);
    const other = d.getMonth() !== month.getMonth();
    const dot = dots.get(dayKey(d));
    const label = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(d);
    monthHtml += `<button type="button" class="d ${today ? 'today' : ''} ${sel && !today ? 'sel' : ''} ${other ? 'other' : ''}" data-day="${ymd(d)}" aria-label="${label}" ${sel ? 'aria-current="date"' : ''}>${d.getDate()}<span class="dot" style="background:${dot ? (today ? '#0b1026' : esc(dot)) : 'transparent'}"></span></button>`;
  }
  const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(month);
  const thisMonth = month.getFullYear() === now.getFullYear() && month.getMonth() === now.getMonth();

  const fc = w
    ? w.next5
        .map((d) => {
          const name = new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(new Date(`${d.date}T12:00`));
          return `<div class="fc"><span class="d">${name}</span><span class="c">${icon(d.icon, 18, 1.6)}${esc(d.label)}</span><span class="hi">${d.hi} <span class="lo">${d.lo}</span></span></div>`;
        })
        .join('')
    : `<div class="empty ${S.weatherError ? 'err' : ''}">${S.weatherError ? 'Weather unavailable' : 'Loading…'}</div>`;
  const sun = w?.today ? `Sunrise ${fmtTime(new Date(w.today.sunrise))} · Sunset ${fmtTime(new Date(w.today.sunset))}` : '';
  const wc = worldClocks(now);
  const nav = (id, dir, label) => `<button class="nb" type="button" id="${id}" aria-label="${label}">${icon(dir < 0 ? 'chevronL' : 'chevron', 15, 2.2)}</button>`;

  card.classList.remove('compact', 'small');
  card.classList.add('expanded');
  card.innerHTML = `
    <div class="head" id="head">
      <div class="lhead">
        <div class="t2"><div class="trow"><span class="hm">${hm}</span><span class="ap">${ap}</span></div><div class="dt">${fmtDate(now)}</div></div>
        ${wc ? `<div class="wcs stack">${wc}</div>` : ''}
      </div>
      <div class="right">
        ${w ? `<button type="button" class="w wbtn ${S.panel === 'weather' ? 'on' : ''}" id="wx-toggle" aria-label="${S.panel === 'weather' ? 'Back to calendar' : 'Weather details'}">${icon(w.icon, 36, 1.5)}<span class="temp">${w.temp}</span><span class="wcol"><span class="s">${esc(w.label)}</span><span class="s dim">H ${w.hi}  L ${w.lo}</span></span></button>` : ''}
        ${sizeSwitch()}
        <button class="btn" id="gear" type="button" aria-label="Settings">${icon('gear', 18, 1.8)}</button>
        <button class="btn" id="collapse" type="button" aria-label="Collapse to compact view">${icon('collapse', 18, 2)}</button>
      </div>
    </div>
    ${S.panel === 'weather' && w ? weatherDetail(w) : `<div class="grid3">
      <section class="panel">
        <div class="ph"><div class="navh">${nav('day-prev', -1, 'Previous day')}<h2>${dayTitle(day, now)}</h2>${nav('day-next', 1, 'Next day')}${isToday ? '' : `<button class="today-pill" type="button" id="go-today">Today</button>`}</div>
          <div class="legend">${cals.map((c) => `<span><i class="sw" style="background:${esc(c.color)}"></i>${esc(c.name)}</span>`).join('')}</div>
        </div>
        <div class="agenda">${agenda}</div>
        ${errLine}
        <div class="note">${nextLine}</div>
      </section>
      <section class="panel"><div class="ph"><div class="navh">${nav('mon-prev', -1, 'Previous month')}<h2>${monthName}</h2>${nav('mon-next', 1, 'Next month')}</div>${thisMonth ? '' : `<button class="today-pill" type="button" id="go-month">This month</button>`}</div><div class="month">${monthHtml}</div></section>
      <section class="panel"><h2>5-day</h2>${fc}<div class="note">${sun}</div></section>
    </div>`}
    ${renderTiles(S.cfg, S.snap, S.snapError, now, true)}`;
  document.getElementById('collapse').addEventListener('click', collapse);
  document.getElementById('gear').addEventListener('click', () => invoke('open_settings'));
}

function setDay(d) {
  S.viewDay = startOfDay(d);
  S.viewMonth = new Date(d.getFullYear(), d.getMonth(), 1);
  render();
}

function render() {
  if (!S.cfg) return;
  const now = new Date();
  if (S.expanded) renderExpanded(now);
  else renderCompact(now);
  fitWindow();
}

// Size the window to the content. The card has a fixed width per mode, so its
// height doesn't depend on the current window size; re-check whenever it changes.
let fitKey = '';
// Measured synchronously (no requestAnimationFrame): WebView2 throttles frames for a
// desktop-level window, which left the window at its expanded size after collapsing.
function fitWindow(force = false) {
  const h = Math.ceil(card.getBoundingClientRect().height);
  const key = `${S.expanded}:${h}`;
  if (force || key !== fitKey) {
    fitKey = key;
    return invoke('set_layout', { expanded: S.expanded, height: h }).catch((e) => console.error(e));
  }
}
new ResizeObserver(() => fitWindow()).observe(card);
window.addEventListener('resize', () => fitWindow());

// ---------- interactions ----------
async function setSize(size) {
  if (!['small', 'medium', 'large'].includes(size)) return;
  if (size !== 'large') S.lastCompact = size;
  if (size === S.size && S.expanded === (size === 'large')) return;
  S.size = size;
  S.expanded = size === 'large';
  if (!S.expanded) { S.viewDay = null; S.viewMonth = null; }
  try { localStorage.setItem('gw-size', size); localStorage.setItem('gw-last-compact', S.lastCompact); } catch {}
  render();
  await fitWindow(true);
}
const expand = () => setSize('large');
const collapse = () => (S.expanded ? setSize(S.lastCompact) : undefined);

card.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.closest('#wx-toggle')) { S.panel = S.panel === 'weather' ? 'calendar' : 'weather'; return render(); }
  if (t.closest('#wx-back')) { S.panel = 'calendar'; return render(); }
  const sz = t.closest('[data-size]');
  if (sz) return setSize(sz.dataset.size);
  const now = new Date();
  const curDay = S.viewDay || startOfDay(now);
  const curMonth = S.viewMonth || new Date(now.getFullYear(), now.getMonth(), 1);
  if (t.closest('#day-prev')) return setDay(addDays(curDay, -1));
  if (t.closest('#day-next')) return setDay(addDays(curDay, 1));
  if (t.closest('#go-today')) return setDay(now);
  if (t.closest('#mon-prev')) { S.viewMonth = new Date(curMonth.getFullYear(), curMonth.getMonth() - 1, 1); return render(); }
  if (t.closest('#mon-next')) { S.viewMonth = new Date(curMonth.getFullYear(), curMonth.getMonth() + 1, 1); return render(); }
  if (t.closest('#go-month')) { S.viewMonth = new Date(now.getFullYear(), now.getMonth(), 1); return render(); }
  const dayBtn = t.closest('[data-day]');
  if (dayBtn) return setDay(new Date(`${dayBtn.dataset.day}T12:00`));
  const wa = e.target.closest('[data-water]');
  if (wa) {
    e.stopPropagation();
    wa.disabled = true;
    const d = new Date();
    try {
      await rpc('widget_log_water', { p_token: S.cfg.supabase.token, p_today: ymd(d), p_oz: Number(wa.dataset.water), p_time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` });
      await loadSnapshot();
    } catch (err) {
      S.snapError = String(err);
      render();
    }
    return;
  }
  const wk = e.target.closest('[data-workout]');
  if (wk) {
    e.stopPropagation();
    wk.disabled = true;
    try {
      await rpc('widget_log_workout', { p_token: S.cfg.supabase.token, p_today: ymd(new Date()), p_kind: wk.dataset.workout, p_minutes: null });
      await loadSnapshot();
    } catch (err) {
      S.snapError = String(err);
      render();
    }
    return;
  }
  const tile = e.target.closest('[data-link]');
  if (tile && !moved) {
    if (tile.dataset.link === 'app:storage') invoke('open_storage').catch(() => {});
    else openUrl(tile.dataset.link).catch(() => {});
  }
});

// Press + move = drag the window; press + release without moving = click.
let press = null;
let moved = false;
card.addEventListener('pointerdown', (e) => {
  moved = false;
  if (e.button !== 0 || e.target.closest('button')) return;
  const inTile = e.target.closest('.tile');
  const dragZone = S.expanded ? e.target.closest('#head') : card;
  press = { wx: !!e.target.closest('.wx'), x: e.screenX, y: e.screenY, toggle: !S.expanded && !inTile && !!e.target.closest('#hit'), drag: !!dragZone || !!inTile };
});
window.addEventListener('pointermove', (e) => {
  if (!press || !(e.buttons & 1) || !press.drag) return;
  if (Math.hypot(e.screenX - press.x, e.screenY - press.y) > 4) {
    press = null;
    moved = true;
    invoke('start_drag');
  }
});
window.addEventListener('pointerup', () => {
  if (press && press.toggle) { S.panel = press.wx ? 'weather' : 'calendar'; expand(); }
  press = null;
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') collapse();
  if (!S.expanded) return;
  const cur = S.viewDay || startOfDay(new Date());
  if (e.key === 'ArrowLeft') setDay(addDays(cur, -1));
  if (e.key === 'ArrowRight') setDay(addDays(cur, 1));
});

// ---------- boot ----------
async function boot() {
  try {
    const saved = localStorage.getItem('gw-size');
    const lc = localStorage.getItem('gw-last-compact');
    if (['small', 'medium'].includes(lc)) S.lastCompact = lc;
    if (['small', 'medium', 'large'].includes(saved)) { S.size = saved; S.expanded = saved === 'large'; }
  } catch {}
  await loadConfig();
  listen('set-size', (e) => setSize(e.payload));
  // Ctrl+Alt+1: Small -> Medium -> Large -> Hidden (and back to Small on the next press).
  listen('cycle-size', async () => {
    const cur = S.expanded ? 'large' : S.size;
    if (cur === 'large') {
      await setSize('small');
      getCurrentWindow().hide().catch(() => {});
    } else {
      setSize(cur === 'small' ? 'medium' : 'large');
    }
  });
  S.calKey = JSON.stringify(S.cfg.calendars);
  render();
  loadWeather();
  loadCalendars();
  loadSnapshot();
  loadStorage();

  listen('config-changed', async () => {
    const prev = S.cfg;
    await loadConfig();
    const calKey = JSON.stringify(S.cfg.calendars);
    if (calKey !== S.calKey) {
      S.calKey = calKey;
      loadCalendars();
    }
    if (JSON.stringify(prev.location) !== JSON.stringify(S.cfg.location) || prev.units !== S.cfg.units) loadWeather();
    if (JSON.stringify(prev.widgets) !== JSON.stringify(S.cfg.widgets) || JSON.stringify(prev.supabase) !== JSON.stringify(S.cfg.supabase)) { loadSnapshot(); loadStorage(); }
    render();
  });

  let lastMinute = -1;
  const tick = () => {
    const m = Math.floor(Date.now() / 60000);
    if (m !== lastMinute) {
      lastMinute = m;
      render();
    }
    setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
  };
  tick();
  setInterval(loadWeather, 15 * 60 * 1000);
  setInterval(loadCalendars, 5 * 60 * 1000);
  setInterval(loadSnapshot, 5 * 60 * 1000);
  setInterval(loadStorage, 10 * 60 * 1000);
}
boot();
