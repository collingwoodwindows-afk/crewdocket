// A setting you type into can be saved.
//
//   node app/scripts/settings-fields.test.mjs
//
// Settings keeps what you type in `drafts` ($state) and shows Save/Cancel
// once a field differs from what's saved. It asked "is there a draft?" with
// Object.prototype.hasOwnProperty.call(drafts, path). On a Svelte 5 state
// proxy that goes through getOwnPropertyDescriptor, which does not track a
// key that doesn't exist yet — so the first keystroke never re-rendered the
// field, Save never appeared, and no text or number setting could be saved.
// `path in drafts` (the `has` trap) tracks. Enter saves; Escape cancels.
//
// Also: the forecast location is worked out from the Town (open-meteo's free
// geocoder), so latitude/longitude moved to "More" as an optional pin.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const settings = fs.readFileSync(path.join(SRC, 'routes', 'Settings.svelte'), 'utf8');
const weatherSrc = fs.readFileSync(path.join(SRC, 'lib', 'weather.svelte.js'), 'utf8');
const business = fs.readFileSync(path.join(SRC, 'lib', 'business.js'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

const fs1 = settings.slice(settings.indexOf('function fieldState(spec)'), settings.indexOf('function setDraft'));
ok(/const touched = path in drafts;/.test(fs1), 'a first keystroke is seen (path in drafts)');
ok(!/hasOwnProperty\.call\(drafts/.test(settings), 'hasOwnProperty is not used on the drafts proxy');
ok(/if \(e\.key === 'Enter'\) \{ e\.preventDefault\(\); saveField\(spec\); \}/.test(settings), 'Enter saves a field');
ok(/e\.key === 'Escape' && st\.touched\) \{ e\.preventDefault\(\); clearDraft\(spec\.path\); \}/.test(settings), 'Escape puts it back');

ok(/paths: \['business\.city', 'business\.region'\]/.test(settings), 'Place asks for the town and province only');
ok(/geocoding-api\.open-meteo\.com\/v1\/search/.test(weatherSrc) && /townCoordinates\(city\(\), region\(\)\)/.test(weatherSrc), 'weather finds the town itself');
ok(/latitude: req\(null, 'internal',\s*'[^']*(?:\'[^']*)*', \['city'\]\)/.test(business), 'naming the town answers the location gap');

// The pure matcher: Canadian town in the business's province first.
const { pickTownMatch } = await import('../src/lib/geo.js');
{
  const rows = [
    { name: 'Regina', latitude: 30.1, longitude: -90.1, country_code: 'US', admin1: 'Louisiana' },
    { name: 'Regina', latitude: 50.45008, longitude: -104.6178, country_code: 'CA', admin1: 'Saskatchewan' }
  ];
  const got = pickTownMatch(rows, 'Saskatchewan');
  ok(got && got.lat === 50.4501 && got.lon === -104.6178, 'Regina, Saskatchewan — not Regina, Louisiana');
  ok(pickTownMatch([], 'Ontario') === null, 'no match, no location');
  const rich = [
    { latitude: 49.17, longitude: -123.14, country_code: 'CA', admin1: 'British Columbia' },
    { latitude: 45.19, longitude: -75.84, country_code: 'CA', admin1: 'Ontario' }
  ];
  ok(pickTownMatch(rich, 'Ontario').lat === 45.19, 'Richmond, Ontario when the business is in Ontario');
  ok(pickTownMatch(rich, '').lat === 49.17, 'no province: the first Canadian match');
}

console.log(`settings fields: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
