// Finds YouTube videos for songs in the old charts (site/data/history) that have none yet,
// so they can be played in full. Songs that charted highest are looked up first. Results are
// cached in cache/youtube-history.json; each run does YT_BUDGET lookups and then writes every
// known video into the year files, so it can be run again and again until nothing is left.
//
//   YT_BUDGET=4000   max lookups this run (0 = only apply the cache)
//   ONLY=US,GB       limit the lookups to some countries
//   YT_POOL=2        lookups in flight at once
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { pacer, pool } from '../lib.mjs';
import { loadYouTubeCache, search, ytKey } from '../youtube.mjs';

const root = new URL('../..', import.meta.url).pathname;
const HIST = root + 'site/data/history/';
const cachePath = root + 'cache/youtube-history.json';
const readJSON = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const budget = Number(process.env.YT_BUDGET ?? 4000);
const only = process.env.ONLY?.split(',').map((s) => s.trim().toUpperCase());

const cache = readJSON(cachePath, {}); // key -> videoId | 0 (not found)
const current = loadYouTubeCache();    // lookups already made for the live charts
const files = [];
for (const kind of ['charts', 'regions']) for (const place of existsSync(HIST + kind) ? readdirSync(HIST + kind) : [])
  for (const f of readdirSync(`${HIST}${kind}/${place}`)) files.push({ kind, place, path: `${HIST}${kind}/${place}/${f}` });

const known = (k) => (k in cache ? cache[k] : current[k] ? current[k][0] : undefined);
const wanted = new Map();
for (const { kind, place, path } of files) {
  if (kind !== 'charts' || (only && !only.includes(place))) continue;
  const doc = readJSON(path);
  const best = new Map(); // song index -> best position this year
  for (const m of Object.values(doc.months)) m.r.forEach((i, pos) => { if (!(best.get(i) <= pos)) best.set(i, pos); });
  doc.songs.forEach(([title, artist, yt], i) => {
    if (yt || !best.has(i)) return;
    const k = ytKey({ title, artist });
    if (known(k) !== undefined) return;
    const w = wanted.get(k);
    if (!w || best.get(i) < w.best) wanted.set(k, { best: best.get(i), q: `${artist} ${title}` });
  });
}
const queue = [...wanted].sort((a, b) => a[1].best - b[1].best).slice(0, budget);
console.log(`Old charts: ${wanted.size} songs without a video, looking up ${queue.length}`);

const lanes = Number(process.env.YT_POOL ?? 2);
const pace = pacer(Math.round(700 / lanes));
let done = 0, errors = 0, stop = false;
await pool(queue, lanes, async ([k, { q }]) => {
  if (stop) return;
  await pace();
  try {
    const hit = await search(q);
    cache[k] = hit ? hit[0] : 0;
    if (++done % 500 === 0) { console.log(`  ${done}/${queue.length}`); writeFileSync(cachePath, JSON.stringify(cache)); }
  } catch (e) {
    if (++errors >= 15) { if (!stop) console.warn(`  stopping early after repeated errors (${e.message})`); stop = true; }
  }
});
if (done) writeFileSync(cachePath, JSON.stringify(cache));

let have = 0, total = 0, changed = 0;
for (const { path } of files) {
  const doc = readJSON(path);
  let dirty = false;
  for (const row of doc.songs) {
    total++;
    if (!row[2]) { const id = known(ytKey({ title: row[0], artist: row[1] })); if (id) { row[2] = id; dirty = true; } }
    if (row[2]) have++;
  }
  if (dirty) { writeFileSync(path, JSON.stringify(doc)); changed++; }
}
console.log(`Done: ${done} looked up; ${Math.round((100 * have) / total)}% of old-chart songs now have a video (${changed} files updated)`);
