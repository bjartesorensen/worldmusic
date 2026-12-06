// Fills in where each artist is from (MusicBrainz) for the newest month's charts,
// then rewrites origin + language on every song. Separate from the collector so it
// can run for as long as it needs: MusicBrainz allows about one lookup a second.
//
//   MB_BUDGET=3000   max lookups this run (0 = just re-apply what is cached)
//   FIRST=NO,SE      countries to do first
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fetchRetry, pacer, sleep } from './lib.mjs';
import { guessLanguage } from './language.mjs';

const root = new URL('..', import.meta.url).pathname;
const DATA = root + 'site/data/';
const cachePath = root + 'cache/artists.json';
const readJSON = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const budget = Number(process.env.MB_BUDGET ?? 3000);
const firstCC = (process.env.FIRST || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const { countries } = readJSON(DATA + 'countries.json');
const index = readJSON(DATA + 'index.json');
const month = process.env.MONTH || Object.values(index.countries).flat().sort().pop();
const artists = readJSON(cachePath, {}); // apple artistId -> { n: name, c: 'IN' | null }

const paths = [];
for (const cc of Object.keys(index.countries)) {
  paths.push(`${DATA}charts/${cc}/${month}.json`);
  for (const slug of Object.keys(index.cities[cc] || {})) paths.push(`${DATA}cities/${cc}/${slug}/${month}.json`);
}
const load = () => paths.filter(existsSync).map((path) => ({ path, doc: readJSON(path) }));

// The credit is "A, B & C" but the id belongs to the first artist.
const firstArtist = (credit) => credit.split(/\s*(?:,|&| x | feat\.? | with )\s*/i).filter(Boolean)[0] || credit;
const wanted = new Map(); // artistId -> { name, score }
for (const { doc } of load()) doc.tracks.forEach((t, i) => {
  if (!t.artistId || artists[t.artistId]) return;
  const w = wanted.get(t.artistId) || { name: firstArtist(t.artist), score: 0 };
  w.score += (100 - i) * (firstCC.includes(doc.country) ? 1000 : 1); // well-placed songs, in many countries, first
  wanted.set(t.artistId, w);
});
const queue = [...wanted].sort((a, b) => b[1].score - a[1].score).slice(0, budget);
console.log(`MusicBrainz: ${wanted.size} unknown artists, looking up ${queue.length}`);

const pace = pacer(1150);
let done = 0, failed = 0;
for (const [id, { name }] of queue) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await pace();
    try {
      const q = encodeURIComponent(`artist:"${name.replace(/["\\]/g, ' ')}"`);
      const res = await fetchRetry(`https://musicbrainz.org/ws/2/artist?query=${q}&fmt=json&limit=3`, { tries: 1, timeout: 15000 });
      if (res.status === 503) { await sleep(2500); continue; } // "busy": their way of saying slow down
      if (res.ok) {
        const hit = (await res.json()).artists?.find((a) => a.score >= 90 && norm(a.name) === norm(name));
        artists[id] = { n: name, c: hit?.country || null };
        done++;
      }
      break;
    } catch { await sleep(3000); }
  }
  if (!artists[id]) failed++;
  if ((done + failed) % 100 === 0) { console.log(`  ${done + failed}/${queue.length}${failed ? ` (${failed} failed)` : ''}`); writeFileSync(cachePath, JSON.stringify(artists)); }
}
writeFileSync(cachePath, JSON.stringify(artists));

// Re-read the files (another script may have updated them meanwhile) and apply.
let known = 0, total = 0;
for (const { path, doc } of load()) {
  for (const t of doc.tracks) {
    if (!t.id) continue;
    t.origin = artists[t.artistId]?.c || null;
    Object.assign(t, guessLanguage(t, doc.country, countries));
    total++; if (t.origin) known++;
  }
  writeFileSync(path, JSON.stringify(doc));
}
console.log(`Done: ${done} looked up, ${failed} failed; artist origin known for ${Math.round((100 * known) / total)}% of chart entries`);
