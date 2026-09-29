// Weather intelligence — window cleaning lives and dies by the forecast, so
// the app should know it. Free, keyless, CORS-friendly open-meteo. The
// forecast location comes from business.js coordinates() — the owner's saved
// settings first (Settings → Business → Weather latitude/longitude), the
// compiled a small town pair when nothing is set.
//
// RESILIENCE CONTRACT — three properties every consumer leans on:
//
//   1. It never throws and never rejects. loadWeather() always resolves.
//   2. `status === 'ready'` means `days` holds a forecast that STARTS TODAY.
//      Consumers gate on that and render nothing otherwise, so an outage is
//      silent everywhere (the strip hides, DaySheet/NightBoard drop the
//      verdict) instead of half-rendering.
//   3. A failed REFRESH cannot destroy a forecast that is still good. Only a
//      COLD failure — nothing cached, or a cache that no longer starts today —
//      flips status to 'error'. Losing a perfectly usable week because a
//      3-hour-old background poll timed out was the old behaviour.
//
// THE MIDNIGHT PROBLEM. open-meteo returns 7 days starting with TODAY, and
// every read in the app matches by date string. This is a PWA that gets left
// open overnight, so a purely age-based cache (the old "3h and it's fine"
// rule) would happily serve a forecast whose days[0] is YESTERDAY: the strip
// highlights the wrong "Today" tile and the day sheet reads the wrong verdict
// for the morning it was opened for. The cache is therefore keyed on the LOCAL
// DAY as well as on age, and any day already in the past is dropped at parse
// time so a stale array can never render a week that started behind us.

import { todayISO } from './format.js';
// business.js is a LEAF (imports only format.js) — adding this edge closes no
// cycle. coordinates() reads the owner's settings via the installed resolver
// and returns the compiled a small town pair when nothing is set or the
// override is malformed, so on an empty settings map the request URL below is
// byte-identical to the old hardcoded one.
import { coordinates, timeZone, city, region } from './business.js';
import { pickTownMatch } from './geo.js';

// ─── THE REMAINING HARDCODED FACTS ──────────────────────────────────────
// LAT/LON moved onto business.js coordinates() — read at CALL time on every
// loadWeather(), and folded into the cache key (fetchedCoords), so the first
// poke after the owner saves new coordinates fetches the new town instead of
// serving the old one from cache. Two assumptions still live here:
//
//   timeZone() — the business's zone, which the API buckets its DAYS in.
//   todayISO() — the DEVICE's local day, which every consumer matches against
//               `day.date`. These two only agree while the crew's phones and
//               the business region sit in the same zone. They do here. A
//               tenant whose staff travel (or whose region isn't the device's)
//               will see weatherFor(today) come back null because the API's
//               day boundary and the device's have drifted apart — which is
//               why weatherWindow() exists, so a consumer can tell "outside
//               the forecast" from "the forecast is down" and say so.

const CACHE_MS   = 3 * 3600 * 1000;    // a fresh forecast is good for 3h
const RETRY_MS   = 60 * 1000;          // after a failure, one attempt a minute
const STALE_MS   = 12 * 3600 * 1000;   // past this, a cached forecast is dead
const TIMEOUT_MS = 7000;               // a hung request must not hang the UI

export const weather = $state({
  days:         [],
  status:       'idle',   // 'idle' | 'loading' | 'ready' | 'error'
  fetchedAt:    0,
  fetchedDay:   '',       // local YYYY-MM-DD the cached days start on
  fetchedCoords: '',      // 'lat,lon' the cached days were fetched FOR — a
                          // coordinates change invalidates the cache the same
                          // way midnight does
  error:        null      // { at, msg } — set on every failure, cleared on success
});

// WMO weather codes → a short label + our Icon name. Grouped generously.
//
// The non-finite guard is the same class of bug the tmax null-guard fixed
// below: a MISSING weather_code arrived here as null, and `null <= 2` is true
// in JS, so a day with no code at all rendered as "Mostly clear" — the app
// inventing a clear sky out of an absent field. An unknown code is unknown.
function codeMeta(code) {
  if (!Number.isFinite(code)) return { icon: 'cloud', label: '—' };
  if (code === 0) return { icon: 'sun', label: 'Clear' };
  if (code <= 2)  return { icon: 'sun-cloud', label: 'Mostly clear' };
  if (code === 3) return { icon: 'cloud', label: 'Cloudy' };
  if (code <= 48) return { icon: 'cloud', label: 'Fog' };
  if (code <= 57) return { icon: 'rain', label: 'Drizzle' };
  if (code <= 67) return { icon: 'rain', label: 'Rain' };
  if (code <= 77) return { icon: 'snow', label: 'Snow' };
  if (code <= 82) return { icon: 'rain', label: 'Showers' };
  if (code <= 86) return { icon: 'snow', label: 'Snow' };
  if (code <= 99) return { icon: 'rain', label: 'Storms' };
  return { icon: 'cloud', label: '—' };
}

// Exterior-cleaning verdict for a day. Rain streaks glass and wastes a trip;
// high wind streaks and is unsafe on ladders; freezing stops exterior work.
function cleaningRating(d) {
  if (d.tmax != null && d.tmax <= 0)          return { rating: 'poor', why: 'freezing' };
  // "Likely" is a claim about the odds, so it is only made when the odds say
  // it. A heavy expected SUM with a low probability (9.9 mm at 22%) still
  // rates the day poor — that much water on the glass is the risk — but it
  // says "rain forecast", because the board printed "rain likely — 22%
  // chance", a sentence that contradicts itself.
  if (d.precipProb >= 65)                       return { rating: 'poor', why: 'rain likely' };
  if (d.precip >= 3)                            return { rating: 'poor', why: d.precipProb >= 50 ? 'rain likely' : 'rain forecast' };
  if (d.wind >= 40)                            return { rating: 'poor', why: 'high wind' };
  if (d.precip >= 0.5 || d.precipProb >= 35)   return { rating: 'fair', why: 'showers possible' };
  if (d.wind >= 28)                            return { rating: 'fair', why: 'breezy' };
  return { rating: 'good', why: 'clear window' };
}

/**
 * The forecast for one YYYY-MM-DD, or null.
 *
 * Gated on `status` as well as membership so a consumer that forgets the
 * status check still can't read a forecast we don't stand behind.
 */
export function weatherFor(dateISO) {
  if (!dateISO || weather.status !== 'ready') return null;
  return weather.days.find(d => d.date === dateISO) || null;
}

/**
 * The span the current forecast actually covers → { first, last } YYYY-MM-DD,
 * or null when there is no forecast to speak for.
 *
 * weatherFor() returns null for TWO completely different reasons — the fetch
 * is down, or the date is simply past the end of a perfectly good week — and a
 * consumer that can't tell them apart has to choose between saying nothing
 * (which a crew reads as "no warning, so it's clear") and crying outage on a
 * day the service is fine. This is the third answer.
 */
export function weatherWindow() {
  if (weather.status !== 'ready' || !weather.days.length) return null;
  return {
    first: weather.days[0].date,
    last:  weather.days[weather.days.length - 1].date
  };
}

// open-meteo's daily block → our day objects. Defensive on every field: the
// arrays can be short, absent, or carry nulls (temperature especially), and a
// null coerces to 0 through Number() — which would silently rate a missing
// high of "0°" as FREEZING and tell Sam to cancel the day.
function parseDays(daily, today) {
  const times = Array.isArray(daily?.time) ? daily.time : [];
  const out = [];
  for (let i = 0; i < times.length; i++) {
    const date = times[i];
    // Never surface a day that has already passed — this is what keeps a
    // cache that survived midnight from rendering yesterday as a forecast.
    if (typeof date !== 'string' || date < today) continue;
    const num = (arr, fallback) => {
      const raw = arr?.[i];
      if (raw == null) return fallback;
      const v = Number(raw);
      return Number.isFinite(v) ? v : fallback;
    };
    const tmax = num(daily.temperature_2m_max, null);
    const tmin = num(daily.temperature_2m_min, null);
    const day = {
      date,
      precip:     Math.round(num(daily.precipitation_sum, 0) * 10) / 10,
      precipProb: Math.round(num(daily.precipitation_probability_max, 0)),
      wind:       Math.round(num(daily.wind_speed_10m_max, 0)),
      tmax:       tmax == null ? null : Math.round(tmax),
      tmin:       tmin == null ? null : Math.round(tmin),
      code:       num(daily.weather_code, null)
    };
    // Rate the ROUNDED figures, not the raw ones. Rating the raw values put a
    // 27.6 km/h day on screen as "wind 28 km/h — good" while the breezy
    // threshold is 28: the tile contradicted its own number. Same for a 34.6%
    // chance rendering as "35%" beside a clear-window verdict.
    out.push({ ...day, ...codeMeta(day.code), ...cleaningRating(day) });
  }
  return out;
}

// ─── Where the business is, from its town ──────────────────────────────
// Owners were asked to look up their town's latitude and longitude. Nobody
// should: the Town field (Settings → Business → Place) is enough. The
// coordinates come from open-meteo's free geocoder — same keyless service as
// the forecast — preferring a Canadian match in the business's province, and
// are remembered on this device per town so it asks once. A saved latitude/
// longitude pair still wins (to pin the forecast somewhere specific).
const GEO_KEY = 'cd.geo.v1:';
const GEO_MISS_RETRY_MS = 24 * 3600 * 1000;

async function townCoordinates(town, regionName) {
  const t = String(town || '').trim();
  if (!t) return null;
  const key = GEO_KEY + t.toLowerCase() + '|' + String(regionName || '').trim().toLowerCase();
  try {
    const hit = JSON.parse(localStorage.getItem(key) || 'null');
    if (hit && Number.isFinite(hit.lat) && Number.isFinite(hit.lon)) return { lat: hit.lat, lon: hit.lon };
    if (hit && hit.miss && Date.now() - hit.at < GEO_MISS_RETRY_MS) return null;
  } catch (_) { /* no storage: just ask */ }
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const killer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(t)}&count=10&language=en&format=json`,
      ctl ? { signal: ctl.signal } : undefined);
    if (!r.ok) return null;
    const found = pickTownMatch((await r.json())?.results, regionName);
    try { localStorage.setItem(key, JSON.stringify(found || { miss: true, at: Date.now() })); } catch (_) {}
    return found;
  } catch (_) {
    return null;
  } finally {
    if (killer) clearTimeout(killer);
  }
}

// One in-flight request at a time. DaySheet, NightBoard and the dashboard
// strip all poke loadWeather() on the same tick after a login; without this
// they raced three identical requests and the last one home won.
let inflight = null;

export async function loadWeather(force = false) {
  if (typeof fetch === 'undefined') return;
  if (inflight) return inflight;
  const now = Date.now();
  const today = todayISO();
  // Read the business location at CALL time, not module-eval time, so a
  // settings save is picked up by the very next poke — no reload needed.
  let { lat, lon } = coordinates();
  if (lat == null || lon == null) {
    const town = await townCoordinates(city(), region());
    if (town) ({ lat, lon } = town);
  }
  // No location set yet: no forecast, and the strips stay hidden ('idle'),
  // rather than asking the API for somewhere that isn't the business.
  if (lat == null || lon == null) {
    weather.days = [];
    weather.status = 'idle';
    weather.fetchedCoords = '';
    return;
  }
  const coordsKey = `${lat},${lon}`;
  if (!force) {
    // Fresh, still anchored to today, AND still for the business's location.
    if (weather.status === 'ready' &&
        weather.fetchedDay === today &&
        weather.fetchedCoords === coordsKey &&
        now - weather.fetchedAt < CACHE_MS) return;
    // Don't hammer an API that's down. Every DaySheet open used to fire
    // another 7-second request while open-meteo was unreachable.
    if (weather.error && now - weather.error.at < RETRY_MS) return;
  }
  inflight = fetchForecast(today, lat, lon, coordsKey);
  try { await inflight; } finally { inflight = null; }
}

async function fetchForecast(today, lat, lon, coordsKey) {
  // Only announce 'loading' when there is nothing on screen. A background
  // refresh must not blank a forecast the crew is already reading.
  if (!weather.days.length) weather.status = 'loading';
  // AbortSignal.timeout isn't in every engine, so roll it by hand — and guard
  // AbortController itself, which is what makes the `finally` cleanup safe.
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const killer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&daily=weather_code,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,temperature_2m_max,temperature_2m_min` +
      `&timezone=${encodeURIComponent(timeZone())}&forecast_days=7`;
    const r = await fetch(url, ctl ? { signal: ctl.signal } : undefined);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const body = await r.json();
    const days = parseDays(body?.daily, today);
    if (!days.length) throw new Error('forecast carried no usable days');
    weather.days          = days;
    weather.fetchedAt     = Date.now();
    weather.fetchedDay    = today;
    weather.fetchedCoords = coordsKey;
    weather.error         = null;
    weather.status        = 'ready';
  } catch (e) {
    weather.error = {
      at:  Date.now(),
      msg: e?.name === 'AbortError' ? 'timed out' : (e?.message || 'unavailable')
    };
    // A failed refresh keeps a forecast that still starts today, isn't
    // ancient, AND is for the place we were asked about; a cold failure — or
    // a cached week for coordinates the owner has since changed — clears the
    // days so nothing downstream can render a forecast for the wrong town.
    const stillGood = weather.days.length > 0 &&
                      weather.fetchedDay === today &&
                      weather.fetchedCoords === coordsKey &&
                      Date.now() - weather.fetchedAt < STALE_MS;
    if (stillGood) {
      weather.status = 'ready';
    } else {
      weather.days   = [];
      weather.status = 'error';
    }
  } finally {
    if (killer) clearTimeout(killer);
  }
}
