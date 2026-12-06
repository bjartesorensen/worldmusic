// One-off import of old charts into site/data/history. Run once (or again when a source
// publishes a newer edition); the weekly collector never touches these files.
//
// Every weekly or daily chart of a month is folded into one monthly top 100: a song gets
// 101 - rank points for each chart it is on. Where a country has several sources for the
// same month, the first in PRIORITY wins. Sources and where to download them are listed in
// scripts/history/README.md; pass the folder that holds them as SRC.
//
//   SRC=/path/to/downloads node scripts/history/import.mjs
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { guessLanguage } from '../language.mjs';
import { regionSlug } from '../regions.mjs';

const root = new URL('../..', import.meta.url).pathname;
const SRC = (process.env.SRC || '').replace(/\/?$/, '/');
const OUT = root + 'site/data/history/';
const readJSON = (p) => JSON.parse(readFileSync(p, 'utf8'));
const { countries } = readJSON(root + 'site/data/countries.json');

export const SOURCES = {
  bb: { name: 'Billboard Hot 100', every: 'weekly' },
  occ: { name: 'Official Singles Chart', every: 'weekly' },
  oricon: { name: 'Oricon Singles Chart', every: 'weekly' },
  bbjp: { name: 'Billboard Japan Hot 100', every: 'weekly' },
  bbca: { name: 'Billboard Canadian Hot 100', every: 'weekly' },
  yt: { name: 'YouTube Charts top songs', every: 'weekly' },
  sp: { name: 'Spotify top 200', every: 'daily' },
  bbde: { name: 'Billboard Germany Songs (top 10)', every: 'weekly' },
  bbfr: { name: 'Billboard France Digital Song Sales (top 10)', every: 'weekly' },
  no1: { name: 'Number-one singles', every: 'weekly' },
};
const PRIORITY = ['bb', 'occ', 'oricon', 'bbjp', 'bbca', 'yt', 'sp', 'bbde', 'bbfr', 'no1'];

// ---------------------------------------------------------------- helpers
const clean = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
const lead = (artist) => clean(artist).split(/\s*(?:\||,|&|\/|;|\bfeat(?:uring)?\b\.?|\bft\b\.?|\bwith\b|\bx\b|\band\b|\bvs\b\.?|\+)\s*/)[0];
const words = (s) => s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Same song across sources: lead artist + title without brackets, "feat." and version suffixes. */
export const songKey = (title, artist) => {
  const t = words(clean(title).replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\s-\s.*(remaster|version|edit|mix|live|mono|stereo|single|feat).*$/, ' ').replace(/\b(feat(uring)?|ft)\b\.?.*$/, ' '));
  return `${words(lead(artist))}|${t || words(clean(title))}`;
};
const artistKey = (name) => words(lead(name));
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s(\[/"-]'?)(\p{L})/gu, (m, a, b) => a + b.toUpperCase()).replace(/\bFt\b/g, 'ft.');

function parseCSVLine(line, sep = ',') {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"' && cur === '') q = true;
    else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}
async function* rows(path, sep = ',') {
  let stream = createReadStream(path);
  if (path.endsWith('.gz')) stream = stream.pipe(createGunzip());
  let header = null, pending = '';
  for await (const raw of createInterface({ input: stream, crlfDelay: Infinity })) {
    const line = pending ? pending + '\n' + raw : raw;
    if (sep === ',' && (line.split('"').length - 1) % 2) { pending = line; continue; } // quoted field spans lines
    pending = '';
    const cells = sep === '\t' ? line.split('\t') : parseCSVLine(line, sep);
    if (!header) { header = cells; continue; }
    yield Object.fromEntries(header.map((k, i) => [k, cells[i] ?? '']));
  }
}

// ---------------------------------------------------------------- accumulate
// monthly[cc][month][src] = { date, n, songs: Map(key -> { pts, best, title, artist, yt, sp, released }) }
const monthly = {};
const firstSeen = {}; // src -> key -> first chart date (a stand-in for the release date on official charts)
const ytByKey = new Map(), spByKey = new Map(), releasedByKey = new Map();
const vote = (map, key, id) => { if (!id) return; const m = map.get(key) || map.set(key, new Map()).get(key); m.set(id, (m.get(id) || 0) + 1); };
const winner = (map, key) => { const m = map.get(key); return m ? [...m].sort((a, b) => b[1] - a[1])[0][0] : null; };

function add(cc, src, date, rank, title, artist, extra = {}) {
  if (!countries[cc] || !title || !artist || !(rank >= 1)) return;
  const key = songKey(title, artist);
  if (SOURCES[src].every === 'weekly' && src !== 'yt') { const f = (firstSeen[src] ??= {}); if (!f[key] || date < f[key]) f[key] = date; }
  if (rank > 100) return;
  const month = date.slice(0, 7);
  const slot = (((monthly[cc] ??= {})[month] ??= {})[src] ??= { date, dates: new Set(), songs: new Map() });
  if (date > slot.date) slot.date = date;
  slot.dates.add(date);
  const s = slot.songs.get(key) || slot.songs.set(key, { pts: 0, best: 999, title, artist, seen: new Set() }).get(key);
  if (s.seen.has(date)) return; // a second version of the same song lower in the same chart
  s.seen.add(date);
  s.pts += 101 - rank;
  if (rank < s.best) { s.best = rank; s.title = title; s.artist = artist; Object.assign(s, extra); }
}

async function importYouTube() {
  for (const f of readdirSync(SRC + 'zen').filter((x) => x.startsWith('youtube_top100_positions')).sort()) {
    for await (const r of rows(SRC + 'zen/' + f)) {
      if (r.cc === 'global') continue;
      const artist = r.artists.split(' | ').join(', ');
      const key = songKey(r.title, artist);
      vote(ytByKey, key, r.key);
      if (r.release_date && (!releasedByKey.get(key) || r.release_date < releasedByKey.get(key))) releasedByKey.set(key, r.release_date);
      add(r.cc.toUpperCase(), 'yt', r.week_end, +r.rank, r.title, artist, { yt: r.key });
    }
    console.log('  ' + f);
  }
}
async function importSpotifyIds() { // the 2018-2026 Spotify samples: only used to learn track ids and release dates
  for (const f of readdirSync(SRC + 'zen').filter((x) => x.startsWith('spotify_top200_positions')).sort()) {
    for await (const r of rows(SRC + 'zen/' + f)) vote(spByKey, songKey(r.title, r.artists.split(' | ').join(', ')), r.track_id);
  }
}
async function importSpotifyDaily() {
  for (const f of readdirSync(SRC + 'mgd').sort()) {
    const cc = f.match(/regional_(\w+)\.csv$/)?.[1];
    if (!cc || cc === 'global') continue;
    for await (const r of rows(SRC + 'mgd/' + f, '\t')) {
      const rank = +r.Position;
      if (rank <= 100) vote(spByKey, songKey(r.Track, r.Artist), r.ID);
      add(cc.toUpperCase(), 'sp', r.Date, rank, r.Track, r.Artist, { sp: r.ID });
    }
    console.log('  ' + f);
  }
}
function importHot100() {
  for (const week of readJSON(SRC + 'gh/hot100_all.json')) for (const t of week.data) add('US', 'bb', week.date, t.this_week, t.song, t.artist);
}
function importBillboardFolder(folder, cc, src) {
  const dir = `${SRC}gh/billibdata/data/${folder}/`;
  for (const f of readdirSync(dir).sort()) {
    const doc = readJSON(dir + f);
    for (const t of doc.tracks || []) add(cc, src, doc.chart_date, +t.rank, t.title, t.artist);
  }
}
async function importOricon() {
  for await (const r of rows(SRC + 'histdata/oricon.csv')) add('JP', 'oricon', r.chart_date, +r.rank, r.title, r.artist);
}
// Wikipedia's lists of number-one singles: one song per week, so a month is a handful of songs.
// Entries are either one per week or one per run at the top ("weeks" given, or until the next entry).
const no1Charts = {}; // cc -> name of the national chart the number ones come from
function importNumberOnes() {
  const dir = SRC + 'no1/out/';
  if (!existsSync(dir)) return 0;
  const day = 864e5, iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => /^[A-Z]{2}\.json$/.test(x))) {
    const { country, chart, entries } = readJSON(dir + f);
    no1Charts[country] = chart;
    entries.forEach((e, i) => {
      const start = Date.parse(e.date + 'T00:00:00Z'), next = entries[i + 1] ? Date.parse(entries[i + 1].date + 'T00:00:00Z') : start + 7 * day;
      if (Number.isNaN(start) || !e.title || !e.artist) return;
      const end = e.weeks ? start + e.weeks * 7 * day : Math.min(next, start + 10 * 7 * day); // an unexplained gap is not filled
      for (let t = start; t < Math.max(end, start + day); t += 7 * day) add(country, 'no1', iso(t), 1, e.title, e.artist);
    });
    n++;
  }
  return n;
}
// The spreadsheet lacks each week's number one. It is recovered from the following week
// ("last week: 1"); the few Christmas weeks where that fails are listed by hand.
const UK_NO1 = {
  19921204: ['I Will Always Love You', 'Whitney Houston'], 19921211: ['I Will Always Love You', 'Whitney Houston'],
  19921218: ['I Will Always Love You', 'Whitney Houston'], 19921225: ['I Will Always Love You', 'Whitney Houston'],
  19930101: ['I Will Always Love You', 'Whitney Houston'], 19981225: ['Goodbye', 'Spice Girls'],
  20091225: ['Killing In The Name', 'Rage Against The Machine'], 20210101: ['Last Christmas', 'Wham!'],
  20211231: ['Merry Christmas', 'Ed Sheeran & Elton John'], 20221230: ['Last Christmas', 'Wham!'],
};
async function importUK() {
  const weeks = new Map();
  for await (const r of rows(SRC + 'histdata/uk_all.csv')) {
    const cells = Object.values(r); // sheet, song, artist, position, last week, ...
    if (cells[1] === 'Song') continue;
    const w = cells[0].replace('Week ', '');
    const title = (cells[4] === 'LW:New' ? cells[1].replace(/^New/, '') : cells[1]).replace(/\s*\{[^}]*\}\s*$/, '');
    (weeks.get(w) || weeks.set(w, []).get(w)).push({ title: titleCase(title), artist: titleCase(cells[2]), rank: +cells[3], lw: cells[4] });
  }
  const ws = [...weeks.keys()].sort(), no1 = {};
  for (let i = ws.length - 2; i >= 0; i--) {
    const fell = weeks.get(ws[i + 1]).find((t) => t.lw === 'LW:1');
    no1[ws[i]] = UK_NO1[ws[i]] ? { title: UK_NO1[ws[i]][0], artist: UK_NO1[ws[i]][1] } : fell || no1[ws[i + 1]];
  }
  for (const w of ws) {
    if (w >= '20250801') continue; // the last, incomplete month is left to the next source
    const date = `${w.slice(0, 4)}-${w.slice(4, 6)}-${w.slice(6)}`;
    if (no1[w]) add('GB', 'occ', date, 1, no1[w].title, no1[w].artist);
    for (const t of weeks.get(w)) add('GB', 'occ', date, t.rank, t.title, t.artist);
  }
}

// ---------------------------------------------------------------- origins
function loadHomes() {
  const artists = new Map(); // artist name key -> country votes
  const songs = new Map();   // youtube key -> country
  return (async () => {
    for await (const r of rows(SRC + 'zen/song_home.csv.gz')) {
      if (r.home_song) songs.set(r.key, r.home_song.toUpperCase());
      if (r.home_artist && r.lead && r.home_source !== 'chart') vote(artists, artistKey(r.lead), r.home_artist.toUpperCase());
    }
    const cache = root + 'cache/artists.json';
    if (existsSync(cache)) for (const a of Object.values(readJSON(cache))) if (a.c && a.n) vote(artists, artistKey(a.n), a.c);
    const looked = root + 'cache/artists-history.json'; // answers from scripts/history/origins.mjs
    if (existsSync(looked)) for (const [k, cc] of Object.entries(readJSON(looked))) if (cc && !artists.has(k)) vote(artists, k, cc);
    return { artists, songs };
  })();
}

// ---------------------------------------------------------------- write
function yearFiles(dir, charts, describe) { // charts: month -> { src, date, n, tracks, counts? }
  const byYear = {};
  for (const [month, c] of Object.entries(charts)) (byYear[month.slice(0, 4)] ??= {})[month.slice(5)] = c;
  mkdirSync(dir, { recursive: true });
  for (const [year, months] of Object.entries(byYear)) {
    const songs = [], at = new Map(), out = {};
    for (const mm of Object.keys(months).sort()) {
      const c = months[mm];
      const r = c.tracks.map((t) => {
        const k = `${t.title}|${t.artist}`;
        if (!at.has(k)) {
          const row = [t.title, t.artist, t.yt || 0, t.sp || 0, t.origin || 0, t.lang || 0, t.langSrc === 'origin' ? 1 : 0, t.released || 0];
          while (row.length > 2 && !row[row.length - 1]) row.pop();
          at.set(k, songs.push(row) - 1);
        }
        return at.get(k);
      });
      out[mm] = { s: c.src, d: c.date, n: c.n, r, ...(c.counts ? { in: c.counts } : {}) };
    }
    writeFileSync(`${dir}/${year}.json`, JSON.stringify({ ...describe, year: +year, fields: ['title', 'artist', 'yt', 'sp', 'origin', 'lang', 'langFromOrigin', 'released'], songs, months: out }));
  }
  return Object.keys(byYear).length;
}
const ranges = (months) => { // sorted months -> [[from, to], ...] of unbroken runs
  const num = (m) => +m.slice(0, 4) * 12 + +m.slice(5), out = [];
  for (const m of months) { const last = out[out.length - 1]; if (last && num(m) - num(last[1]) === 1) last[1] = m; else out.push([m, m]); }
  return out;
};

async function main() {
  if (!SRC || !existsSync(SRC)) throw new Error('Set SRC to the folder with the downloaded sources (see scripts/history/README.md)');
  console.log('Reading sources…');
  importHot100(); console.log('  Billboard Hot 100');
  await importUK(); console.log('  UK Official Singles Chart');
  await importOricon(); console.log('  Oricon');
  importBillboardFolder('japan-hot-100', 'JP', 'bbjp');
  importBillboardFolder('canadian-hot-100', 'CA', 'bbca');
  importBillboardFolder('germany-songs', 'DE', 'bbde');
  importBillboardFolder('france-digital-song-sales', 'FR', 'bbfr');
  console.log('  Billboard Japan, Canada, Germany, France');
  console.log(`  Number-one lists for ${importNumberOnes()} countries`);
  await importYouTube();
  await importSpotifyIds();
  await importSpotifyDaily();
  const homes = await loadHomes();

  // The month the live site started collecting: history must not shadow it.
  const live = readJSON(root + 'site/data/index.json').countries;
  const chosen = {}; // cc -> month -> chart
  let unknownOrigin = 0, total = 0, withYT = 0;
  for (const [cc, months] of Object.entries(monthly)) {
    for (const [month, bySrc] of Object.entries(months)) {
      if (live[cc]?.includes(month)) continue;
      const src = PRIORITY.find((s) => bySrc[s]);
      const slot = bySrc[src];
      const tracks = [...slot.songs.entries()].sort((a, b) => b[1].pts - a[1].pts || a[1].best - b[1].best).slice(0, 100).map(([key, s]) => {
        const t = { key, title: s.title, artist: s.artist, yt: s.yt || winner(ytByKey, key), sp: s.sp || winner(spByKey, key) };
        t.origin = (t.yt && homes.songs.get(t.yt)) || winner(homes.artists, artistKey(s.artist));
        t.released = releasedByKey.get(key) || firstSeen[src]?.[key] || null;
        if (t.released && t.released > slot.date) t.released = null; // a re-upload dated after the chart says nothing
        Object.assign(t, guessLanguage(t, cc, countries));
        total++; if (!t.origin) unknownOrigin++; if (t.yt) withYT++;
        return t;
      });
      (chosen[cc] ??= {})[month] = { src, date: slot.date, n: slot.dates.size, tracks };
    }
  }

  rmSync(OUT, { recursive: true, force: true });
  const index = { sources: SOURCES, no1: {}, charts: {}, regions: {} };
  let files = 0;
  for (const cc of Object.keys(chosen).sort()) {
    files += yearFiles(`${OUT}charts/${cc}`, chosen[cc], { country: cc });
    index.charts[cc] = ranges(Object.keys(chosen[cc]).sort());
    if (Object.values(chosen[cc]).some((c) => c.src === 'no1')) index.no1[cc] = no1Charts[cc];
  }

  // Region charts: the same scoring as scripts/regions.mjs, for every month with at least two countries.
  const regionCharts = {};
  const allMonths = [...new Set(Object.values(chosen).flatMap((m) => Object.keys(m)))].sort();
  for (const month of allMonths) {
    const groups = new Map();
    const put = (name, cc) => { const slug = regionSlug(name); (groups.get(slug) || groups.set(slug, { name, ccs: [] }).get(slug)).ccs.push(cc); };
    for (const cc of Object.keys(chosen)) {
      if (!chosen[cc][month]) continue;
      put('World', cc); put(countries[cc].region, cc);
      if (countries[cc].subregion !== countries[cc].region) put(countries[cc].subregion, cc);
    }
    for (const [slug, { name, ccs }] of groups) {
      if (ccs.length < 2) continue;
      const songs = new Map();
      for (const cc of ccs) chosen[cc][month].tracks.forEach((t, i) => {
        const s = songs.get(t.key) || songs.set(t.key, { score: 0, n: 0, best: 999, track: t }).get(t.key);
        s.score += 100 - i; s.n++;
        if (i < s.best) { s.best = i; s.track = t; }
      });
      const top = [...songs.values()].sort((a, b) => b.score - a.score || a.best - b.best).slice(0, 100);
      ((regionCharts[slug] ??= { name, months: {} }).months)[month] = {
        src: 'combined', date: ccs.map((cc) => chosen[cc][month].date).sort().pop(), n: ccs.length,
        tracks: top.map((s) => s.track), counts: top.map((s) => s.n),
      };
    }
  }
  for (const slug of Object.keys(regionCharts).sort()) {
    files += yearFiles(`${OUT}regions/${slug}`, regionCharts[slug].months, { region: slug, name: regionCharts[slug].name });
    index.regions[slug] = ranges(Object.keys(regionCharts[slug].months).sort());
  }
  writeFileSync(OUT + 'index.json', JSON.stringify(index));
  console.log(`Wrote ${files} year files for ${Object.keys(chosen).length} countries and ${Object.keys(regionCharts).length} regions, ${allMonths[0]} to ${allMonths[allMonths.length - 1]}`);
  console.log(`${total} chart entries: ${Math.round(100 * withYT / total)}% with a video, ${Math.round(100 * (total - unknownOrigin) / total)}% with a known artist origin`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
