// Finds the YouTube video for each chart song so the site can play whole songs
// top to bottom in an embedded YouTube player.
//
// There is no free official API for this at the volume needed, so this asks
// YouTube Music's own search (the endpoint its website uses). It is unofficial
// and may stop working; when it does, the site simply falls back to previews.
// Results are cached in cache/youtube.json, so each song is looked up once.
//
//   YT_BUDGET=3000   max lookups this run
//   ONLY=IN,NO       limit to some countries (these are also done first)
//   FIRST=IN,NO      countries to do first, then everything else
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fetchRetry, pacer, pool } from './lib.mjs';

const root = new URL('..', import.meta.url).pathname;
const DATA = root + 'site/data/';
const cachePath = root + 'cache/youtube.json';
const readJSON = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);

export const ytKey = (t) => `${t.artist}|${t.title}`.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^\p{L}\p{N}|]+/gu, ' ').trim();
export const loadYouTubeCache = () => readJSON(cachePath, {}); // key -> [videoId, alternativeId] | 0 (not found)
/** Copies cached video ids onto a track (yt = preferred, yt2 = fallback if the first cannot be embedded). */
export function applyYouTube(track, cache) {
  const hit = cache[ytKey(track)];
  if (hit) { track.yt = hit[0]; if (hit[1]) track.yt2 = hit[1]; }
  return track;
}

export async function search(query) {
  const res = await fetchRetry('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
    tries: 2, timeout: 15000, method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://music.youtube.com', 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' },
    body: JSON.stringify({ context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20241201.01.00', hl: 'en', gl: 'US' } }, query }),
  });
  if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
  const text = await res.text();
  // Results in page order. ATV = the plain audio "song" (rarely blocked from embedding), OMV = official music video.
  let found = [...text.matchAll(/"watchEndpoint":\{"videoId":"([\w-]{11})"[^{}]*\{[^{}]*\{[^{}]*"musicVideoType":"MUSIC_VIDEO_TYPE_(\w+)"/g)].map((m) => ({ id: m[1], type: m[2] }));
  if (!found.length) found = [...text.matchAll(/"videoId":"([\w-]{11})"/g)].map((m) => ({ id: m[1], type: '' }));
  if (!found.length) return 0;
  const song = found.find((f) => f.type === 'ATV'), video = found.find((f) => f.type === 'OMV');
  const first = song || video || found[0];
  const second = [video, song, ...found].find((f) => f && f.id !== first.id);
  return second ? [first.id, second.id] : [first.id];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const budget = Number(process.env.YT_BUDGET ?? 3000);
  const only = process.env.ONLY?.split(',').map((s) => s.trim().toUpperCase());
  const firstCC = (process.env.FIRST || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const index = readJSON(DATA + 'index.json');
  const month = process.env.MONTH || Object.values(index.countries).flat().sort().pop();
  const cache = loadYouTubeCache();

  const files = []; // newest month only: older months keep whatever they had
  for (const cc of Object.keys(index.countries)) {
    if (only && !only.includes(cc)) continue;
    files.push({ cc, path: `${DATA}charts/${cc}/${month}.json` });
    for (const slug of Object.keys(index.cities[cc] || {})) files.push({ cc, path: `${DATA}cities/${cc}/${slug}/${month}.json`, city: true });
  }
  const docs = files.filter((f) => existsSync(f.path)).map((f) => ({ ...f, doc: readJSON(f.path) }));

  // Unknown songs, best-ranked first; countries named in FIRST / ONLY go to the front, city-only songs last.
  const wanted = new Map();
  for (const { cc, doc, city } of docs) doc.tracks.forEach((t, i) => {
    const k = ytKey(t);
    if (k in cache) return;
    const score = i + (city ? 1000 : 0) + (firstCC.includes(cc) || only ? -5000 : 0);
    if (!wanted.has(k) || wanted.get(k).score > score) wanted.set(k, { score, q: `${t.artist} ${t.title}` });
  });
  const queue = [...wanted].sort((a, b) => a[1].score - b[1].score).slice(0, budget);
  console.log(`YouTube: ${wanted.size} songs without a video, looking up ${queue.length}`);

  const pace = pacer(350);
  let done = 0, errors = 0, stop = false;
  await pool(queue, 2, async ([k, { q }]) => {
    if (stop) return;
    await pace();
    try {
      cache[k] = await search(q);
      if (++done % 200 === 0) { console.log(`  ${done}/${queue.length}`); writeFileSync(cachePath, JSON.stringify(cache)); }
    } catch (e) {
      if (++errors >= 15) { if (!stop) console.warn(`  stopping early after repeated errors (${e.message})`); stop = true; }
    }
  });
  writeFileSync(cachePath, JSON.stringify(cache));

  let have = 0, total = 0;
  for (const { path } of docs) { // re-read: another script may have updated the file while we were searching
    const doc = readJSON(path);
    for (const t of doc.tracks) { applyYouTube(t, cache); total++; if (t.yt) have++; }
    writeFileSync(path, JSON.stringify(doc));
  }
  console.log(`Done: ${done} looked up, ${Object.values(cache).filter((v) => !v).length} not found; ${Math.round((100 * have) / total)}% of chart entries now have a video`);
}
