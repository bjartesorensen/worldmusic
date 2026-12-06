// Builds the Global, continent and sub-region charts by combining the country charts.
// A song scores 101 - rank in every country where it charts; scores are added up, each
// country counting the same. Cheap to run, so run it after anything that changes the charts.
//
//   MONTH=2026-12   which month to build (default: newest; "all" = every month)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const DATA = root + 'site/data/';
const readJSON = (p) => JSON.parse(readFileSync(p, 'utf8'));
export const regionSlug = (s) => s.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
const songKey = (t) => `${t.artist}|${t.title}`.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^\p{L}\p{N}|]+/gu, ' ').trim();

export function buildRegions(month) {
  const { countries } = readJSON(DATA + 'countries.json');
  const groups = new Map(); // slug -> { name, charts: [] }
  const add = (name, doc) => { const slug = regionSlug(name); if (!groups.has(slug)) groups.set(slug, { name, charts: [] }); groups.get(slug).charts.push(doc); };
  for (const cc of readdirSync(DATA + 'charts')) {
    const p = `${DATA}charts/${cc}/${month}.json`;
    if (!existsSync(p) || !countries[cc]) continue;
    const doc = readJSON(p);
    add('World', doc); add(countries[cc].region, doc);
    if (countries[cc].subregion !== countries[cc].region) add(countries[cc].subregion, doc);
  }
  for (const [slug, { name, charts }] of groups) {
    const songs = new Map();
    for (const doc of charts) doc.tracks.forEach((t, i) => {
      const k = songKey(t);
      const s = songs.get(k) || songs.set(k, { score: 0, in: [], best: 999, track: t }).get(k);
      if (s.in.includes(doc.country)) return; // another version of the same song lower in this chart
      s.score += Math.max(1, 101 - (i + 1)); s.in.push(doc.country);
      if (i < s.best) { s.best = i; s.track = t; }
    });
    const tracks = [...songs.values()].sort((a, b) => b.score - a.score).slice(0, 100)
      .map((s) => ({ ...s.track, score: s.score, in: s.in.length }));
    const dates = charts.map((d) => d.date).sort();
    mkdirSync(`${DATA}regions/${slug}`, { recursive: true });
    writeFileSync(`${DATA}regions/${slug}/${month}.json`, JSON.stringify({
      region: slug, name, month, date: dates[dates.length - 1], countries: charts.length,
      source: `Combined from ${charts.length} country charts`, tracks,
    }));
  }
  return groups.size;
}

/** Adds the list of region charts to index.json. */
export function indexRegions() {
  const index = readJSON(DATA + 'index.json');
  index.regions = {};
  if (existsSync(DATA + 'regions')) for (const slug of readdirSync(DATA + 'regions').sort()) {
    index.regions[slug] = readdirSync(`${DATA}regions/${slug}`).filter((f) => /^\d{4}(-\d\d)?\.json$/.test(f)).map((f) => f.replace('.json', '')).sort();
  }
  writeFileSync(DATA + 'index.json', JSON.stringify(index));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const index = readJSON(DATA + 'index.json');
  const all = [...new Set(Object.values(index.countries).flat())].sort();
  const months = process.env.MONTH === 'all' ? all : [process.env.MONTH || all[all.length - 1]];
  for (const m of months) console.log(`${m}: ${buildRegions(m)} region charts`);
  indexRegions();
}
