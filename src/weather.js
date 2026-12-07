// Open-Meteo (no API key). WMO weather codes → label + icon.
const CODES = {
  0: ['Clear', 'sun'],
  1: ['Mostly clear', 'partly'],
  2: ['Partly cloudy', 'partly'],
  3: ['Cloudy', 'cloud'],
  45: ['Fog', 'fog'], 48: ['Freezing fog', 'fog'],
  51: ['Light drizzle', 'rain'], 53: ['Drizzle', 'rain'], 55: ['Heavy drizzle', 'rain'],
  56: ['Freezing drizzle', 'rain'], 57: ['Freezing drizzle', 'rain'],
  61: ['Light rain', 'rain'], 63: ['Rain', 'rain'], 65: ['Heavy rain', 'rain'],
  66: ['Freezing rain', 'rain'], 67: ['Freezing rain', 'rain'],
  71: ['Light snow', 'snow'], 73: ['Snow', 'snow'], 75: ['Heavy snow', 'snow'], 77: ['Snow grains', 'snow'],
  80: ['Showers', 'rain'], 81: ['Showers', 'rain'], 82: ['Heavy showers', 'rain'],
  85: ['Snow showers', 'snow'], 86: ['Snow showers', 'snow'],
  95: ['Thunderstorm', 'storm'], 96: ['Thunderstorm', 'storm'], 99: ['Thunderstorm', 'storm']
};

export function describe(code, isDay = true) {
  const [label, ico] = CODES[code] || ['—', 'cloud'];
  let i = ico;
  if (!isDay && ico === 'sun') i = 'moon';
  if (!isDay && ico === 'partly') i = 'partlyNight';
  return { label, icon: i };
}

export function weatherUrl(cfg) {
  const { lat, lon } = cfg.location;
  const unit = cfg.units === 'celsius' ? 'celsius' : 'fahrenheit'; // 'both' fetches °F and converts
  const p = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_direction_10m,weather_code,is_day,precipitation,uv_index',
    hourly: 'temperature_2m,weather_code,is_day,precipitation_probability',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,uv_index_max,wind_speed_10m_max',
    wind_speed_unit: unit === 'celsius' ? 'kmh' : 'mph',
    temperature_unit: unit,
    timezone: 'auto',
    forecast_days: '8'
  });
  return `https://api.open-meteo.com/v1/forecast?${p}`;
}

let mode = 'fahrenheit';
const toC = (n) => Math.round(((n - 32) * 5) / 9);
export const deg = (n) => (n == null ? '–' : mode === 'both' ? `${Math.round(n)}°<span class="cc">${toC(n)}°C</span>` : `${Math.round(n)}°`);

/** Shape the raw Open-Meteo payload into what the UI needs. */
export function shapeWeather(raw, hourFmt, units = 'fahrenheit') {
  mode = units;
  const cur = raw.current;
  const now = describe(cur.weather_code, cur.is_day === 1);
  // hourly.time is local wall time like "2026-11-18T17:00"; find the current hour.
  const curHour = cur.time.slice(0, 13);
  let start = raw.hourly.time.findIndex((t) => t.slice(0, 13) === curHour);
  if (start < 0) start = 0;
  const hours = [];
  for (let i = start + 1; i <= start + 6 && i < raw.hourly.time.length; i++) {
    hours.push({ t: hourFmt(raw.hourly.time[i]), temp: deg(raw.hourly.temperature_2m[i]) });
  }
  const d = raw.daily;
  const days = d.time.map((t, i) => ({
    date: t,
    ...describe(d.weather_code[i], true),
    hi: deg(d.temperature_2m_max[i]),
    lo: deg(d.temperature_2m_min[i]),
    sunrise: d.sunrise[i],
    sunset: d.sunset[i]
  }));
  const next24 = [];
  for (let i = start + 1; i <= start + 24 && i < raw.hourly.time.length; i++) {
    next24.push({ time: raw.hourly.time[i], t: hourFmt(raw.hourly.time[i]), raw: raw.hourly.temperature_2m[i], temp: deg(raw.hourly.temperature_2m[i]),
      icon: describe(raw.hourly.weather_code[i], raw.hourly.is_day?.[i] === 1).icon, pop: raw.hourly.precipitation_probability?.[i] ?? null });
  }
  const week = d.time.slice(0, 7).map((t, i) => ({ date: t, ...describe(d.weather_code[i], true), hiRaw: d.temperature_2m_max[i], loRaw: d.temperature_2m_min[i],
    hi: deg(d.temperature_2m_max[i]), lo: deg(d.temperature_2m_min[i]), pop: d.precipitation_probability_max?.[i] ?? null, uv: d.uv_index_max?.[i] ?? null }));
  const detail = {
    feels: deg(cur.apparent_temperature), humidity: cur.relative_humidity_2m, wind: cur.wind_speed_10m, windDir: cur.wind_direction_10m,
    windUnit: raw.current_units?.wind_speed_10m || 'mph', uv: cur.uv_index, precip: cur.precipitation, next24, week
  };
  return {
    detail,
    temp: deg(cur.temperature_2m),
    label: now.label,
    icon: now.icon,
    hi: days[0]?.hi ?? '',
    lo: days[0]?.lo ?? '',
    hours,
    today: days[0],
    next5: days.slice(1, 6)
  };
}
