// Builds the Global, continent and sub-region charts by combining the country charts.
// A song scores 101 - rank in every country where it charts; scores are added up, each
// country counting the same. Cheap to run, so run it after anything that changes the charts.
//
//   MONTH=2026-12   which month to build (default: newest; "all" = every month)
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const DATA = root + 'site/data/';
const readJSON = (p) => JSON.parse(readFileSync(p, 'utf8'));
export const regionSlug = (s) => s.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
const songKey = (t) => `${t.artist}|${t.title}`.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^\p{L}\p{N}|]+/gu, ' ').trim();

/** File name for a genre: "R&B/Soul" -> "r-b-soul". The site uses the same rule. */
export const genreSlug = (g) => g.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function buildRegions(month) {
  // Genre charts: a region's overall top 100 holds only a couple of reggae songs, so for every
  // genre we also keep each region's own top 100 of that genre, one file per genre with the
  // songs stored once: data/genres/MONTH/SLUG.json -> songs[].r = { regionSlug: [score, countries] }.
  const byGenre = new Map(); // genre -> Map(songKey -> { track, r })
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
    const ranked = [...songs.entries()].sort((a, b) => b[1].score - a[1].score);
    const tracks = ranked.slice(0, 100).map(([, s]) => ({ ...s.track, score: s.score, in: s.in.length }));
    const genreCount = new Map();
    for (const [k, s] of ranked) {
      const g = s.track.genre;
      if (!g || !genreSlug(g)) continue;
      const n = (genreCount.get(g) || 0) + 1;
      genreCount.set(g, n);
      if (n > 100) continue;
      const pool = byGenre.get(g) || byGenre.set(g, new Map()).get(g);
      const e = pool.get(k) || pool.set(k, { track: s.track, r: {} }).get(k);
      e.r[slug] = [s.score, s.in.length];
    }
    const genres = [...genreCount].sort((a, b) => b[1] - a[1]);
    const dates = charts.map((d) => d.date).sort();
    mkdirSync(`${DATA}regions/${slug}`, { recursive: true });
    writeFileSync(`${DATA}regions/${slug}/${month}.json`, JSON.stringify({
      region: slug, name, month, date: dates[dates.length - 1], countries: charts.length,
      source: `Combined from ${charts.length} country charts`, genres, tracks,
    }));
  }
  const dir = `${DATA}genres/${month}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [genre, pool] of byGenre) {
    writeFileSync(`${dir}/${genreSlug(genre)}.json`, JSON.stringify({ genre, month, songs: [...pool.values()].map(({ track, r }) => ({ ...track, r })) }));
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
