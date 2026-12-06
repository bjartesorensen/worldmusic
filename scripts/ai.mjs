// Marks songs by known AI "artists" so the site can hide them.
//
// Nobody publishes this officially, so it leans on two community-kept lists:
//   - CennoxX/spotify-ai-blocker (MIT): about 11,000 artist names, updated daily
//   - Soul Over AI (CC BY 4.0): about 1,400 artists with their Apple Music ids
// A song is marked when its Apple artist id is on the second list, or when the artist name
// is on either list AND the name is distinctive AND MusicBrainz does not know the artist.
// The extra conditions matter: the lists contain impostor accounts named after real stars.
// The merged list is cached in cache/ai-artists.json, so a failed download changes nothing.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fetchRetry } from './lib.mjs';

const root = new URL('..', import.meta.url).pathname;
const DATA = root + 'site/data/';
const cachePath = root + 'cache/ai-artists.json';
const readJSON = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const aiName = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const distinctive = (n) => n.includes(' ') || n.length >= 7;

export function loadAI() {
  const c = readJSON(cachePath, { apple: [], names: [] });
  return { apple: new Set(c.apple), names: new Set(c.names) };
}
/** Sets track.ai = true for songs by listed AI artists. `artists` is cache/artists.json (Apple artist id -> { n, c }). */
export function applyAI(track, ai, artists) {
  if (track.ai === 'source') return track; // the chart's own publisher labelled it
  delete track.ai;
  if (!track.artistId) return track; // name alone is not enough to go on
  const known = artists[track.artistId], n = aiName(track.artist);
  if (ai.apple.has(String(track.artistId)) || (ai.names.has(n) && distinctive(n) && known && !known.c)) track.ai = true;
  return track;
}

async function refresh() {
  const text = async (url) => { const r = await fetchRetry(url, { tries: 3, timeout: 30000 }); if (!r.ok) throw new Error(`${url} ${r.status}`); return r.text(); };
  const csv = await text('https://raw.githubusercontent.com/CennoxX/spotify-ai-blocker/main/SpotifyAiArtists.csv');
  const soul = JSON.parse(await text('https://raw.githubusercontent.com/xoundbyte/soul-over-ai/main/dist/artists.json'));
  const names = new Set(), apple = new Set();
  for (const line of csv.split('\n').slice(1)) { const name = line.slice(0, line.lastIndexOf(',')).replace(/^"|"$/g, '').replace(/""/g, '"'); if (name) names.add(aiName(name)); }
  for (const a of soul) { if (a.removed) continue; if (a.name) names.add(aiName(a.name)); if (a.apple) apple.add(String(a.apple)); }
  names.delete('');
  if (names.size < 5000) throw new Error('AI list looks too short, keeping the old one');
  writeFileSync(cachePath, JSON.stringify({ updated: new Date().toISOString().slice(0, 10), apple: [...apple].sort(), names: [...names].sort() }));
  console.log(`AI list: ${names.size} names, ${apple.size} Apple artist ids`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { await refresh(); } catch (e) { console.warn(`Could not refresh the AI list (${e.message}); using the saved one`); }
  const ai = loadAI(), artists = readJSON(root + 'cache/artists.json', {});
  const index = readJSON(DATA + 'index.json');
  const month = process.env.MONTH || Object.values(index.countries).flat().sort().pop();
  const paths = [];
  for (const cc of Object.keys(index.countries)) {
    paths.push(`${DATA}charts/${cc}/${month}.json`);
    for (const slug of Object.keys(index.cities[cc] || {})) paths.push(`${DATA}cities/${cc}/${slug}/${month}.json`);
  }
  const found = new Map();
  for (const p of paths.filter(existsSync)) {
    const doc = readJSON(p);
    for (const t of doc.tracks) if (applyAI(t, ai, artists).ai) found.set(t.artist, (found.get(t.artist) || 0) + 1);
    writeFileSync(p, JSON.stringify(doc));
  }
  console.log(`Marked ${[...found.values()].reduce((a, b) => a + b, 0)} chart entries by ${found.size} AI artists: ${[...found.keys()].slice(0, 12).join(', ')}`);
}
