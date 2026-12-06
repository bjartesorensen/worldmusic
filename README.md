# World Music

A world map of what each country is listening to. Click a country to see its current
top 100 songs, filter them, drill into cities, and rewind month by month.

Live at https://bikini-similar.bnr.la/worldmusic/ – deployment is described in [deploy/README.md](deploy/README.md).

## What it does

- **Globe** – drag to turn, scroll or pinch to zoom; every country with a chart is highlighted; click it (or use the search box).
- **Top 100 per country** – from Apple Music's public "most played" feed.
- **Regions** – a Global chart plus continents and sub-regions, each combined from its countries' charts
  (every country counts the same); drill down World → Europe → Northern Europe → Norway.
- **Cities** – where Shazam publishes a city chart (175 cities, e.g. Mumbai / Delhi / Bengaluru
  for India), dots appear on the map and you can click into the city's top 50.
- **Filters** – genre, language, where the artist is from (this country / this region / this continent),
  and "new music only" (released in the 52 weeks before the chart date).
- **Listen** – pick a streaming service in the settings (Apple Music, Spotify, YouTube Music, YouTube,
  Deezer, Tidal, Amazon Music, SoundCloud); "Open" sends a song there. With YouTube Music or YouTube
  selected, ▶ and "Play all" play whole songs on the page through an embedded YouTube player, top to
  bottom, skipping videos that may not be embedded. With Apple Music or Deezer, ▶ opens that service's own
  embedded player (sign in inside it for whole songs; ⏭ moves on). With other services ▶ plays a free 30-second preview.
- **Random** – the 🎲 button plays a random song from a random country and keeps hopping, respecting the filters.
- **Rewind** – step back by month or year, or click the month to pick any month back to 1952.
  From December 2026 the site keeps its own monthly snapshots; earlier months come from published
  chart archives (United Kingdom from 1952, United States from 1958, Japan from 1968, about 70
  countries from 2017) – see `scripts/history/README.md`.

## Data sources (all free, no API keys)

| What | Source |
| --- | --- |
| Country top 100 | Apple Music RSS feed (`rss.marketingtools.apple.com`) |
| Countries without Apple Music | YouTube weekly charts via kworb.net (top 20); Cuba: Pista Cubana radio/TV top 100 |
| Charts before December 2026 | Published archives, imported once – see `scripts/history/README.md` |
| AI-generated music | Community lists: Soul Over AI, CennoxX/spotify-ai-blocker (`scripts/ai.mjs`) |
| Genre, 30 s preview | iTunes lookup API |
| Artist's home country | MusicBrainz |
| City top 50 | Shazam chart CSVs |
| Deezer track per song | Deezer public search API (`scripts/deezer.mjs`) |
| YouTube video per song | YouTube Music search (unofficial, `scripts/youtube.mjs`; may break) |
| Map, country facts | Natural Earth via `world-atlas`, `world-countries` |

Language is an **estimate**: no free source says what language a song is in, so
`scripts/language.mjs` infers it from the genre label, the writing system of the title, and the
artist's home country. Artist origin is matched by name in MusicBrainz and is filled in
gradually (lookups are limited to one per second), so some songs have no origin yet.

## Layout

```
site/                 the website – static files, no build step
  index.html, css/, js/app.js
  vendor/             d3, topojson, world map (copied from node_modules)
  data/               charts as JSON, written by the collector
    index.json        which months exist for each country / city
    charts/CC/YYYY-MM.json
    cities/CC/city/YYYY-MM.json
scripts/collect.mjs   fetches the charts (run weekly by GitHub Actions)
scripts/regions.mjs   combines country charts into global / continent / sub-region charts
scripts/origins.mjs   finds each artist's home country (MusicBrainz, cached in cache/artists.json)
scripts/youtube.mjs   finds each song's YouTube video (cached in cache/youtube.json)
scripts/build-static.mjs  regenerates countries/cities reference data and vendor files
cache/artists.json    artist -> home country, so MusicBrainz is asked only once per artist
deploy/               how to put it on the VPS
```

## Working on it

```bash
npm run serve
```

then open http://localhost:8080. To refresh the data by hand (Node 22+, no dependencies needed):

```bash
ONLY=IN,NO npm run collect
```

`.github/workflows/collect.yml` runs the collector every Monday and on the 1st of each month and
commits the result. Each run rewrites the current month's files; past months are left alone,
which is what the rewind control reads.
