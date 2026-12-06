// Finds the Deezer track for each chart song (Deezer's free public search, no key),
// so the site can show Deezer's own player. Cached in cache/deezer.json.
//
//   DZ_BUDGET=12000  max lookups this run (0 = just re-apply what is cached)
//   FIRST=IN,NO      countries to do first
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fetchRetry, pacer, pool } from './lib.mjs';
import { ytKey as songKey } from './youtube.mjs';

const root = new URL('..', import.meta.url).pathname;
const DATA = root + 'site/data/';
const cachePath = root + 'cache/deezer.json';
const readJSON = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);

export const loadDeezerCache = () => readJSON(cachePath, {}); // song key -> deezer track id | 0 (not found)
export function applyDeezer(track, cache) {
  const hit = cache[songKey(track)];
  if (hit) track.dz = hit;
  return track;
}

const firstArtist = (credit) => credit.split(/\s*(?:,|&| x | feat\.? | with )\s*/i).filter(Boolean)[0] || credit;
const bare = (title) => title.replace(/\s*[([][^)\]]*[)\]]/g, '').trim() || title;
async function search(t) {
  const clean = (s) => s.replace(/"/g, ' ');
  for (const q of [`artist:"${clean(firstArtist(t.artist))}" track:"${clean(bare(t.title))}"`, `${firstArtist(t.artist)} ${bare(t.title)}`]) {
    const res = await fetchRetry(`https://api.deezer.com/search?limit=1&q=${encodeURIComponent(q)}`, { tries: 2, timeout: 15000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (body.error) throw new Error(body.error.message || 'Deezer error'); // e.g. quota: too many requests
    if (body.data?.[0]?.id) return body.data[0].id;
  }
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const budget = Number(process.env.DZ_BUDGET ?? 12000);
  const firstCC = (process.env.FIRST || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const index = readJSON(DATA + 'index.json');
  const month = process.env.MONTH || Object.values(index.countries).flat().sort().pop();
  const cache = loadDeezerCache();
  const paths = [];
  for (const cc of Object.keys(index.countries)) {
    paths.push(`${DATA}charts/${cc}/${month}.json`);
    for (const slug of Object.keys(index.cities[cc] || {})) paths.push(`${DATA}cities/${cc}/${slug}/${month}.json`);
  }
  const load = () => paths.filter(existsSync).map((path) => ({ path, doc: readJSON(path) }));

  const wanted = new Map();
  for (const { doc } of load()) doc.tracks.forEach((t, i) => {
    const k = songKey(t);
    if (k in cache) return;
    const score = i + (doc.city ? 1000 : 0) + (firstCC.includes(doc.country) ? -5000 : 0);
    if (!wanted.has(k) || wanted.get(k).score > score) wanted.set(k, { score, t });
  });
  const queue = [...wanted].sort((a, b) => a[1].score - b[1].score).slice(0, budget);
  console.log(`Deezer: ${wanted.size} songs without a match, looking up ${queue.length}`);

  const pace = pacer(150); // Deezer allows 50 requests per 5 seconds; each song is 1-2 requests
  let done = 0, errors = 0, stop = false;
  await pool(queue, 2, async ([k, { t }]) => {
    if (stop) return;
    await pace();
    try {
      cache[k] = await search(t);
      if (++done % 500 === 0) { console.log(`  ${done}/${queue.length}`); writeFileSync(cachePath, JSON.stringify(cache)); }
    } catch (e) {
      if (++errors >= 20) { if (!stop) console.warn(`  stopping early after repeated errors (${e.message})`); stop = true; }
    }
  });
  writeFileSync(cachePath, JSON.stringify(cache));

  let have = 0, total = 0;
  for (const { path, doc } of load()) { // re-read: another script may have updated the file meanwhile
    for (const t of doc.tracks) { applyDeezer(t, cache); total++; if (t.dz) have++; }
    writeFileSync(path, JSON.stringify(doc));
  }
  console.log(`Done: ${done} looked up, ${Object.values(cache).filter((v) => !v).length} not found; ${Math.round((100 * have) / total)}% of chart entries now have a Deezer track`);
}
