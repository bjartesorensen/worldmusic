/* World Music – map, chart panel, filters, rewind and player.
   Plain JavaScript, no build step. All data is static JSON under data/ (see scripts/collect.mjs). */
(async function () {
  'use strict';

  // ------------------------------------------------------------------ helpers
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...kids.filter((k) => k != null));
    return el;
  };
  const getJSON = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); };
  const flag = (cc) => (cc ? String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '');
  const monthName = (m, month = 'long') => new Date(m + '-15T00:00:00Z').toLocaleDateString('en', { month, year: 'numeric', timeZone: 'UTC' });
  const shiftMonth = (m, n) => { const d = new Date(m + '-15T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

  // ------------------------------------------------------------------ streaming services
  const q = (t) => encodeURIComponent(`${t.artist} ${t.title}`);
  const SERVICES = {
    apple: { name: 'Apple Music', url: (t) => t.url || `https://music.apple.com/search?term=${q(t)}` },
    spotify: { name: 'Spotify', url: (t) => (t.sp ? `https://open.spotify.com/track/${t.sp}` : `https://open.spotify.com/search/${q(t)}`) },
    ytmusic: { name: 'YouTube Music', url: (t) => (t.yt ? `https://music.youtube.com/watch?v=${t.yt}` : `https://music.youtube.com/search?q=${q(t)}`) },
    youtube: { name: 'YouTube', url: (t) => (t.yt ? `https://www.youtube.com/watch?v=${t.yt}` : `https://www.youtube.com/results?search_query=${q(t)}`) },
    deezer: { name: 'Deezer', url: (t) => (t.dz ? `https://www.deezer.com/track/${t.dz}` : `https://www.deezer.com/search/${q(t)}`) },
    tidal: { name: 'Tidal', url: (t) => `https://tidal.com/search?q=${q(t)}` },
    amazon: { name: 'Amazon Music', url: (t) => `https://music.amazon.com/search/${q(t)}` },
    soundcloud: { name: 'SoundCloud', url: (t) => `https://soundcloud.com/search?q=${q(t)}` },
  };
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
  let serviceChosen = !!SERVICES[store.get('wm.service')];
  let service = serviceChosen ? store.get('wm.service') : 'apple';

  // Languages that count as local beyond the official ones in the country list.
  const LOCAL_EXTRA = { IN: ['pan', 'tel', 'mal', 'kan', 'ben', 'mar', 'guj', 'bho', 'urd'], PK: ['pan'], HK: ['yue'], NO: ['nor'] };

  // ------------------------------------------------------------------ data
  let meta, locations, index, world, worldLo;
  try {
    [meta, locations, index, world, worldLo] = await Promise.all([
      getJSON('data/countries.json'), getJSON('data/locations.json'), getJSON('data/index.json'), getJSON('vendor/countries-50m.json'), getJSON('vendor/countries-110m.json'),
    ]);
  } catch (e) {
    $('hint').textContent = 'Could not load chart data. Has the collector run yet?';
    console.error(e);
    return;
  }
  const { countries, languages } = meta;
  const byN3 = Object.fromEntries(Object.entries(countries).filter(([, c]) => c.n3).map(([cc, c]) => [c.n3, cc]));
  // Old charts (scripts/history) are stored per year and listed as [from, to] month ranges.
  let hist = { sources: {}, charts: {}, regions: {} };
  try { hist = await getJSON('data/history/index.json'); } catch { /* no history imported */ }
  const mNum = (m) => +m.slice(0, 4) * 12 + +m.slice(5) - 1;
  const mStr = (n) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
  const span = (a, b) => Array.from({ length: mNum(b) - mNum(a) + 1 }, (_, i) => mStr(mNum(a) + i));
  const merged = (live = {}, old = {}) => Object.fromEntries([...new Set([...Object.keys(live), ...Object.keys(old)])]
    .map((k) => [k, [...new Set([...(old[k] || []).flatMap(([a, b]) => span(a, b)), ...(live[k] || [])])].sort()]));
  const avail = merged(index.countries, hist.charts);        // country -> every month with a chart
  const availRegion = merged(index.regions, hist.regions);
  const availSet = Object.fromEntries(Object.entries(avail).map(([cc, list]) => [cc, new Set(list)]));
  const allCC = Object.keys(avail).filter((cc) => countries[cc]);
  const latest = Object.values(index.countries).flat().sort().pop();
  const months = span(Object.values(avail).map((l) => l[0]).sort()[0], latest);
  const state = { cc: null, city: null, region: null, month: latest };
  const hasData = (cc, month = state.month) => !!availSet[cc]?.has(month);
  // Regions: the world, continents and sub-regions, each with a chart combined from its countries.
  const slugOf = (name) => name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
  const regions = { world: { name: 'World', kind: 'world' } };
  for (const cc of allCC) {
    const c = countries[cc];
    regions[slugOf(c.region)] ??= { name: c.region, kind: 'region', parent: 'world' };
    if (c.subregion !== c.region) regions[slugOf(c.subregion)] ??= { name: c.subregion, kind: 'subregion', parent: slugOf(c.region) };
  }
  for (const slug of Object.keys(regions)) if (!availRegion[slug]) delete regions[slug];
  const inRegion = (cc, slug) => !!countries[cc] && (slug === 'world' || slugOf(countries[cc].region) === slug || slugOf(countries[cc].subregion) === slug);
  const isOpen = () => !!(state.cc || state.region);
  const cityList = (cc) => (locations[cc]?.cities || []).filter((c) => index.cities[cc]?.[c.slug]?.includes(state.month));
  let tracks = [];   // chart currently shown
  let visible = [];  // after filters

  // ------------------------------------------------------------------ globe
  // An orthographic globe: drag to turn it, wheel or pinch to zoom. While it is moving we draw
  // a coarser outline of each country and switch back to the detailed one when it comes to rest.
  const svg = d3.select('#map').append('svg');
  const projection = d3.geoOrthographic().clipAngle(90).precision(0.3);
  const path = d3.geoPath(projection);
  const features = topojson.feature(world, world.objects.countries).features;
  const coarse = new Map(topojson.feature(worldLo, worldLo.objects.countries).features.map((f) => [f.id, f]));
  for (const f of features) { f.cc = byN3[f.id] || null; f.lo = coarse.get(f.id) || null; }
  const featureOf = Object.fromEntries(features.filter((f) => f.cc).map((f) => [f.cc, f]));
  const sphere = svg.append('path').attr('class', 'sphere');
  const graticule = svg.append('path').attr('class', 'graticule').datum(d3.geoGraticule10());
  const land = svg.append('g').selectAll('path').data(features).join('path').attr('class', 'country');
  const cityLayer = svg.append('g');
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const view = { rot: [-12, -22], k: 1, cx: 0, cy: 0, base: 100 }; // rot = [-longitude, -latitude] facing us
  let moving = false, settle = null, lastTouch = 0, tweening = false;
  function draw() {
    projection.rotate(view.rot).scale(view.base * view.k).translate([view.cx, view.cy]);
    sphere.attr('d', path({ type: 'Sphere' }));
    graticule.attr('d', path);
    land.attr('d', (f) => path(moving ? f.lo : f));
    const facing = [-view.rot[0], -view.rot[1]];
    cityLayer.selectAll('circle').each(function (c) {
      const [x, y] = projection(c.ll);
      d3.select(this).attr('cx', x).attr('cy', y).style('display', d3.geoDistance(c.ll, facing) < Math.PI / 2 ? null : 'none');
    });
  }
  function motion() {
    moving = true; draw();
    clearTimeout(settle);
    settle = setTimeout(() => { moving = false; draw(); }, 200);
  }
  // d3.zoom is used only to read the gestures: a change of scale zooms, anything else turns the globe.
  let prevT = d3.zoomIdentity;
  const zoom = d3.zoom().scaleExtent([1, 40]).on('zoom', (e) => {
    const t = e.transform;
    if (e.sourceEvent) {
      lastTouch = Date.now();
      if (t.k !== prevT.k) view.k = t.k;
      else {
        const deg = 180 / Math.PI / (view.base * view.k);
        view.rot = [view.rot[0] + (t.x - prevT.x) * deg, clamp(view.rot[1] - (t.y - prevT.y) * deg, -90, 90)];
      }
      motion();
    }
    prevT = t;
  });
  svg.call(zoom).on('dblclick.zoom', null);
  const syncZoom = () => { prevT = d3.zoomIdentity.translate(prevT.x, prevT.y).scale(view.k); svg.property('__zoom', prevT); };

  const tooltip = $('tooltip');
  const tip = (e, text) => {
    tooltip.hidden = !text;
    if (!text) return;
    tooltip.textContent = text;
    tooltip.style.left = Math.min(e.clientX + 12, innerWidth - tooltip.offsetWidth - 8) + 'px';
    tooltip.style.top = e.clientY + 14 + 'px';
  };
  land
    .on('mousemove', (e, f) => tip(e, f.cc ? `${flag(f.cc)} ${countries[f.cc].name}${hasData(f.cc) ? '' : avail[f.cc] ? ` – no chart for ${monthName(state.month)}` : ' – no chart'}` : f.properties.name))
    .on('mouseleave', (e) => tip(e, null))
    .on('click', (e, f) => { if (f.cc) go({ cc: f.cc, city: null }); });

  const isWide = () => innerWidth > 760;
  function size() {
    const { width, height } = $('map').getBoundingClientRect();
    view.base = Math.max(60, Math.min(width, height) / 2 - 16);
    focus(false);
    if (months.length) renderTime();
  }
  /** Turn the globe to the selected country (its largest landmass) and zoom in, leaving room for the panel. */
  function focus(animate = true) {
    const { width, height } = $('map').getBoundingClientRect();
    const padR = isOpen() && isWide() ? 440 : 0, padB = isOpen() && !isWide() ? height * 0.62 : 0;
    const w = width - padR, hgt = height - padB;
    const to = { rot: view.rot.slice(), k: isOpen() ? Math.min(w, hgt) / (2.15 * view.base) : 1, cx: w / 2, cy: hgt / 2 };
    if (state.region && state.region !== 'world') { // face the middle of the region's countries
      const members = allCC.filter((cc) => inRegion(cc, state.region)).map((cc) => countries[cc].ll);
      const [x, y, z] = members.reduce((a, [lon, lat]) => { const l = (lon * Math.PI) / 180, p = (lat * Math.PI) / 180; return [a[0] + Math.cos(p) * Math.cos(l), a[1] + Math.cos(p) * Math.sin(l), a[2] + Math.sin(p)]; }, [0, 0, 0]);
      to.rot = [(-Math.atan2(y, x) * 180) / Math.PI, (-Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI];
      to.k *= regions[state.region].kind === 'subregion' ? 2.2 : 1.35;
    }
    if (state.cc) {
      const f = featureOf[state.cc];
      let centre = countries[state.cc].ll, extent = 1.5; // countries too small to be drawn: use their coordinates
      if (f) {
        let geo = f.geometry;
        if (geo.type === 'MultiPolygon') geo = geo.coordinates.map((c) => ({ type: 'Polygon', coordinates: c })).reduce((a, b) => (d3.geoArea(b) > d3.geoArea(a) ? b : a));
        centre = d3.geoCentroid(geo);
        const [[west, south], [east, north]] = d3.geoBounds(geo);
        extent = Math.max(((east - west + 360) % 360) * Math.cos((centre[1] * Math.PI) / 180), north - south, 0.5);
      }
      to.rot = [-centre[0], -centre[1]];
      to.k = clamp((0.6 * Math.min(w, hgt)) / (((extent * Math.PI) / 180) * view.base), Math.min(w, hgt) / (2.2 * view.base), 40);
    }
    const from = { rot: view.rot.slice(), k: view.k, cx: view.cx, cy: view.cy };
    const dLon = ((to.rot[0] - from.rot[0] + 540) % 360) - 180; // turn the short way round
    const apply = (t) => {
      view.rot = [from.rot[0] + dLon * t, from.rot[1] + (to.rot[1] - from.rot[1]) * t];
      view.k = from.k * Math.pow(to.k / from.k, t);
      view.cx = from.cx + (to.cx - from.cx) * t; view.cy = from.cy + (to.cy - from.cy) * t;
    };
    if (!animate) { apply(1); syncZoom(); moving = false; return draw(); }
    tweening = true;
    const ease = d3.easeCubicInOut, timer = d3.timer((ms) => {
      const t = Math.min(1, ms / 850);
      apply(ease(t)); moving = t < 1; draw();
      if (t === 1) { timer.stop(); tweening = false; syncZoom(); lastTouch = Date.now(); }
    });
  }
  function drawCities() {
    const list = state.cc ? cityList(state.cc).filter((c) => c.ll) : [];
    cityLayer.selectAll('circle').data(list, (c) => c.slug).join('circle')
      .attr('class', (c) => 'city' + (c.slug === state.city ? ' active' : '')).attr('r', 5)
      .on('mousemove', (e, c) => tip(e, `${c.name} – city top 50`))
      .on('mouseleave', (e) => tip(e, null))
      .on('click', (e, c) => go({ city: c.slug }));
    draw();
  }
  function paintMap() {
    land.classed('has-data', (f) => f.cc && hasData(f.cc)).classed('known', (f) => !!f.cc).classed('active', (f) => f.cc && f.cc === state.cc)
      .classed('in-region', (f) => !!state.region && state.region !== 'world' && f.cc && hasData(f.cc) && inRegion(f.cc, state.region));
    drawCities();
  }
  // With nothing selected and nobody touching it, the globe turns slowly.
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    d3.timer(() => {
      if (isOpen() || tweening || document.hidden || Date.now() - lastTouch < 4000) return;
      view.rot = [view.rot[0] + 0.06, view.rot[1]];
      moving = true; draw();
    });
  }

  // ------------------------------------------------------------------ navigation
  function readHash() { // #NO, #NO/oslo, #~europe, each optionally followed by @2026-11
    const m = decodeURIComponent(location.hash.slice(1)).match(/^(?:([A-Z]{2})(?:\/([a-z0-9-]+))?|~([a-z-]+))?(?:@(\d{4}-\d\d))?$/);
    if (!m) return {};
    return { cc: countries[m[1]] ? m[1] : null, city: m[2] || null, region: regions[m[3]] ? m[3] : null, month: months.includes(m[4]) ? m[4] : latest };
  }
  function writeHash() {
    const s = (state.region ? '~' + state.region : (state.cc || '') + (state.city ? '/' + state.city : '')) + (state.month !== latest ? '@' + state.month : '');
    history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
  }
  /** Change what is shown. A country and a region are mutually exclusive; { cc: null } closes the panel. */
  async function go(change, { animate = true } = {}) {
    const before = `${state.cc}|${state.region}`;
    if (change.region) change = { ...change, cc: null, city: null };
    else if ('cc' in change) change = { region: null, ...change };
    Object.assign(state, change);
    if (!state.cc) state.city = null;
    writeHash();
    paintMap();
    renderTime();
    if (before !== `${state.cc}|${state.region}` || !('month' in change)) focus(animate);
    $('hint').hidden = isOpen();
    $('panel').hidden = !isOpen();
    if (isOpen()) await loadChart();
  }

  // ------------------------------------------------------------------ rewind
  /** The months the arrows move through: those of the place that is open, else every month. */
  const placeMonths = () => (state.region ? availRegion[state.region] : state.cc && !state.city ? avail[state.cc] : null) || months;
  const nearest = (pool, target) => pool.reduce((a, b) => (Math.abs(mNum(b) - mNum(target)) < Math.abs(mNum(a) - mNum(target)) ? b : a));
  function renderTime() {
    const pool = placeMonths();
    $('t-label').textContent = monthName(state.month, isWide() ? 'long' : 'short');
    $('t-label').title = `Pick a month – charts go back to ${monthName(months[0])}`;
    document.querySelector('.time').classList.toggle('past', state.month !== latest);
    $('t-month-back').disabled = $('t-year-back').disabled = !(pool[0] < state.month);
    $('t-month-fwd').disabled = $('t-year-fwd').disabled = !(pool[pool.length - 1] > state.month);
    $('t-now').disabled = state.month === latest;
    if (!$('t-picker').hidden) renderPicker();
  }
  /** Move by n calendar months, landing on the nearest month we actually have. */
  function step(n) {
    const all = placeMonths(), pool = n < 0 ? all.filter((m) => m < state.month) : all.filter((m) => m > state.month);
    if (pool.length) go({ month: nearest(pool, shiftMonth(state.month, n)) });
  }
  $('t-month-back').onclick = () => step(-1);
  $('t-month-fwd').onclick = () => step(1);
  $('t-year-back').onclick = () => step(-12);
  $('t-year-fwd').onclick = () => step(12);
  $('t-now').onclick = () => go({ month: latest });

  // The month picker: a year slider for the long jumps, twelve buttons for the month.
  const slider = $('t-slider');
  slider.min = months[0].slice(0, 4); slider.max = latest.slice(0, 4);
  $('t-min').textContent = slider.min; $('t-max').textContent = slider.max;
  function renderPicker() {
    const year = state.month.slice(0, 4), pool = new Set(placeMonths());
    slider.value = year; $('t-year').textContent = year;
    $('t-months').replaceChildren(...Array.from({ length: 12 }, (_, i) => {
      const m = `${year}-${String(i + 1).padStart(2, '0')}`;
      return h('button', { textContent: new Date(Date.UTC(2000, i, 15)).toLocaleDateString('en', { month: 'short', timeZone: 'UTC' }), className: m === state.month ? 'active' : '', disabled: !pool.has(m), onclick: () => go({ month: m }) });
    }));
  }
  let sliding;
  slider.oninput = () => {
    $('t-year').textContent = slider.value;
    clearTimeout(sliding);
    sliding = setTimeout(() => go({ month: nearest(placeMonths(), `${slider.value}-${state.month.slice(5)}`) }), 120);
  };
  $('t-label').onclick = (e) => { e.stopPropagation(); $('t-picker').hidden = !$('t-picker').hidden; if (!$('t-picker').hidden) renderPicker(); };
  $('t-picker').onclick = (e) => e.stopPropagation();
  addEventListener('click', () => { $('t-picker').hidden = true; });

  // ------------------------------------------------------------------ chart panel
  let loadSeq = 0;
  async function loadChart() {
    const seq = ++loadSeq;
    const { cc, city, region, month } = state;
    const crumb = (label, onclick) => (onclick ? h('button', { textContent: label, onclick }) : h('span', { textContent: label }));
    const sep = () => h('span', { className: 'sep', textContent: '›' });
    const chip = (label, active, onclick) => h('button', { textContent: label, className: active ? 'active' : '', onclick });
    let name, available, live, url, trail, chips = [];
    if (region) {
      const r = regions[region];
      name = r.name;
      trail = [];
      for (let p = r.parent; p; p = regions[p].parent) { const slug = p; trail.unshift(crumb(regions[slug].name, () => go({ region: slug })), sep()); }
      trail.push(crumb(r.kind === 'world' ? 'World – global chart' : r.name));
      // drill down: world -> continents -> sub-regions -> countries
      const children = Object.entries(regions).filter(([, x]) => x.parent === region).sort((a, b) => a[1].name.localeCompare(b[1].name));
      chips = children.length ? children.map(([slug, x]) => chip(x.name, false, () => go({ region: slug })))
        : allCC.filter((x) => inRegion(x, region) && hasData(x)).sort((a, b) => countries[a].name.localeCompare(countries[b].name))
          .map((x) => chip(`${flag(x)} ${countries[x].name}`, false, () => go({ cc: x, city: null })));
      available = availRegion[region]; live = index.regions?.[region];
      url = `data/regions/${region}/${month}.json`;
    } else {
      const c = countries[cc], cities = cityList(cc), cityObj = cities.find((x) => x.slug === city);
      name = cityObj?.name || c.name;
      const up = [slugOf(c.region), ...(c.subregion !== c.region ? [slugOf(c.subregion)] : [])].filter((slug) => regions[slug]);
      trail = [crumb('World', () => go({ region: 'world' })), sep(), ...up.flatMap((slug) => [crumb(regions[slug].name, () => go({ region: slug })), sep()]),
        crumb(`${flag(cc)} ${c.name}`, cityObj ? () => go({ city: null }) : null), ...(cityObj ? [sep(), crumb(cityObj.name)] : [])];
      if (cities.length) chips = [chip('Whole country', !city, () => go({ city: null })), ...cities.map((x) => chip(x.name, x.slug === city, () => go({ city: x.slug })))];
      available = cityObj ? index.cities[cc][city] : avail[cc]; live = cityObj ? available : index.countries[cc];
      url = cityObj ? `data/cities/${cc}/${city}/${month}.json` : `data/charts/${cc}/${month}.json`;
    }
    $('crumbs').replaceChildren(...trail);
    $('places').replaceChildren(...chips);
    let data = null;
    if (available?.includes(month)) {
      try { data = live?.includes(month) ? await getJSON(url) : await loadHistory(region ? `regions/${region}` : `charts/${cc}`, month); } catch (e) { console.error(e); }
    }
    if (seq !== loadSeq) return;
    tracks = (data?.tracks || []).map((t, i) => ({ ...t, rank: i + 1 }));
    panelInfo = data ? { source: data.source, date: data.date, genres: region && data.genres?.length ? data.genres : null, key: `${month}|${region}` }
      : available?.length ? { missing: `No chart for ${name} in ${monthName(month)}.`, jump: nearest(available, month), span: `Charts for ${name}: ${monthName(available[0])} – ${monthName(available[available.length - 1])}.` }
        : { missing: `Nobody publishes a chart for ${name} that this site can use yet.`, search: name };
    buildFilters();
    await ensureGenre();
    if (seq !== loadSeq) return;
    buildFilters(); // language counts follow the genre's own list
    render();
  }
  let panelInfo = {};
  // A region's overall top 100 has room for only a few songs of most genres, so each region
  // also has its own top 100 per genre (scripts/regions.mjs), fetched when a genre is picked.
  const genreSlug = (g) => g.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const genreFiles = new Map();
  let genreChart = null; // { key, list } for the region, month and genre being shown
  const genreKey = () => (panelInfo.genres && $('f-genre').value ? `${panelInfo.key}|${$('f-genre').value}` : null);
  async function ensureGenre() {
    const key = genreKey();
    if (!key) { genreChart = null; return; }
    if (genreChart?.key === key) return;
    const region = state.region, url = `data/genres/${state.month}/${genreSlug($('f-genre').value)}.json`;
    try {
      if (!genreFiles.has(url)) genreFiles.set(url, getJSON(url).catch((e) => { genreFiles.delete(url); throw e; }));
      const doc = await genreFiles.get(url);
      const list = doc.songs.filter((t) => t.r[region]).sort((a, b) => b.r[region][0] - a.r[region][0])
        .map((t, i) => ({ ...t, rank: i + 1, score: t.r[region][0], in: t.r[region][1] }));
      if (genreKey() === key) genreChart = { key, list };
    } catch (e) { console.error(e); if (genreKey() === key) genreChart = null; }
  }
  /** The songs the filters work on: the genre's own top 100 when there is one, else the chart. */
  const base = () => (genreChart && genreChart.key === genreKey() ? genreChart.list : tracks);
  /** Old charts: one file per place and year; songs are stored once and each month lists their positions. */
  const yearFiles = new Map();
  async function loadHistory(path, month) {
    const url = `data/history/${path}/${month.slice(0, 4)}.json`;
    if (!yearFiles.has(url)) yearFiles.set(url, getJSON(url).catch((e) => { yearFiles.delete(url); throw e; }));
    const doc = await yearFiles.get(url), m = doc.months[month.slice(5)];
    if (!m) return null;
    const src = hist.sources[m.s];
    return {
      date: m.d,
      source: m.s === 'no1' ? `Number ones only · ${hist.no1?.[doc.country] || 'national singles chart'}`
        : src ? `${src.name} · month built from ${m.n} ${src.every} ${m.n === 1 ? 'chart' : 'charts'}` : `Combined from ${m.n} country charts`,
      tracks: m.r.map((i, k) => {
        const [title, artist, yt, sp, origin, lang, fromOrigin, released] = doc.songs[i];
        return { title, artist, yt: yt || null, sp: sp || null, origin: origin || null, lang: lang || null, langSrc: lang ? (fromOrigin ? 'origin' : 'script') : null,
          released: released || null, art: yt ? `https://i.ytimg.com/vi/${yt}/default.jpg` : null, in: m.in?.[k] };
      }),
    };
  }

  const fill = (sel, options, keep) => {
    sel.replaceChildren(...options.map(([value, label]) => h('option', { value, textContent: label })));
    sel.value = options.some(([v]) => v === keep) ? keep : options[0][0];
  };
  const counted = (key) => {
    const n = new Map();
    for (const t of base()) if (t[key]) n.set(t[key], (n.get(t[key]) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  };
  function buildFilters() {
    const c = countries[state.cc], r = regions[state.region];
    fill($('f-genre'), [['', 'All genres'], ...(panelInfo.genres ? panelInfo.genres.map(([g, n]) => [g, n > 100 ? `${g} (top 100)` : `${g} (${n})`]) : counted('genre').map(([g, n]) => [g, `${g} (${n})`]))], $('f-genre').value);
    fill($('f-lang'), [['', 'All languages'], ...(c ? [['local', 'Local languages only']] : []), ...counted('lang').map(([l, n]) => [l, `${languages[l] || l} (${n})`])], $('f-lang').value);
    fill($('f-origin'), [['', 'Artists from anywhere'], ...(c ? [['country', `Only from ${c.name}`], ['subregion', `Only from ${c.subregion}`], ...(c.region !== c.subregion ? [['region', `Only from ${c.region}`]] : [])]
      : r.kind !== 'world' ? [['here', `Only from ${r.name}`]] : [])], $('f-origin').value);
  }
  function isLocalLanguage(t) {
    const c = countries[state.cc];
    let local = [...c.langs, ...(LOCAL_EXTRA[state.cc] || [])];
    if (local.some((l) => l !== 'eng')) local = local.filter((l) => l !== 'eng');
    if (t.lang && t.langSrc !== 'origin') return local.includes(t.lang);
    return t.origin === state.cc; // no direct evidence: assume local artists sing in a local language
  }
  // Languages spoken across many countries: singing in one says little about where the artist is from.
  const SHARED_LANGS = new Set(['eng', 'spa', 'fra', 'por', 'ara', 'deu', 'rus', 'zho', 'nld', 'swa']);
  /** Artist origin unknown: still count the song as local when it is clearly in a language specific to this country. */
  const looksLocal = (t) => !!state.cc && !t.origin && !!t.lang && t.langSrc !== 'origin' && !SHARED_LANGS.has(t.lang) && isLocalLanguage(t);
  function passes(t) {
    const genre = $('f-genre').value, lang = $('f-lang').value, origin = $('f-origin').value, text = $('f-text').value.trim().toLowerCase();
    if (genre && t.genre !== genre) return false;
    if (lang === 'local' ? !isLocalLanguage(t) : lang && t.lang !== lang) return false;
    if (origin) {
      const o = countries[t.origin], c = countries[state.cc];
      if (origin === 'here') { if (!inRegion(t.origin, state.region)) return false; }
      else if (!o) { if (!looksLocal(t)) return false; } else if (origin === 'country' ? t.origin !== state.cc : o[origin] !== c[origin]) return false;
    }
    if (text && !`${t.title} ${t.artist}`.toLowerCase().includes(text)) return false;
    if ($('f-new').checked && !(t.released && t.released >= newSince())) return false;
    if ($('f-ai').checked && t.ai) return false;
    return true;
  }
  /** "New" = released in the 52 weeks before the chart's own date, so it also works when rewinding. */
  function newSince() {
    const d = new Date((panelInfo.date || new Date().toISOString().slice(0, 10)) + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 364);
    return d.toISOString().slice(0, 10);
  }
  for (const id of ['f-lang', 'f-origin', 'f-new']) $(id).onchange = render;
  $('f-genre').onchange = async () => { await ensureGenre(); buildFilters(); render(); };
  $('f-ai').checked = store.get('wm.hideAI') === '1';
  $('f-ai').onchange = () => { store.set('wm.hideAI', $('f-ai').checked ? '1' : '0'); render(); };
  $('f-text').oninput = render;

  function render() {
    const all = base(), ofGenre = all !== tracks ? ` ${$('f-genre').value}` : '';
    visible = all.filter(passes);
    const list = $('tracks');
    $('actions').hidden = !!panelInfo.missing || !visible.some(playable);
    if (panelInfo.missing) {
      $('status').textContent = '';
      const to = panelInfo.jump;
      list.replaceChildren(h('li', { className: 'empty' }, h('p', { textContent: panelInfo.missing }), panelInfo.span ? h('p', { textContent: panelInfo.span }) : null,
        to ? h('button', { className: 'primary', textContent: `Go to ${monthName(to)}`, onclick: () => go({ month: to }) }) : null,
        panelInfo.search ? h('a', { className: 'primary', href: SERVICES[service].url({ artist: panelInfo.search, title: 'music' }), target: '_blank', rel: 'noopener', textContent: `Search ${SERVICES[service].name} for music from ${panelInfo.search} ↗`, onclick: needService }) : null,
        panelInfo.search ? h('p', { className: 'small', textContent: 'The region charts above still include its neighbours.' }) : null));
      return;
    }
    const filtering = visible.length !== all.length;
    const unknown = all.filter((t) => !t.origin && !looksLocal(t)).length;
    const aiHidden = $('f-ai').checked ? all.filter((t) => t.ai).length : 0;
    $('status').textContent = `${filtering ? `${visible.length} of ${all.length}${ofGenre} songs` : panelInfo.source.startsWith('Number ones') ? `${all.length} ${all.length === 1 ? 'song' : 'songs'}` : `Top ${all.length}${ofGenre}`} · ${panelInfo.source} · ${panelInfo.date}`
      + ($('f-origin').value && unknown ? ` · ${unknown} songs with unknown artist origin are hidden` : '')
      + ($('f-lang').value ? ' · language is an estimate' : '')
      + (aiHidden ? ` · ${aiHidden} AI ${aiHidden === 1 ? 'song' : 'songs'} hidden` : '');
    const fullSongs = visible.filter(full), name = SERVICES[service].name;
    const n = `${fullSongs.length} full ${fullSongs.length === 1 ? 'song' : 'songs'}`;
    $('play-all').textContent = !fullSongs.length ? '▶ Play all previews' : ytMode() ? `▶ Play all – ${n} via ${name}` : `▶ Play in the ${name} player – ${n}`;
    $('play-all').title = fullSongs.length && !ytMode() ? `Press play in the ${name} box, then ⏭ for the next song` : '';
    $('full-hint').hidden = fullSongs.length > 0 || ['ytmusic', 'youtube'].includes(service);
    $('yt-queue').hidden = !(ytMode() && fullSongs.length);
    $('yt-queue').href = 'https://www.youtube.com/watch_videos?video_ids=' + fullSongs.slice(0, 50).map((t) => t.yt).join(',');
    $('yt-queue').textContent = fullSongs.length > 50 ? 'Open first 50 as a YouTube queue ↗' : 'Open as a YouTube queue ↗';
    if (!visible.length) { list.replaceChildren(h('li', { className: 'empty', textContent: 'No songs match these filters.' })); return; }
    list.replaceChildren(...visible.map((t) => {
      const tags = [...new Set([t.ai && '🤖 AI-generated', t.genre, t.origin && `${flag(t.origin)} ${countries[t.origin]?.name || t.origin}`, t.lang && (languages[t.lang] || t.lang), t.in && `charting in ${t.in} ${t.in === 1 ? 'country' : 'countries'}`].filter(Boolean))].join(' · ');
      const art = h('button', { className: 'art', disabled: !playable(t), title: full(t) ? `Play the full song (${SERVICES[service].name})` : t.preview ? 'Play 30-second preview' : 'Nothing to play for this song', onclick: () => toggle(t) },
        h('span', { textContent: isPlaying(t) ? '❚❚' : '▶' }));
      if (t.art) art.style.backgroundImage = `url("${t.art}")`;
      return h('li', { className: 'track' + (isPlaying(t) ? ' playing' : '') },
        h('span', { className: 'rank', textContent: t.rank }), art,
        h('div', { className: 'meta' }, h('span', { className: 'title', textContent: t.title, title: t.title }), h('span', { className: 'artist', textContent: t.artist, title: t.artist }), tags ? h('span', { className: 'tags', textContent: tags }) : null),
        h('a', { className: 'open', href: SERVICES[service].url(t), target: '_blank', rel: 'noopener', textContent: 'Open ↗', title: `Open in ${SERVICES[service].name}`, onclick: needService }),
      );
    }));
  }

  // ------------------------------------------------------------------ player
  // Whole songs through an embedded YouTube player when YouTube (Music) is the chosen
  // service and we know the video; otherwise the 30-second preview. Either way it
  // carries on down the list as currently filtered.
  const audio = new Audio();
  let current = null, engine = null, ytPlayer = null, ytReady = null, ytPlaying = false, triedAlt = false;
  const sameTrack = (a, b) => a && b && (a.id ? a.id === b.id : a.title === b.title && a.artist === b.artist);
  const ytMode = () => service === 'ytmusic' || service === 'youtube';
  const useYT = (t) => ytMode() && !!t.yt;
  // Apple Music and Deezer have their own embeddable players. They cannot be remote-controlled,
  // so there the listener presses play in the box and uses ⏭ to move on.
  const embedUrl = (t) => (service === 'apple' && t.url?.includes('://music.apple.com/') ? t.url.replace('://music.apple.com/', '://embed.music.apple.com/')
    : service === 'deezer' && t.dz ? `https://widget.deezer.com/widget/dark/track/${t.dz}?autoplay=true`
      : service === 'spotify' && t.sp ? `https://open.spotify.com/embed/track/${t.sp}` : null);
  const full = (t) => useYT(t) || !!embedUrl(t);
  const playable = (t) => full(t) || !!t.preview;
  const isPlaying = (t) => sameTrack(current, t) && (engine === 'yt' ? ytPlaying : engine === 'embed' ? true : !audio.paused);
  function loadYT() {
    ytReady ??= new Promise((resolve) => {
      window.onYouTubeIframeAPIReady = () => {
        ytPlayer = new YT.Player('yt', {
          width: '100%', height: '100%', playerVars: { playsinline: 1, rel: 0 },
          events: { onReady: () => resolve(ytPlayer), onStateChange: onYTState, onError: onYTError },
        });
      };
      document.head.append(h('script', { src: 'https://www.youtube.com/iframe_api' }));
    });
    return ytReady;
  }
  function onYTState(e) {
    if (engine !== 'yt') return;
    if (e.data === 0) return next(); // ended
    if (e.data === 1 || e.data === 2) { ytPlaying = e.data === 1; syncPlayer(); }
  }
  function onYTError() { // most often: the owner does not allow this video to play on other sites
    if (engine !== 'yt' || !current) return;
    if (current.yt2 && !triedAlt) { triedAlt = true; ytPlayer.loadVideoById(current.yt2); } else next();
  }
  function syncPlayer() { $('p-toggle').textContent = current && isPlaying(current) ? '❚❚' : '▶'; render(); }
  function play(t) {
    current = t; triedAlt = false;
    engine = useYT(t) ? 'yt' : embedUrl(t) ? 'embed' : 'audio';
    $('yt-wrap').hidden = engine !== 'yt';
    $('embed-wrap').hidden = engine !== 'embed';
    $('p-toggle').hidden = engine === 'embed';
    if (engine !== 'embed') $('embed').removeAttribute('src'); // stops whatever the embedded player was playing
    if (engine !== 'yt') { ytPlayer?.pauseVideo(); ytPlaying = false; }
    if (engine !== 'audio') audio.pause();
    if (engine === 'yt') {
      ytPlaying = true;
      loadYT().then((p) => { if (current === t && engine === 'yt') p.loadVideoById(t.yt); });
    } else if (engine === 'embed') {
      $('embed').src = embedUrl(t);
    } else {
      audio.src = t.preview; audio.play().catch(() => {});
    }
    $('player').hidden = false;
    $('p-title').textContent = t.title;
    $('p-artist').textContent = t.artist;
    $('p-open').href = SERVICES[service].url(t);
    $('p-open').textContent = `Open in ${SERVICES[service].name} ↗`;
    syncPlayer();
  }
  function next() {
    if (shuffle) return shuffleNext();
    const i = visible.findIndex((t) => sameTrack(t, current));
    const n = visible.slice(i + 1).find(playable);
    if (n) play(n); else { ytPlaying = false; syncPlayer(); }
  }
  function toggle(t) {
    if (!sameTrack(current, t)) return play(t);
    if (engine === 'yt') { if (ytPlayer) ytPlaying ? ytPlayer.pauseVideo() : ytPlayer.playVideo(); }
    else if (engine === 'embed') return; // controlled inside the embedded player
    else if (audio.paused) audio.play(); else audio.pause();
  }
  audio.onplay = audio.onpause = () => { if (engine === 'audio') syncPlayer(); };
  audio.onended = () => { if (engine === 'audio') next(); };
  $('p-next').onclick = next;

  // Random mode: a random song from a random country, then another, until switched off.
  // It respects the filters, so e.g. "new music only" + "only from this country" tours new local music.
  let shuffle = false;
  function setShuffle(on) {
    shuffle = on;
    $('shuffle').classList.toggle('active', on);
    $('shuffle').title = on ? 'Random mode is on – click to stop hopping between countries' : 'Play a random song from a random country, and keep going';
  }
  async function shuffleNext(tries = 0) {
    if (!shuffle) return;
    const pool = allCC.filter((cc) => hasData(cc) && cc !== state.cc);
    if (!pool.length) return setShuffle(false);
    await go({ cc: pool[Math.floor(Math.random() * pool.length)], city: null });
    if (!shuffle) return;
    const options = visible.filter(playable);
    if (!options.length) return tries < 15 ? shuffleNext(tries + 1) : setShuffle(false);
    play(options[Math.floor(Math.random() * options.length)]);
    document.querySelector('.track.playing')?.scrollIntoView({ block: 'center' });
  }
  $('shuffle').onclick = () => { setShuffle(!shuffle); if (shuffle) shuffleNext(); };
  setShuffle(false);
  $('play-all').onclick = () => { const first = visible.find(playable); if (first) play(first); };
  $('p-toggle').onclick = () => current && toggle(current);
  $('p-open').onclick = needService;

  // ------------------------------------------------------------------ settings
  function needService(e) { if (!serviceChosen) { e.preventDefault(); $('settings').showModal(); } }
  function renderService() {
    $('service-name').textContent = SERVICES[service].name;
    if (current) { $('p-open').href = SERVICES[service].url(current); $('p-open').textContent = `Open in ${SERVICES[service].name} ↗`; }
    if (isOpen()) render();
  }
  $('service-options').replaceChildren(...Object.entries(SERVICES).map(([id, s]) => {
    const input = h('input', { type: 'radio', name: 'service', value: id, checked: id === service });
    input.onchange = () => { service = id; };
    return h('label', {}, input, s.name);
  }));
  $('open-settings').onclick = $('full-hint').onclick = () => $('settings').showModal();
  for (const el of document.querySelectorAll('.open-about')) el.onclick = () => $('about').showModal();
  $('settings').onclose = () => { serviceChosen = true; store.set('wm.service', service); renderService(); };

  // ------------------------------------------------------------------ top bar
  const names = Object.entries(countries).map(([cc, c]) => [c.name, cc]).sort();
  $('country-list').replaceChildren(...names.map(([n]) => h('option', { value: n })));
  $('finder').onchange = $('finder').oninput = (e) => {
    const hit = names.find(([n]) => n.toLowerCase() === e.target.value.trim().toLowerCase());
    if (hit) { e.target.value = ''; e.target.blur(); go({ cc: hit[1], city: null }); }
  };
  $('home').onclick = () => go({ cc: null });
  $('open-global').onclick = () => go({ region: 'world' });
  $('close-panel').onclick = () => go({ cc: null });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('t-picker').hidden) $('t-picker').hidden = true; else if (e.key === 'Escape' && !$('settings').open && !$('about').open && isOpen()) go(state.city ? { city: null } : { cc: null }); });
  addEventListener('hashchange', () => { const to = readHash(); go(to.region ? to : { cc: null, city: null, ...to, region: null }); });
  addEventListener('resize', size);

  // ------------------------------------------------------------------ start
  renderService();
  size();
  { const to = readHash(); if (!to.region) delete to.region; go(to, { animate: false }); }
})();
