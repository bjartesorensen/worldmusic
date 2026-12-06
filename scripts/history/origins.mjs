// Finds where the artists in the old charts (site/data/history) are from, for songs where
// that is still unknown, by asking MusicBrainz about the first credited artist. The artists
// with the most chart success go first. MusicBrainz allows about one lookup a second, so each
// run does MB_BUDGET of them and saves the answers in cache/artists-history.json.
//
//   MB_BUDGET=3000   max lookups this run (0 = only apply the cache)
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fetchRetry, pacer, sleep } from '../lib.mjs';
import { guessLanguage } from '../language.mjs';

const root = new URL('../..', import.meta.url).pathname;
const HIST = root + 'site/data/history/';
const cachePath = root + 'cache/artists-history.json';
const readJSON = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const { countries } = readJSON(root + 'site/data/countries.json');
const budget = Number(process.env.MB_BUDGET ?? 3000);

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The first credited artist: "A Featuring B", "A & B", "A, B" -> "A". */
export const firstArtist = (credit) => credit.split(/\s*(?:\||,|&|\/|;|\bfeat(?:uring)?\b\.?|\bft\b\.?|\bwith\b|\bx\b|\band\b|\bvs\b\.?|\+)\s*/i).filter(Boolean)[0] || credit;
export const artistKey = (credit) => norm(firstArtist(credit));

if (import.meta.url === `file://${process.argv[1]}`) {
  const cache = readJSON(cachePath, {}); // artist key -> 'GB' | 0 (asked, unknown)
  const files = [];
  for (const kind of ['charts', 'regions']) for (const place of existsSync(HIST + kind) ? readdirSync(HIST + kind) : [])
    for (const f of readdirSync(`${HIST}${kind}/${place}`)) files.push({ kind, path: `${HIST}${kind}/${place}/${f}` });

  const wanted = new Map(); // key -> { name, score }
  for (const { kind, path } of files) {
    if (kind !== 'charts') continue;
    const doc = readJSON(path), points = new Map();
    for (const m of Object.values(doc.months)) m.r.forEach((i, pos) => points.set(i, (points.get(i) || 0) + 100 - pos));
    doc.songs.forEach((row, i) => {
      if (row[4] || !points.has(i)) return;
      const k = artistKey(row[1]);
      if (!k || k in cache) return;
      const w = wanted.get(k) || wanted.set(k, { name: firstArtist(row[1]), score: 0 }).get(k);
      w.score += points.get(i);
    });
  }
  const queue = [...wanted].sort((a, b) => b[1].score - a[1].score).slice(0, budget);
  console.log(`Old charts: ${wanted.size} artists of unknown origin, looking up ${queue.length}`);

  const pace = pacer(1150);
  let done = 0, failed = 0;
  for (const [k, { name }] of queue) {
    let answered = false;
    for (let attempt = 0; attempt < 4 && !answered; attempt++) {
      await pace();
      try {
        const q = encodeURIComponent(`artist:"${name.replace(/["\\]/g, ' ')}"`);
        const res = await fetchRetry(`https://musicbrainz.org/ws/2/artist?query=${q}&fmt=json&limit=3`, { tries: 1, timeout: 15000 });
        if (res.status === 503) { await sleep(2500); continue; }
        if (res.ok) {
          const hit = (await res.json()).artists?.find((a) => a.score >= 90 && norm(a.name) === norm(name));
          cache[k] = hit?.country && countries[hit.country] ? hit.country : 0;
          answered = true; done++;
        } else break;
      } catch { await sleep(3000); }
    }
    if (!answered) failed++;
    if ((done + failed) % 200 === 0) { console.log(`  ${done + failed}/${queue.length}${failed ? ` (${failed} failed)` : ''}`); writeFileSync(cachePath, JSON.stringify(cache)); }
  }
  if (done) writeFileSync(cachePath, JSON.stringify(cache));

  let known = 0, total = 0, changed = 0;
  for (const { path } of files) {
    const doc = readJSON(path);
    let dirty = false;
    for (const row of doc.songs) {
      total++;
      const cc = !row[4] && cache[artistKey(row[1])];
      if (cc) {
        while (row.length < 5) row.push(0);
        row[4] = cc;
        if (!row[5]) { const g = guessLanguage({ title: row[0], artist: row[1], origin: cc }, doc.country, countries); if (g.lang) { row[5] = g.lang; row[6] = g.langSrc === 'origin' ? 1 : 0; } }
        dirty = true;
      }
      if (row[4]) known++;
    }
    if (dirty) { writeFileSync(path, JSON.stringify(doc)); changed++; }
  }
  console.log(`Done: ${done} looked up, ${failed} failed; artist origin known for ${Math.round((100 * known) / total)}% of old-chart songs (${changed} files updated)`);
}
