// Shared config shape, defaults and appearance math (used by the widget and the settings window).

// Personal values (your own Supabase project, the pages the tiles open, private
// storage rules) come from a local, git-ignored `.env.local` at build time.
// See `.env.example`. Nothing personal lives in the repo.
const ENV = (typeof import.meta !== 'undefined' && import.meta.env) || {};

function envJson(name, fallback) {
  try { return ENV[name] ? JSON.parse(ENV[name]) : fallback; } catch { return fallback; }
}

export const SUPABASE_DEFAULT = {
  url: ENV.VITE_SUPABASE_URL || '',
  key: ENV.VITE_SUPABASE_KEY || '',
  token: ''
};

export const LINKS = {
  plants: '', homecut: '', slava: '', nofo: '', activity: '', workout: '',
  ...envJson('VITE_TILE_LINKS', {}),
  storage: 'app:storage'
};

/** Storage rules added on top of the ones saved in settings (e.g. a private folder). */
export const ENV_STORAGE_RULES = envJson('VITE_STORAGE_RULES', []);

export const PRESETS = {
  frost:    { name: 'Frost',    base: '#10142a', a: '#ffffff', b: '#ffffff', white: true },
  midnight: { name: 'Midnight', base: '#0d1030', a: '#2b3a8f', b: '#5a2d91' },
  aurora:   { name: 'Aurora',   base: '#082a2f', a: '#13a89e', b: '#6c3fc9' },
  sunset:   { name: 'Sunset',   base: '#2a0f1a', a: '#ff6b3d', b: '#b8327a' },
  ocean:    { name: 'Ocean',    base: '#061a33', a: '#0f6fd1', b: '#11b5c9' },
  forest:   { name: 'Forest',   base: '#0b1f14', a: '#2e8b57', b: '#9acd32' },
  rose:     { name: 'Rose',     base: '#2a0c1e', a: '#e0457b', b: '#7b2d8e' },
  graphite: { name: 'Graphite', base: '#121316', a: '#3a3d44', b: '#1d1f23' },
  // multi-color themes
  borealis: { name: 'Aurora Borealis', base: '#04161c', stops: ['#00ffa3', '#03e1ff', '#4f5bff', '#b44cff'], angle: 160 },
  neon:     { name: 'Neon City', base: '#14061f', stops: ['#ff2fb9', '#7a2cff', '#00e5ff'], angle: 120 },
  synthwave:{ name: 'Synthwave', base: '#1a0726', stops: ['#ff6ad5', '#c774e8', '#8795e8', '#94d0ff'], angle: 180 },
  vapor:    { name: 'Vapor Sunset', base: '#240b14', stops: ['#ffb86b', '#ff5e7e', '#b84cff'], angle: 135 },
  deepsea:  { name: 'Deep Sea', base: '#03121f', stops: ['#003f7d', '#0aa2c0', '#4ff0d0'], angle: 200 },
  candy:    { name: 'Cotton Candy', base: '#1d1024', stops: ['#ffafcc', '#cdb4db', '#a2d2ff'], angle: 135 },
  ember:    { name: 'Ember', base: '#1f0a04', stops: ['#ff4d00', '#ff9e00', '#ffd23f'], angle: 160 },
  tropic:   { name: 'Tropic', base: '#04170f', stops: ['#00f5a0', '#00d9f5', '#ffe156'], angle: 110 }
};
export const THEME_KEYS = ['borealis', 'neon', 'synthwave', 'vapor', 'deepsea', 'candy', 'ember', 'tropic'];

export const GLOWS = {
  none:    'None',
  solid:   'Solid',
  breathe: 'Breathe',
  pulse:   'Heartbeat',
  flicker: 'Neon flicker',
  chase:   'Comet',
  twin:    'Twin comets',
  duo:     'Duo spin',
  theme:   'Theme flow',
  rainbow: 'Rainbow',
  wave:    'Color wave'
};

export const DEFAULTS = {
  location: { name: 'Chicago', lat: 41.8781, lon: -87.6298 },
  units: 'fahrenheit',
  clock24h: false,
  clocks: [],
  calendars: [],
  appearance: {
    material: 'acrylic',
    alwaysGlass: true,
    preset: 'frost',
    colorA: '#5b6cff',
    colorB: '#b44cff',
    gradient: true,
    stops: ['#00ffa3', '#03e1ff', '#b44cff'],
    angle: 135,
    flow: false,
    flowSpeed: 1,
    opacity: 0.45,
    highlight: 0.22,
    glow: 'none',
    glowColor: '#7c5cff',
    glowColor2: '#00d4ff',
    glowSpeed: 1,
    glowWidth: 2,
    acrylic: [16, 20, 42, 98]
  },
  stats: { enabled: false, showLow: true },
  shortcuts: { enabled: true, widget: 'ctrl+alt+1', stats: 'ctrl+alt+2' },
  widgets: { activity: false, plants: false, homecut: false, workout: false, slava: false, nofo: false, storage: false, waterGoal: 100 },
  storage: { autoScan: true, gamesDrive: 'S', roots: [], exclude: [], rules: [], encodeDir: '' },
  supabase: { ...SUPABASE_DEFAULT }
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  if (!isObj(over)) return out;
  for (const [k, v] of Object.entries(over)) {
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

/** Fill in defaults and carry over v0.1 keys (material, acrylicTint, glassTop). */
export function normalize(raw = {}) {
  const c = merge(DEFAULTS, raw);
  if (raw.material && !raw.appearance?.material) c.appearance.material = raw.material;
  if (raw.glassTop != null && raw.appearance?.highlight == null) c.appearance.highlight = raw.glassTop;
  c.calendars = (c.calendars || []).filter((x) => x && (x.ics || x.name));
  if (!c.supabase.url) c.supabase.url = SUPABASE_DEFAULT.url;
  if (!c.supabase.key) c.supabase.key = SUPABASE_DEFAULT.key;
  const have = new Set((c.storage.rules || []).map((r) => r && r.contains));
  c.storage.rules = [...(c.storage.rules || []), ...ENV_STORAGE_RULES.filter((r) => r && !have.has(r.contains))];
  if (!c.storage.encodeDir && ENV.VITE_ENCODE_DIR) c.storage.encodeDir = ENV.VITE_ENCODE_DIR;
  return c;
}

/** Strip v0.1-only keys before saving. */
export function toSave(c) {
  const out = JSON.parse(JSON.stringify(c));
  delete out.material;
  delete out.acrylicTint;
  delete out.glassTop;
  return out;
}

// ---------- color helpers ----------
export function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '');
  const n = h.length === 3 ? h.split('').map((x) => x + x).join('') : h.padEnd(6, '0').slice(0, 6);
  const v = parseInt(n, 16) || 0;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
const rgba = (hex, a) => `rgba(${hexToRgb(hex).join(',')},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
function darken(hex, f) {
  return '#' + hexToRgb(hex).map((x) => Math.round(x * f).toString(16).padStart(2, '0')).join('');
}

/** Resolve the palette a given appearance produces. */
export function palette(ap) {
  if (ap.preset === 'custom') {
    return { base: darken(ap.colorA, 0.22), a: ap.colorA, b: ap.gradient ? ap.colorB : ap.colorA, white: false };
  }
  if (ap.preset === 'customgrad') {
    const st = (ap.stops || []).filter(Boolean).slice(0, 4);
    return { base: darken(st[0] || '#5b6cff', 0.2), stops: st.length > 1 ? st : [st[0] || '#5b6cff', '#b44cff'], angle: ap.angle ?? 135 };
  }
  return PRESETS[ap.preset] || PRESETS.frost;
}

/** The acrylic tint Rust paints under the page: [r,g,b,alpha 0-255]. */
export function acrylicFor(ap) {
  const p = palette(ap);
  return [...hexToRgb(p.base), Math.round(30 + ap.opacity * 170)];
}

/** Apply the appearance to an element as CSS variables + glow class. */
export function applyAppearance(el, ap) {
  const p = palette(ap);
  const op = ap.opacity;
  const s = el.style;
  if (p.stops) {
    const a = 0.1 + op * 0.55;
    const list = p.stops.map((c, i) => `${rgba(c, a)} ${Math.round((i / (p.stops.length - 1)) * 100)}%`).join(', ');
    s.setProperty('--grad', `linear-gradient(${p.angle ?? 135}deg, ${list})`);
    s.setProperty('--tint-a', rgba(p.stops[0], a));
    s.setProperty('--tint-b', rgba(p.stops[p.stops.length - 1], a));
  } else {
    s.removeProperty('--grad');
  }
  if (p.stops) {
    /* set above */
  } else if (p.white) {
    s.setProperty('--tint-a', rgba('#ffffff', 0.03 + op * 0.16));
    s.setProperty('--tint-b', rgba('#ffffff', 0.02 + op * 0.06));
  } else {
    s.setProperty('--tint-a', rgba(p.a, 0.08 + op * 0.55));
    s.setProperty('--tint-b', rgba(p.b, 0.06 + op * 0.5));
  }
  s.setProperty('--base', rgba(p.base, 0.15 + op * 0.55));
  s.setProperty('--hl', String(ap.highlight));
  s.setProperty('--g1', ap.glowColor);
  s.setProperty('--g2', ap.glowColor2);
  s.setProperty('--g1-soft', rgba(ap.glowColor, 0.45));
  s.setProperty('--gw', `${ap.glowWidth}px`);
  s.setProperty('--gs', String(Math.max(0.2, ap.glowSpeed)));
  const ring = (p.stops || [p.a, p.b]).concat((p.stops || [p.a, p.b])[0]).join(', ');
  s.setProperty('--theme-ring', ring);
  s.setProperty('--fs', String(Math.max(0.2, ap.flowSpeed || 1)));
  el.classList.toggle('flow', !!ap.flow && !!p.stops);
  for (const g of Object.keys(GLOWS)) el.classList.remove(`glow-${g}`);
  el.classList.add(`glow-${ap.glow}`);
}
