// Optional dashboard tiles: Plants, Home Cut, Slava, nofo.
import { LINKS } from './config.js';
import { today as todaysWorkout } from './workout.js';
import { fmtBytes, reclaimPlan, uniqueVolumes } from './storagemath.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ico = (body) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const APPICON = (f, alt) => `<img src="/icons/${f}-192.png" alt="" width="18" height="18" class="app-ic">`;
const ICONS_SVG = {
  plants: ico('<path d="M12 21v-8"></path><path d="M12 13c0-4 3-7 8-7 0 5-3 7-8 7z"></path><path d="M12 15c0-3-2-6-7-6 0 4 3 6 7 6z"></path>'),
  homecut: ico('<path d="M6.5 6.5l11 11"></path><path d="M3 10l3-3 1 1 3-3 1 1-3 3 1 1-3 3z"></path><path d="M21 14l-3 3-1-1-3 3-1-1 3-3-1-1 3-3z"></path>'),
  slava: ico('<path d="M4 5h9a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H4z"></path><path d="M20 5h-2v12"></path><path d="M8 9h4M8 12h3"></path>'),
  nofo: ico('<circle cx="12" cy="12" r="8"></circle><path d="M12 8v4l2.5 2.5"></path>')
};

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseDay = (s) => new Date(`${s}T12:00`);
const dayDiff = (a, b) => Math.round((parseDay(ymd(a)) - parseDay(ymd(b))) / 864e5);
const n0 = (x) => Math.round(Number(x) || 0);

function relDay(dateStr, now) {
  const d = dayDiff(parseDay(dateStr), now);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  if (d < 0) return `${-d} days ago`;
  return new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(parseDay(dateStr));
}
function ago(ts, now) {
  const mins = Math.round((now - ts) / 60000);
  if (mins < 60) return `${Math.max(1, mins)} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}
function clock(hhmm, h12) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(2000, 0, 1, h, m);
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: h12 }).format(d);
}

// ---------- Plants ----------
function shortPlant(name) {
  return String(name).split(' · ')[0].replace(/\s+\d+$/, '').trim();
}
export function plantsModel(snap, now) {
  const today = ymd(now);
  const plants = snap?.plants ?? [];
  const due = plants.filter((p) => !p.next_check_due || p.next_check_due <= today);
  const groups = {};
  for (const p of due) groups[shortPlant(p.name)] = (groups[shortPlant(p.name)] || 0) + 1;
  const dueText = Object.entries(groups).map(([n, c]) => (c > 1 ? `${n}s ×${c}` : n)).join(', ');
  const upcoming = plants.filter((p) => p.next_check_due && p.next_check_due > today).sort((a, b) => a.next_check_due.localeCompare(b.next_check_due))[0];
  const neverLogged = plants.filter((p) => !p.last_watered).length;
  return { plants, due, dueText, upcoming, neverLogged };
}

function plantsTile(snap, now, big) {
  const m = plantsModel(snap, now);
  const state = m.due.length ? 'warn' : 'ok';
  const head = m.due.length ? `${m.due.length} to check` : 'All watered';
  const sub = m.due.length ? m.dueText : m.upcoming ? `${shortPlant(m.upcoming.name)} next · ${relDay(m.upcoming.next_check_due, now)}` : '';
  let extra = '';
  if (big) {
    const rows = [...m.plants]
      .sort((a, b) => (b.days_since_watered ?? 999) - (a.days_since_watered ?? 999))
      .slice(0, 4)
      .map((p) => `<li><span>${esc(p.name.split(' · ')[0])}</span><span class="${!p.next_check_due || p.next_check_due <= ymd(now) ? 'warn-t' : 'dim'}">${p.days_since_watered == null ? 'never logged' : `${p.days_since_watered}d`}</span></li>`)
      .join('');
    extra = `<ul class="t-list">${rows}</ul>`;
  } else if (m.upcoming && m.due.length) {
    extra = `<div class="t-foot dim">${esc(shortPlant(m.upcoming.name))} next · ${relDay(m.upcoming.next_check_due, now)}</div>`;
  }
  return { state, head, sub, extra };
}

// ---------- Home Cut ----------
let WATER_GOAL = 100;
function bar(label, val, target, cls) {
  const pct = target ? Math.min(100, (val / target) * 100) : 0;
  return `<div class="mac"><div class="mac-l"><span>${label}</span><span>${n0(val)}<span class="dim">/${n0(target)}g</span></span></div><div class="mac-b"><i class="${cls}" style="width:${pct.toFixed(1)}%"></i></div></div>`;
}
function homecutTile(snap, now, big) {
  const cut = snap?.cut ?? {};
  const t = cut.targets || {};
  const d = cut.today || {};
  const left = n0(t.kcal) - n0(d.kcal);
  const state = left < 0 ? 'warn' : 'ok';
  const head = left >= 0 ? `${left.toLocaleString()} kcal left` : `${(-left).toLocaleString()} kcal over`;
  const pct = t.kcal ? Math.min(1, n0(d.kcal) / t.kcal) : 0;
  const ring = `<svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="4"></circle><circle cx="18" cy="18" r="15" fill="none" stroke="${left < 0 ? '#ffb86b' : '#7ef0b0'}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${(pct * 94.25).toFixed(1)} 94.25" transform="rotate(-90 18 18)"></circle></svg>`;
  const wk = cut.workouts || [];
  const workout = wk.length
    ? `<span class="ok-t">✓ ${esc(wk.map((w) => w.kind + (w.minutes ? ` ${w.minutes}m` : '')).join(', '))}</span>`
    : `<span class="dim">No workout yet</span><span class="chips">${['Gym', 'Home', 'Yoga', 'Walk'].map((k) => `<button type="button" class="chip" data-workout="${k.toLowerCase()}">${k}</button>`).join('')}</span>`;
  const headStart = t.plan_start && ymd(now) < t.plan_start ? `<span class="pill">Head start · day 1 is ${relDay(t.plan_start, now) === 'Tomorrow' ? 'tomorrow' : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(parseDay(t.plan_start))}</span>` : '';
  const macros = `<div class="macs">${bar('Protein', d.protein, t.protein, 'p')}${bar('Carbs', d.carbs, t.carbs, 'c')}${bar('Fat', d.fat, t.fat, 'f')}</div>`;
  const sub = `${n0(d.kcal).toLocaleString()} / ${n0(t.kcal).toLocaleString()} · ${n0(d.meals)} logged`;
  const wt = cut.water || {};
  const oz = n0(wt.oz);
  const wpct = Math.min(100, (oz / WATER_GOAL) * 100);
  const water = `<div class="t-water"><span class="wl">Water <b>${oz}</b><span class="dim">/${WATER_GOAL} oz</span></span><div class="mac-b wb"><i class="w" style="width:${wpct.toFixed(1)}%"></i></div><span class="chips">${[8, 16].map((n) => `<button type="button" class="chip" data-water="${n}" aria-label="Log ${n} ounces of water">+${n}</button>`).join('')}</span></div>`;
  const extra = `${big ? headStart : ''}${macros}${water}<div class="t-work">${workout}</div>`;
  return { state, head, sub, extra, lead: ring };
}

// ---------- Slava ----------
function slavaTile(snap, now, big) {
  const s = snap?.feed?.slava;
  if (!s) return { state: 'idle', head: 'Waiting for sync', sub: 'Slava data mirrors every 2 hours', extra: '' };
  const last = s.last_activity ? new Date(s.last_activity) : null;
  const doneToday = last && ymd(last) === ymd(now);
  const days = new Set(s.active_days || []);
  if (doneToday) days.add(ymd(now));
  let streak = 0;
  for (let d = new Date(now); ; d.setDate(d.getDate() - 1)) {
    if (days.has(ymd(d))) streak++;
    else if (ymd(d) === ymd(now)) continue;
    else break;
    if (streak > 400) break;
  }
  const state = doneToday ? 'ok' : 'warn';
  const head = esc(s.next || 'Open Slava');
  const sub = doneToday ? `Practiced today · ${last.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : last ? `Not yet today · last ${ago(last, now)}` : 'No practice yet';
  const stats = `<div class="t-stats"><span><b>${streak}</b> day streak</span><span><b>${n0(s.due)}</b> due</span><span><b>${n0(s.words)}</b> words</span></div>`;
  return { state, head, sub, extra: stats };
}

// ---------- Activity (TTT) ----------
function heat(days, now, weeks) {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end); start.setDate(end.getDate() - end.getDay() - (weeks - 1) * 7);
  const lvl = (n) => (!n ? 0 : n <= 2 ? 1 : n <= 5 ? 2 : n <= 9 ? 3 : 4);
  let cells = '';
  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const day = new Date(start); day.setDate(start.getDate() + w * 7 + d);
      if (day > end) { cells += '<i class="hx f"></i>'; continue; }
      const k = ymd(day), n = days[k] || 0;
      cells += `<i class="hx l${lvl(n)}" title="${k}: ${n} logged"></i>`;
    }
  }
  return `<div class="heat" style="--wk:${weeks}">${cells}</div>`;
}
function activityTile(snap, now, big) {
  const a = snap?.activity || {};
  const today = a.today || [];
  const days = a.days || {};
  const n = today.length;
  let streak = 0;
  for (let d = new Date(now); ; d.setDate(d.getDate() - 1)) {
    if (days[ymd(d)]) streak++; else if (ymd(d) === ymd(now)) continue; else break;
    if (streak > 400) break;
  }
  const week = Object.entries(days).filter(([k]) => dayDiff(now, parseDay(k)) < 7).reduce((s, [, v]) => s + v, 0);
  const head = n ? `${n} thing${n === 1 ? '' : 's'} today` : 'Nothing logged yet';
  const sub = today[0] ? today[0].content : `${week} this week`;
  const list = big && n ? `<ul class="t-list act">${today.slice(0, 4).map((x) => `<li><span class="dim">${new Date(x.ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span><span>${esc(x.content)}</span></li>`).join('')}</ul>` : '';
  const stats = `<div class="t-stats"><span><b>${week}</b> this week</span><span><b>${streak}</b> day streak</span></div>`;
  return { state: n ? 'ok' : 'idle', head: esc(head), sub, extra: `${heat(days, now, big ? 16 : 12)}${list}${big ? '' : stats}` };
}

// ---------- nofo ----------
// Expand nofo's event rules (weekly / dates / lastDow / monthStart) for the next few days.
export function expandNofo(events, now, days = 5) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const ds = ymd(d);
    const dow = d.getDay();
    const lastOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    for (const e of events || []) {
      if (!e || e.status === 'full') continue;
      if (e.from && ds < e.from) continue;
      if (e.to && ds > e.to) continue;
      let hit = false;
      if (e.type === 'weekly') hit = dow === e.dow;
      else if (e.type === 'dates') hit = (e.dates || []).includes(ds);
      else if (e.type === 'lastDow') hit = dow === e.dow && d.getDate() + 7 > lastOfMonth;
      else if (e.type === 'monthStart') hit = d.getDate() === 1;
      if (hit) out.push({ title: e.title, date: ds, start: e.allDay ? '' : e.start || '', end: e.allDay ? '' : e.end || '' });
    }
  }
  return out.sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`)).slice(0, 8);
}

function nofoTile(snap, now, big, h12) {
  const f = Array.isArray(snap?.nofo_events) ? { items: expandNofo(snap.nofo_events, now) } : snap?.feed?.nofo;
  if (!f) return { state: 'idle', head: 'Waiting for sync', sub: 'nofo mirrors every 2 hours', extra: '' };
  const nowStr = `${ymd(now)}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const items = (f.items || []).filter((i) => `${i.date}T${i.end || i.start || '23:59'}` >= nowStr).sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`));
  if (!items.length) return { state: 'idle', head: 'Nothing coming up', sub: 'Open nofo to browse', extra: '' };
  const label = (i) => {
    const rd = relDay(i.date, now);
    return `${rd === 'Today' ? (i.start && i.start >= '17:00' ? 'Tonight' : 'Today') : rd} ${clock(i.start, h12)}`;
  };
  const first = items[0];
  const rest = items.slice(1, big ? 4 : 2).map((i) => `<li><span class="dim">${label(i)}</span><span>${esc(i.title)}</span></li>`).join('');
  return { state: 'ok', head: esc(first.title), sub: label(first), extra: rest ? `<ul class="t-list nofo">${rest}</ul>` : '' };
}


// ---------- Home workout (local; no 2b needed to show it) ----------
function workoutTile(snap, now, big) {
  const w = todaysWorkout(now);
  const done = (snap?.cut?.workouts || []).some((x) => x.kind === 'home' || x.kind === 'gym');
  const items = big ? w.items : w.items.slice(0, 3);
  const more = w.items.length - items.length;
  const list = `<ul class="t-list hw">${items.map(([n, r]) => `<li><span>${esc(n)}</span><span class="dim">${esc(r)}</span></li>`).join('')}${more > 0 ? `<li><span class="dim">+${more} more</span><span></span></li>` : ''}</ul>`;
  const foot = done
    ? '<div class="t-work"><span class="ok-t">✓ Done today</span></div>'
    : '<div class="t-work"><span class="dim">Finished?</span><span class="chips"><button type="button" class="chip" data-workout="home">Log it</button></span></div>';
  return { state: done ? 'ok' : 'warn', head: esc(w.name), sub: `About ${w.min} min${w.note ? ' · ' + w.note : ''}`, extra: list + foot };
}

// ---------- Storage (local) ----------
let STORAGE = null;
export function setStorage(data) { STORAGE = data; }
function storageTile(_snap, now, big) {
  const d = STORAGE;
  if (!d) return { state: 'idle', head: 'Reading drives…', sub: '', extra: '' };
  const drives = (d.drives || []).filter((x) => x.kind !== 'removable');
  const free = uniqueVolumes(drives).reduce((s, x) => s + x.free, 0);
  const low = drives.filter((x) => x.total && x.free / x.total < 0.1);
  const back = d.scan ? reclaimPlan(d.scan, d.encode).reduce((s, a) => s + a.bytes, 0) : 0;
  const bars = drives.map((x) => {
    const pct = x.total ? ((x.total - x.free) / x.total) * 100 : 0;
    return `<div class="sd"><span class="sl">${esc(x.letter)}:</span><div class="mac-b"><i class="${pct > 90 ? 'hot' : 's'}" style="width:${pct.toFixed(1)}%"></i></div><span class="sf">${fmtBytes(x.free)}</span></div>`;
  }).join('');
  const scanning = d.status?.running ? ' · scanning…' : '';
  const sub = low.length ? `${low.map((x) => x.letter + ':').join(' ')} under 10% free` : back ? `≈ ${fmtBytes(back)} easy to get back` : d.scan ? 'Nothing big to clean' : 'First scan pending';
  return { state: low.length ? 'warn' : 'ok', head: `${fmtBytes(free)} free`, sub: sub + scanning, extra: `<div class="t-drives">${bars}</div>` };
}

const ICONS = { storage: APPICON('storage'), workout: APPICON('workout'), activity: APPICON('ttt'), plants: APPICON('plants'), homecut: APPICON('cut'), slava: APPICON('slava'), nofo: APPICON('nofo') };
const BUILDERS = { storage: storageTile, workout: workoutTile, activity: activityTile, plants: plantsTile, homecut: homecutTile, slava: slavaTile, nofo: nofoTile };
const TITLES = { storage: 'Storage', workout: 'Home workout', activity: 'TTT · Activity', plants: 'Plants', homecut: 'Home Cut', slava: 'Slava', nofo: 'nofo' };
const ORDER = ['homecut', 'workout', 'activity', 'plants', 'slava', 'nofo', 'storage'];
const LOCAL = new Set(['storage', 'workout']);

export function enabledTiles(cfg) {
  return ORDER.filter((k) => cfg.widgets?.[k]);
}

export function renderTiles(cfg, snap, snapError, now, big) {
  const keys = enabledTiles(cfg);
  if (!keys.length) return '';
  WATER_GOAL = Math.max(8, Number(cfg.widgets?.waterGoal) || 100);
  const h12 = !cfg.clock24h;
  const needsToken = !cfg.supabase?.token;
  // Compact layout: Home Cut spans the row; an odd tile out at the end spans too.
  const wide = new Set();
  if (!big) {
    const rest = keys.filter((k) => k !== 'homecut');
    if (keys.includes('homecut')) wide.add('homecut');
    if (rest.length % 2 === 1) wide.add(rest[rest.length - 1]);
  }
  const body = keys
    .map((k) => {
      let t;
      if (LOCAL.has(k)) t = BUILDERS[k](snap, now, big, h12);
      else if (needsToken) t = { state: 'idle', head: 'Not connected', sub: 'Settings › Widgets › connect 2b', extra: '' };
      else if (snapError && !snap) t = { state: 'idle', head: 'Can’t reach 2b', sub: snapError.slice(0, 80), extra: '' };
      else if (!snap) t = { state: 'idle', head: 'Loading…', sub: '', extra: '' };
      else t = BUILDERS[k](snap, now, big, h12);
      return `
        <section class="tile tile-${k} s-${t.state}${wide.has(k) ? ' wide' : ''}" data-link="${LINKS[k]}" title="Open ${TITLES[k]}">
          <header class="t-h"><span class="t-ic">${ICONS[k]}</span><span class="t-name">${TITLES[k]}</span><span class="t-dot"></span></header>
          <div class="t-main">${t.lead || ''}<div class="t-txt"><div class="t-head">${t.head}</div><div class="t-sub">${esc(t.sub)}</div></div></div>
          ${t.extra || ''}
        </section>`;
    })
    .join('');
  return `<div class="tiles n${keys.length}">${body}</div>`;
}
