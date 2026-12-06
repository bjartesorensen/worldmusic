# Old charts

`import.mjs` turns published chart archives into `site/data/history` – one small file per
country and year, holding a top 100 for every month. It is a one-off: run it again only when
a source publishes a newer edition. The weekly collector never touches these files.

Every weekly (or daily) chart of a month is folded into one monthly chart: a song scores
101 − rank for each chart it is on. Where a country has several sources for the same month the
first one in this table wins.

| Source | Countries | Period | Folder under `SRC` | Download |
| --- | --- | --- | --- | --- |
| Billboard Hot 100 | US | 1958-08 → | `gh/hot100_all.json` | `https://raw.githubusercontent.com/mhollingshead/billboard-hot-100/main/all.json` |
| Official Singles Chart | GB | 1952-11 → 2025-07 | `histdata/uk_all.csv` | `https://github.com/JackDanHollister/UkTop100Scrape` (xlsx, one sheet per week, flattened to CSV with the sheet name as first column) |
| Oricon Singles Chart | JP | 1968 → 2008 | `histdata/oricon.csv` | `https://raw.githubusercontent.com/sichengchen/oricon/main/public/data/oricon_singles.csv` |
| Billboard Japan / Canada / Germany / France | JP, CA, DE, FR | 2007 → | `gh/billibdata/` | `https://github.com/adjorno/billibdata` |
| YouTube Charts weekly top 100 | 43 countries | 2018-05 → 2026-10 | `zen/` | Zenodo record 23645386 (Artıktay 2026, CC BY 4.0): `youtube_top100_positions_YYYY.csv.gz`, `spotify_top200_positions_YYYY.csv.gz`, `song_home.csv.gz` |
| Number-one singles | 35 countries | 1940 → 2017 | `no1/out/CC.json` | English Wikipedia's yearly "List of number-one hits/singles" pages, parsed to `{ country, chart, entries: [{ date, weeks, title, artist }] }` (CC BY-SA) |
| Spotify daily top 200 | 68 countries | 2017-01 → 2022-03 | `mgd/` | Zenodo record 8086643 (MGD+, CC BY 4.0): `charts/regional/*.csv` from `MGDplus.zip` |

```bash
SRC=/path/to/downloads node --max-old-space-size=12000 scripts/history/import.mjs
```

The YouTube data also supplies video ids, release dates and each song's home country; they are
matched onto the other sources by artist and title. Songs without a video get one from
`scripts/youtube.mjs` (`HISTORY=1`), a few thousand per weekly run, most-charted first.

The chart rankings themselves belong to their publishers (Billboard, Official Charts Company,
Oricon, YouTube, Spotify); the site shows them as historical facts with credit and links out
for listening.
