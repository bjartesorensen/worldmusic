// Generates the static reference data the site and collector share:
//   site/data/countries.json  - country names, map ids, regions, languages
//   site/data/locations.json  - cities that have their own chart (from Shazam), with coordinates
//   site/vendor/*             - d3, topojson and the world map, copied out of node_modules
// Re-run occasionally (npm run build:static) to pick up new cities.
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { getJSON } from './lib.mjs';

const require = createRequire(import.meta.url);
const root = new URL('..', import.meta.url).pathname;
const wc = require('world-countries');

const EXTRA_LANGS = {
  pan: 'Punjabi', tel: 'Telugu', mal: 'Malayalam', kan: 'Kannada', mar: 'Marathi',
  guj: 'Gujarati', bho: 'Bhojpuri', yue: 'Cantonese', nor: 'Norwegian',
};
const languages = { ...EXTRA_LANGS };
const countries = {};
for (const c of wc) {
  for (const [k, v] of Object.entries(c.languages || {})) languages[k] ??= v;
  countries[c.cca2] = {
    name: c.name.common,
    n3: c.ccn3 || null,
    region: c.region,
    subregion: c.subregion || c.region,
    langs: Object.keys(c.languages || {}),
    ll: [c.latlng?.[1] ?? 0, c.latlng?.[0] ?? 0],
  };
}
mkdirSync(root + 'site/data', { recursive: true });
writeFileSync(root + 'site/data/countries.json', JSON.stringify({ countries, languages }));
console.log('countries:', Object.keys(countries).length);

const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const loc = await getJSON('https://www.shazam.com/services/charts/locations');
const cityIndex = new Map(require('all-the-cities').map((c) => [String(c.cityId), c.loc.coordinates]));
const locations = {};
let n = 0, missing = [];
for (const c of loc.countries) {
  if (!c.cities?.length) continue;
  locations[c.id] = { slug: c.urlName, cities: c.cities.map((city) => {
    const ll = cityIndex.get(String(city.id));
    if (!ll) missing.push(`${c.id}/${city.name}`);
    n++;
    return { slug: slugify(city.name), shazam: city.urlName, name: city.name, ll: ll ? ll.map((x) => +x.toFixed(3)) : null };
  }) };
}
writeFileSync(root + 'site/data/locations.json', JSON.stringify(locations));
console.log('cities:', n, 'without coordinates:', missing.join(', ') || 'none');

mkdirSync(root + 'site/vendor', { recursive: true });
for (const [from, to] of [
  ['d3/dist/d3.min.js', 'd3.min.js'],
  ['topojson-client/dist/topojson-client.min.js', 'topojson-client.min.js'],
  ['world-atlas/countries-50m.json', 'countries-50m.json'],
  ['world-atlas/countries-110m.json', 'countries-110m.json'],
]) copyFileSync(root + 'node_modules/' + from, root + 'site/vendor/' + to);
console.log('vendor files copied');
