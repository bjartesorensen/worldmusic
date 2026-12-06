// Collects the current charts and writes them as static JSON under site/data.
//
//   Country top 100  - Apple Music "most played" feed (free, no key), every storefront
//   Genre + preview  - iTunes lookup API (free, no key)
//   Artist origin    - MusicBrainz (free, 1 request/second), cached in cache/artists.json
//   City top 50      - Shazam city charts (free CSV)
//
// Each run rewrites the file for the current month (site/data/charts/CC/YYYY-MM.json).
// Past months are never touched, which is what the "rewind" control reads.
//
// Options (environment variables):
//   ONLY=IN,NO      limit to some countries
//   MB_BUDGET=800   max MusicBrainz lookups this run (they take ~1.1 s each)
//   SKIP_CITIES=1   skip city charts
//   MONTH=2026-12   write to a specific month (testing)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fetchRetry, getJSON, pacer, pool, sleep } from './lib.mjs';
import { guessLanguage } from './language.mjs';
import { applyYouTube, loadYouTubeCache } from './youtube.mjs';
import { applyDeezer, loadDeezerCache } from './deezer.mjs';
import { applyAI, loadAI } from './ai.mjs';
import { buildRegions, indexRegions } from './regions.mjs';

const root = new URL('..', import.meta.url).pathname;
const DATA = root + 'site/data/';
const readJSON = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const writeJSON = (p, v) => { mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true }); writeFileSync(p, JSON.stringify(v)); };

const now = new Date();
const today = now.toISOString().slice(0, 10);
const month = process.env.MONTH || today.slice(0, 7);
const only = process.env.ONLY?.split(',').map((s) => s.trim().toUpperCase());
const mbBudget = Number(process.env.MB_BUDGET ?? 800);

const { countries } = readJSON(DATA + 'countries.json');
const locations = readJSON(DATA + 'locations.json', {});
const artistCachePath = root + 'cache/artists.json';
const artists = readJSON(artistCachePath, {}); // apple artistId -> { n: name, c: 'IN' | null }
const youtube = loadYouTubeCache(); // filled by scripts/youtube.mjs
const deezer = loadDeezerCache(); // filled by scripts/deezer.mjs

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ---------------------------------------------------------------- country charts (Apple)
const charts = {}; // cc -> tracks[]
// Countries with an Apple Music storefront. The feed answers 5xx for anything else, and is
// flaky for the rest, so we use a fixed list and give failures a second pass at the end.
const STOREFRONTS = `AE AG AI AL AM AO AR AT AU AZ BA BB BE BF BG BH BJ BM BO BR BS BT BW BY BZ CA CD CG CH CI CL CM CN CO CR
  CV CY CZ DE DK DM DO DZ EC EE EG ES FI FJ FM FR GA GB GD GE GH GM GR GT GW GY HK HN HR HU ID IE IL IN IQ IS IT JM JO JP
  KE KG KH KN KR KW KY KZ LA LB LC LK LR LT LU LV LY MA MD ME MG MK ML MM MN MO MR MS MT MU MV MW MX MY MZ NA NE NG NI NL
  NO NP NZ OM PA PE PG PH PK PL PT PY QA RO RS RU RW SA SB SC SE SG SI SK SL SN SR ST SV SZ TC TD TH TJ TM TN TO TR TT TW TZ UA
  UG US UY UZ VC VE VG VN VU XK YE ZA ZM ZW`.split(/\s+/).filter((cc) => countries[cc]);
async function fetchChart(cc) {
  const res = await fetchRetry(`https://rss.marketingtools.apple.com/api/v2/${cc.toLowerCase()}/music/most-played/100/songs.json`, { tries: 1, timeout: 12000 });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const feed = (await res.json()).feed;
  if (!feed?.results?.length) throw new Error('empty feed');
  charts[cc] = feed.results.map((r) => {
    const genres = (r.genres || []).map((g) => g.name).filter((g) => g && g !== 'Music');
    return {
      id: r.id, title: r.name, artist: r.artistName, artistId: r.artistId || null,
      genre: genres[0] || null, genres, released: r.releaseDate || null,
      art: r.artworkUrl100 || null, url: r.url, preview: null,
      _artistSlug: r.artistUrl?.match(/\/artist\/([^/]+)\/\d+/)?.[1] || null,
    };
  });
}
let todo = only || STOREFRONTS;
console.log(`Apple Music charts: ${todo.length} storefronts`);
for (let pass = 1; pass <= 6 && todo.length; pass++) {
  const failed = [];
  await pool(todo, 5, async (cc) => { try { await fetchChart(cc); } catch { failed.push(cc); } });
  if (failed.length) console.log(`  pass ${pass}: ${failed.length} failed${pass < 6 ? ', retrying' : ': ' + failed.join(' ')}`);
  todo = failed;
  if (todo.length) await sleep(5000);
}
// ---------------------------------------------------------------- countries Apple does not cover
// YouTube's weekly country charts, as republished by kworb.net: top 20, usually a few weeks old.
const chartMeta = {}; // cc -> { source, date } when not from Apple
const YT_ONLY = ['BD', 'BN', 'ET', 'PR', 'RE'];
for (const cc of (only ? YT_ONLY.filter((c) => only.includes(c)) : YT_ONLY)) {
  if (charts[cc] || !countries[cc]) continue;
  try {
    const res = await fetchRetry(`https://kworb.net/youtube/insights/${cc.toLowerCase()}.html`, { tries: 2, timeout: 20000 });
    if (!res.ok) continue;
    const html = await res.text();
    const rows = [...html.matchAll(/<td class="text mp"><div>([\s\S]*?)<\/div><\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').trim());
    const tracks = rows.map((r) => { const i = r.indexOf(' - '); return i < 0 ? null : { artist: r.slice(0, i), title: r.slice(i + 3) }; }).filter(Boolean)
      .map((t) => ({ id: null, title: t.title, artist: t.artist, artistId: null, genre: null, genres: [], released: null, art: null, url: null, preview: null, _artistSlug: null }));
    if (!tracks.length) continue;
    charts[cc] = tracks;
    chartMeta[cc] = { source: `YouTube weekly chart (via kworb.net) – top ${tracks.length}`, date: html.match(/Week ending (\d{4})\/(\d\d)\/(\d\d)/)?.slice(1).join('-') || today };
  } catch (e) { console.warn(`  ${cc} (YouTube): ${e.message}`); }
}
// Cuba: Pista Cubana's weekly Top 100 of what Cuban radio and television play.
if (!charts.CU && countries.CU && (!only || only.includes('CU'))) {
  try {
    const res = await fetchRetry('https://www.pistacubana.com/lista/top100/posicion', { tries: 2, timeout: 30000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = new TextDecoder('iso-8859-1').decode(await res.arrayBuffer());
    const dec = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#0?39;|&#x27;|&acute;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
    const tracks = html.split('<!-- itemlista oficial-->').slice(1).map((b) => ({
      rank: +b.match(/class="event_day"[^>]*>(\d+)</)?.[1],
      title: dec(b.match(/<a href="cancion\/\d+\/[^"]*"[^>]*>([\s\S]*?)<\/a>/)?.[1] || ''),
      artist: [...b.matchAll(/<a href="artista\/\d+\/[^"]*"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => dec(m[1])).join(', '),
    })).filter((t) => t.rank && t.title && t.artist).sort((a, b) => a.rank - b.rank)
      .map((t) => ({ id: null, title: t.title.replace(/\s*\(IA\)\s*$/i, ''), artist: t.artist, artistId: null, genre: null, genres: [], released: null, art: null, url: null, preview: null, _artistSlug: null,
        ...(/\(IA\)\s*$/i.test(t.title) ? { ai: 'source' } : {}) })); // the list itself labels AI-made songs "(IA)"
    if (tracks.length >= 20) {
      charts.CU = tracks;
      const d = html.replace(/<[^>]+>/g, ' ').match(/FECHA OFICIAL:\s*(\d+)\/([A-Za-z]+)\/(\d{4})/);
      const parsed = d ? new Date(`${d[1]} ${d[2]} ${d[3]} UTC`) : null;
      chartMeta.CU = { source: `Pista Cubana – radio and TV top ${tracks.length}`, date: parsed && !isNaN(parsed) ? parsed.toISOString().slice(0, 10) : today };
    }
  } catch (e) { console.warn(`  CU (Pista Cubana): ${e.message}`); }
}
const got = Object.keys(charts).sort();
console.log(`  got ${got.length} country charts`);
if (!got.length) { console.error('No charts fetched; leaving existing data untouched.'); process.exit(1); }

// ---------------------------------------------------------------- genre + preview (iTunes lookup)
// Reuse what we already know from this month's and last month's files; look up only new tracks.
const prevMonth = (m) => { const d = new Date(m + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };
const itunesPace = pacer(3200); // the lookup API allows roughly 20 calls a minute
let itunesBlocked = false, lookups = 0;
for (const cc of got) {
  const known = new Map();
  for (const m of [prevMonth(month), month]) {
    for (const t of readJSON(`${DATA}charts/${cc}/${m}.json`, { tracks: [] }).tracks) if (t.preview) known.set(t.id, t);
  }
  const fresh = [];
  for (const t of charts[cc]) {
    if (!t.id) continue; // not from Apple: nothing to look up
    const k = known.get(t.id);
    if (k) { t.preview = k.preview; t.genre = k.genre || t.genre; } else fresh.push(t);
  }
  if (!fresh.length || itunesBlocked) continue;
  await itunesPace();
  try {
    const res = await fetchRetry(`https://itunes.apple.com/lookup?id=${fresh.map((t) => t.id).join(',')}&country=${cc.toLowerCase()}`, { tries: 3 });
    if (!res.ok) { console.warn(`  iTunes lookup HTTP ${res.status}; skipping the rest this run`); itunesBlocked = true; continue; }
    lookups++;
    const byId = new Map((await res.json()).results.map((r) => [String(r.trackId), r]));
    for (const t of fresh) {
      const r = byId.get(String(t.id));
      if (!r) continue;
      t.preview = r.previewUrl || null;
      if (r.primaryGenreName && r.primaryGenreName !== 'Music') {
        t.genre = r.primaryGenreName;
        if (!t.genres.includes(t.genre)) t.genres.unshift(t.genre);
      }
    }
  } catch (e) { console.warn(`  iTunes lookup ${cc}: ${e.message}`); }
}
console.log(`iTunes lookups: ${lookups}`);

// ---------------------------------------------------------------- write country charts
// Called twice: once as soon as the charts are in (so a slow MusicBrainz never holds
// the data back), and again at the end with whatever artist origins were learned.
let lookup = new Map(); // "artist|title" -> track, for matching city charts
const aiList = loadAI();
function writeCharts() {
  lookup = new Map();
  for (const cc of got) {
    const tracks = charts[cc].map(({ _artistSlug, ...t }) => {
      t.origin = artists[t.artistId]?.c || null;
      Object.assign(t, guessLanguage(t, cc, countries));
      return applyAI(applyDeezer(applyYouTube(t, youtube), deezer), aiList, artists);
    });
    for (const t of tracks) { const k = norm(t.artist) + '|' + norm(t.title); if (!lookup.has(k)) lookup.set(k, t); lookup.set(cc + ':' + k, t); }
    writeJSON(`${DATA}charts/${cc}/${month}.json`, { country: cc, month, date: chartMeta[cc]?.date || today, source: chartMeta[cc]?.source || 'Apple Music – most played', tracks });
  }
}
writeCharts();

// ---------------------------------------------------------------- city charts (Shazam)
const cityRows = []; // { cc, slug, rows: [[artist, title]] }
function writeCities() {
  for (const { cc, slug, rows } of cityRows) {
    const tracks = rows.map(([artist, title]) => {
      const k = norm(artist) + '|' + norm(title);
      const hit = lookup.get(cc + ':' + k) || lookup.get(k);
      return hit ? { ...hit, title, artist } : applyDeezer(applyYouTube({ id: null, title, artist }, youtube), deezer);
    });
    writeJSON(`${DATA}cities/${cc}/${slug}/${month}.json`, { country: cc, city: slug, month, date: today, source: 'Shazam – city top 50', tracks });
  }
}
if (!process.env.SKIP_CITIES) {
  const jobs = [];
  for (const [cc, c] of Object.entries(locations)) {
    if (only && !only.includes(cc)) continue;
    for (const city of c.cities) jobs.push({ cc, country: c.slug, city });
  }
  console.log(`Shazam city charts: ${jobs.length}`);
  const pace = pacer(400);
  await pool(jobs, 2, async ({ cc, country, city }) => {
    await pace();
    try {
      const res = await fetchRetry(`https://www.shazam.com/services/charts/csv/top-50/${country}/${city.shazam}`, { tries: 3 });
      if (!res.ok) return;
      const rows = [];
      for (const line of (await res.text()).split(/\r?\n/)) {
        const m = line.match(/^\d+,"(.*?)","(.*)"$/); // titles may contain unescaped quotes
        if (m) rows.push([m[1], m[2]]);
      }
      if (rows.length) cityRows.push({ cc, slug: city.slug, rows });
    } catch (e) { console.warn(`  ${cc}/${city.slug}: ${e.message}`); }
  });
  writeCities();
  console.log(`  wrote ${cityRows.length}`);
}

// ---------------------------------------------------------------- index of what exists
function writeIndex() {
const months = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}-\d\d\.json$/.test(f)).map((f) => f.slice(0, 7)).sort() : []);
const dirs = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : []);
const index = { updated: now.toISOString(), countries: {}, cities: {} };
for (const cc of dirs(DATA + 'charts')) index.countries[cc] = months(`${DATA}charts/${cc}`);
for (const cc of dirs(DATA + 'cities')) {
  index.cities[cc] = {};
  for (const slug of dirs(`${DATA}cities/${cc}`)) index.cities[cc][slug] = months(`${DATA}cities/${cc}/${slug}`);
}
writeJSON(DATA + 'index.json', index);
}
writeIndex();
buildRegions(month);
indexRegions();
console.log(`Charts written for ${got.length} countries, month ${month}`);

// ---------------------------------------------------------------- artist origin (MusicBrainz)
const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** The feed credits "A, B & C" but artistId/artistUrl belong to the first artist; recover that artist's name. */
function primaryArtistName(t) {
  const parts = t.artist.split(/\s*(?:,|&| x | feat\.? | with )\s*/i).filter(Boolean);
  if (!t._artistSlug) return parts[0] || t.artist;
  if (slugify(t.artist) === t._artistSlug) return t.artist;
  for (let n = parts.length; n >= 1; n--) { // "Simon & Garfunkel" style names: try longer prefixes first
    const prefix = t.artist.split(/(?=\s*(?:,|&| x | feat\.? | with )\s*)/i).slice(0, n).join('');
    if (slugify(prefix) === t._artistSlug) return prefix.trim();
  }
  return parts[0] || t.artist;
}
const wanted = new Map(); // artistId -> { name, weight }
for (const cc of got) for (const t of charts[cc]) {
  if (!t.artistId || artists[t.artistId]) continue;
  const w = wanted.get(t.artistId) || { name: primaryArtistName(t), weight: 0 };
  w.weight++; wanted.set(t.artistId, w);
}
const queue = [...wanted].sort((a, b) => b[1].weight - a[1].weight).slice(0, mbBudget);
console.log(`MusicBrainz: ${wanted.size} unknown artists, looking up ${queue.length}`);
const mbPace = pacer(1100);
let mbDone = 0;
for (const [id, { name }] of queue) {
  await mbPace();
  try {
    const q = encodeURIComponent(`artist:"${name.replace(/["\\]/g, ' ')}"`);
    const res = await fetchRetry(`https://musicbrainz.org/ws/2/artist?query=${q}&fmt=json&limit=3`, { tries: 2, timeout: 15000 });
    if (!res.ok) continue;
    const hit = (await res.json()).artists?.find((a) => a.score >= 90 && norm(a.name) === norm(name)) || null;
    artists[id] = { n: name, c: hit?.country || null };
    if (++mbDone % 100 === 0) { console.log(`  ${mbDone}/${queue.length}`); writeJSON(artistCachePath, artists); }
  } catch (e) { console.warn(`  MusicBrainz ${name}: ${e.message}`); await sleep(5000); }
}
writeJSON(artistCachePath, artists);

writeCharts();
writeCities();
buildRegions(month);
indexRegions();

const withOrigin = got.flatMap((cc) => charts[cc]).filter((t) => artists[t.artistId]?.c).length;
console.log(`Done: ${got.length} countries, month ${month}, artist origin known for ${Math.round((100 * withOrigin) / (got.length * 100))}% of entries`);
