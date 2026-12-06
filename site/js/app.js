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
    spotify: { name: 'Spotify', url: (t) => `https://open.spotify.com/search/${q(t)}` },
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
  let meta, locations, index, world;
  try {
    [meta, locations, index, world] = await Promise.all([
      getJSON('data/countries.json'), getJSON('data/locations.json'), getJSON('data/index.json'), getJSON('vendor/countries-50m.json'),
    ]);
  } catch (e) {
    $('hint').textContent = 'Could not load chart data. Has the collector run yet?';
    console.error(e);
    return;
  }
  const { countries, languages } = meta;
  const byN3 = Object.fromEntries(Object.entries(countries).filter(([, c]) => c.n3).map(([cc, c]) => [c.n3, cc]));
  const months = [...new Set(Object.values(index.countries).flat())].sort();
  const latest = months[months.length - 1];
  const state = { cc: null, city: null, month: latest };
  const hasData = (cc, month = state.month) => !!index.countries[cc]?.includes(month);
  const cityList = (cc) => (locations[cc]?.cities || []).filter((c) => index.cities[cc]?.[c.slug]);
  let tracks = [];   // chart currently shown
  let visible = [];  // after filters

  // ------------------------------------------------------------------ map
  const svg = d3.select('#map').append('svg');
  const g = svg.append('g');
  const projection = d3.geoNaturalEarth1();
  const path = d3.geoPath(projection);
  const features = topojson.feature(world, world.objects.countries).features;
  for (const f of features) f.cc = byN3[f.id] || null;
  const featureOf = Object.fromEntries(features.filter((f) => f.cc).map((f) => [f.cc, f]));
  const land = g.append('g').selectAll('path').data(features).join('path').attr('class', 'country');
  const cityLayer = g.append('g');
  let k = 1;
  const zoom = d3.zoom().scaleExtent([1, 60]).on('zoom', (e) => {
    g.attr('transform', e.transform);
    k = e.transform.k;
    cityLayer.selectAll('circle').attr('r', 5 / k);
  });
  svg.call(zoom).on('dblclick.zoom', null);

  const tooltip = $('tooltip');
  const tip = (e, text) => {
    tooltip.hidden = !text;
    if (!text) return;
    tooltip.textContent = text;
    tooltip.style.left = Math.min(e.clientX + 12, innerWidth - tooltip.offsetWidth - 8) + 'px';
    tooltip.style.top = e.clientY + 14 + 'px';
  };
  land
    .on('mousemove', (e, f) => tip(e, f.cc ? `${flag(f.cc)} ${countries[f.cc].name}${hasData(f.cc) ? '' : ' – no chart'}` : f.properties.name))
    .on('mouseleave', (e) => tip(e, null))
    .on('click', (e, f) => { if (f.cc && hasData(f.cc)) go({ cc: f.cc, city: null }); });

  const isWide = () => innerWidth > 760;
  function size() {
    const { width, height } = $('map').getBoundingClientRect();
    projection.fitExtent([[10, 10], [width - 10, height - 10]], { type: 'Sphere' });
    land.attr('d', path);
    drawCities();
    focus(false);
    if (months.length) renderTime();
  }
  /** Zoom to the selected country (its largest landmass), leaving room for the panel. */
  function focus(animate = true) {
    const { width, height } = $('map').getBoundingClientRect();
    const sel = animate ? svg.transition().duration(650) : svg;
    const f = state.cc && featureOf[state.cc];
    if (!state.cc) return sel.call(zoom.transform, d3.zoomIdentity);
    const padR = isWide() ? 440 : 0, padB = isWide() ? 0 : height * 0.62;
    const w = width - padR, hgt = height - padB;
    let x, y, scale;
    if (f) {
      let geo = f.geometry;
      if (geo.type === 'MultiPolygon') {
        const parts = geo.coordinates.map((c) => ({ type: 'Polygon', coordinates: c }));
        geo = parts.reduce((a, b) => (d3.geoArea(b) > d3.geoArea(a) ? b : a));
      }
      const [[x0, y0], [x1, y1]] = path.bounds(geo);
      x = (x0 + x1) / 2; y = (y0 + y1) / 2;
      scale = Math.min(40, 0.75 / Math.max((x1 - x0) / w, (y1 - y0) / hgt));
    } else { // too small to be drawn on the map
      [x, y] = projection(countries[state.cc].ll); scale = 25;
    }
    sel.call(zoom.transform, d3.zoomIdentity.translate(w / 2, hgt / 2).scale(scale).translate(-x, -y));
  }
  function drawCities() {
    const list = state.cc ? cityList(state.cc).filter((c) => c.ll) : [];
    cityLayer.selectAll('circle').data(list, (c) => c.slug).join('circle')
      .attr('class', (c) => 'city' + (c.slug === state.city ? ' active' : ''))
      .attr('cx', (c) => projection(c.ll)[0]).attr('cy', (c) => projection(c.ll)[1]).attr('r', 5 / k)
      .on('mousemove', (e, c) => tip(e, `${c.name} – city top 50`))
      .on('mouseleave', (e) => tip(e, null))
      .on('click', (e, c) => go({ city: c.slug }));
  }
  function paintMap() {
    land.classed('has-data', (f) => f.cc && hasData(f.cc)).classed('active', (f) => f.cc && f.cc === state.cc);
    drawCities();
  }

  // ------------------------------------------------------------------ navigation
  function readHash() {
    const m = decodeURIComponent(location.hash.slice(1)).match(/^([A-Z]{2})?(?:\/([a-z0-9-]+))?(?:@(\d{4}-\d\d))?$/);
    if (!m) return {};
    return { cc: index.countries[m[1]] ? m[1] : null, city: m[2] || null, month: months.includes(m[3]) ? m[3] : latest };
  }
  function writeHash() {
    const s = (state.cc || '') + (state.city ? '/' + state.city : '') + (state.month !== latest ? '@' + state.month : '');
    history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
  }
  async function go(change, { animate = true } = {}) {
    const moved = 'cc' in change && change.cc !== state.cc;
    Object.assign(state, change);
    if (!state.cc) state.city = null;
    writeHash();
    paintMap();
    renderTime();
    if (moved || !('month' in change)) focus(animate);
    $('hint').hidden = !!state.cc;
    $('panel').hidden = !state.cc;
    if (state.cc) await loadChart();
  }

  // ------------------------------------------------------------------ rewind
  function renderTime() {
    const i = months.indexOf(state.month);
    $('t-label').textContent = monthName(state.month, isWide() ? 'long' : 'short');
    $('t-label').title = months.length > 1 ? `Charts saved from ${monthName(months[0])}` : `History starts ${monthName(months[0])} – a snapshot is saved every month from now on`;
    document.querySelector('.time').classList.toggle('past', state.month !== latest);
    $('t-month-back').disabled = $('t-year-back').disabled = i <= 0;
    $('t-month-fwd').disabled = $('t-year-fwd').disabled = $('t-now').disabled = i >= months.length - 1;
  }
  /** Move by n calendar months, landing on the nearest month we actually have. */
  function step(n) {
    const target = shiftMonth(state.month, n);
    const pool = n < 0 ? months.filter((m) => m < state.month) : months.filter((m) => m > state.month);
    if (!pool.length) return;
    const num = (m) => +m.slice(0, 4) * 12 + +m.slice(5);
    const pick = pool.reduce((a, b) => (Math.abs(num(b) - num(target)) < Math.abs(num(a) - num(target)) ? b : a));
    go({ month: pick });
  }
  $('t-month-back').onclick = () => step(-1);
  $('t-month-fwd').onclick = () => step(1);
  $('t-year-back').onclick = () => step(-12);
  $('t-year-fwd').onclick = () => step(12);
  $('t-now').onclick = () => go({ month: latest });

  // ------------------------------------------------------------------ chart panel
  let loadSeq = 0;
  async function loadChart() {
    const seq = ++loadSeq;
    const { cc, city, month } = state;
    const c = countries[cc];
    const cities = cityList(cc);
    const cityObj = cities.find((x) => x.slug === city);

    $('crumbs').replaceChildren(...[
      h('button', { textContent: 'World', onclick: () => go({ cc: null }) }), h('span', { className: 'sep', textContent: '›' }),
      cityObj ? h('button', { textContent: `${flag(cc)} ${c.name}`, onclick: () => go({ city: null }) }) : h('span', { textContent: `${flag(cc)} ${c.name}` }),
      cityObj ? h('span', { className: 'sep', textContent: '›' }) : null, cityObj ? h('span', { textContent: cityObj.name }) : null,
    ].filter(Boolean));
    $('places').replaceChildren(...(cities.length ? [
      h('button', { textContent: 'Whole country', className: city ? '' : 'active', onclick: () => go({ city: null }) }),
      ...cities.map((x) => h('button', { textContent: x.name, className: x.slug === city ? 'active' : '', onclick: () => go({ city: x.slug }) })),
    ] : []));

    const available = cityObj ? index.cities[cc][city] : index.countries[cc];
    let data = null;
    if (available?.includes(month)) {
      try { data = await getJSON(cityObj ? `data/cities/${cc}/${city}/${month}.json` : `data/charts/${cc}/${month}.json`); } catch (e) { console.error(e); }
    }
    if (seq !== loadSeq) return;
    tracks = (data?.tracks || []).map((t, i) => ({ ...t, rank: i + 1 }));
    panelInfo = data ? { source: data.source, date: data.date } : { missing: `No chart saved for ${cityObj?.name || c.name} in ${monthName(month)}.` + (available?.length ? ` Earliest: ${monthName(available[0])}.` : '') };
    buildFilters();
    render();
  }
  let panelInfo = {};

  const fill = (sel, options, keep) => {
    sel.replaceChildren(...options.map(([value, label]) => h('option', { value, textContent: label })));
    sel.value = options.some(([v]) => v === keep) ? keep : options[0][0];
  };
  const counted = (key) => {
    const n = new Map();
    for (const t of tracks) if (t[key]) n.set(t[key], (n.get(t[key]) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  };
  function buildFilters() {
    const c = countries[state.cc];
    fill($('f-genre'), [['', 'All genres'], ...counted('genre').map(([g, n]) => [g, `${g} (${n})`])], $('f-genre').value);
    fill($('f-lang'), [['', 'All languages'], ['local', 'Local languages only'], ...counted('lang').map(([l, n]) => [l, `${languages[l] || l} (${n})`])], $('f-lang').value);
    fill($('f-origin'), [['', 'Artists from anywhere'], ['country', `Only from ${c.name}`], ['subregion', `Only from ${c.subregion}`], ...(c.region !== c.subregion ? [['region', `Only from ${c.region}`]] : [])], $('f-origin').value);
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
  const looksLocal = (t) => !t.origin && !!t.lang && t.langSrc !== 'origin' && !SHARED_LANGS.has(t.lang) && isLocalLanguage(t);
  function passes(t) {
    const genre = $('f-genre').value, lang = $('f-lang').value, origin = $('f-origin').value, text = $('f-text').value.trim().toLowerCase();
    if (genre && t.genre !== genre) return false;
    if (lang === 'local' ? !isLocalLanguage(t) : lang && t.lang !== lang) return false;
    if (origin) {
      const o = countries[t.origin], c = countries[state.cc];
      if (!o) { if (!looksLocal(t)) return false; } else if (origin === 'country' ? t.origin !== state.cc : o[origin] !== c[origin]) return false;
    }
    if (text && !`${t.title} ${t.artist}`.toLowerCase().includes(text)) return false;
    if ($('f-new').checked && !(t.released && t.released >= newSince())) return false;
    return true;
  }
  /** "New" = released in the 52 weeks before the chart's own date, so it also works when rewinding. */
  function newSince() {
    const d = new Date((panelInfo.date || new Date().toISOString().slice(0, 10)) + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 364);
    return d.toISOString().slice(0, 10);
  }
  for (const id of ['f-genre', 'f-lang', 'f-origin', 'f-new']) $(id).onchange = render;
  $('f-text').oninput = render;

  function render() {
    visible = tracks.filter(passes);
    const list = $('tracks');
    $('actions').hidden = !!panelInfo.missing || !visible.some(playable);
    if (panelInfo.missing) { $('status').textContent = ''; list.replaceChildren(h('li', { className: 'empty', textContent: panelInfo.missing })); return; }
    const filtering = visible.length !== tracks.length;
    const unknown = tracks.filter((t) => !t.origin && !looksLocal(t)).length;
    $('status').textContent = `${filtering ? `${visible.length} of ${tracks.length} songs` : `Top ${tracks.length}`} · ${panelInfo.source} · ${panelInfo.date}`
      + ($('f-origin').value && unknown ? ` · ${unknown} songs with unknown artist origin are hidden` : '')
      + ($('f-lang').value ? ' · language is an estimate' : '');
    const fullSongs = visible.filter(full), name = SERVICES[service].name;
    const n = `${fullSongs.length} full ${fullSongs.length === 1 ? 'song' : 'songs'}`;
    $('play-all').textContent = !fullSongs.length ? '▶ Play all previews' : ytMode() ? `▶ Play all – ${n} via ${name}` : `▶ Play in the ${name} player – ${n}`;
    $('play-all').title = fullSongs.length && !ytMode() ? `Press play in the ${name} box, then ⏭ for the next song` : '';
    $('full-hint').hidden = ['ytmusic', 'youtube', 'apple', 'deezer'].includes(service);
    $('yt-queue').hidden = !(ytMode() && fullSongs.length);
    $('yt-queue').href = 'https://www.youtube.com/watch_videos?video_ids=' + fullSongs.slice(0, 50).map((t) => t.yt).join(',');
    $('yt-queue').textContent = fullSongs.length > 50 ? 'Open first 50 as a YouTube queue ↗' : 'Open as a YouTube queue ↗';
    if (!visible.length) { list.replaceChildren(h('li', { className: 'empty', textContent: 'No songs match these filters.' })); return; }
    list.replaceChildren(...visible.map((t) => {
      const tags = [...new Set([t.genre, t.origin && `${flag(t.origin)} ${countries[t.origin]?.name || t.origin}`, t.lang && (languages[t.lang] || t.lang)].filter(Boolean))].join(' · ');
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
    : service === 'deezer' && t.dz ? `https://widget.deezer.com/widget/dark/track/${t.dz}?autoplay=true` : null);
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
    const pool = Object.keys(index.countries).filter((cc) => countries[cc] && hasData(cc) && cc !== state.cc);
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
    if (state.cc) render();
  }
  $('service-options').replaceChildren(...Object.entries(SERVICES).map(([id, s]) => {
    const input = h('input', { type: 'radio', name: 'service', value: id, checked: id === service });
    input.onchange = () => { service = id; };
    return h('label', {}, input, s.name);
  }));
  $('open-settings').onclick = $('full-hint').onclick = () => $('settings').showModal();
  $('settings').onclose = () => { serviceChosen = true; store.set('wm.service', service); renderService(); };

  // ------------------------------------------------------------------ top bar
  const names = Object.keys(index.countries).map((cc) => [countries[cc]?.name, cc]).filter(([n]) => n).sort();
  $('country-list').replaceChildren(...names.map(([n]) => h('option', { value: n })));
  $('finder').onchange = $('finder').oninput = (e) => {
    const hit = names.find(([n]) => n.toLowerCase() === e.target.value.trim().toLowerCase());
    if (hit) { e.target.value = ''; e.target.blur(); go({ cc: hit[1], city: null }); }
  };
  $('home').onclick = () => go({ cc: null });
  $('close-panel').onclick = () => go({ cc: null });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('settings').open && state.cc) go(state.city ? { city: null } : { cc: null }); });
  addEventListener('hashchange', () => go({ cc: null, city: null, ...readHash() }));
  addEventListener('resize', size);

  // ------------------------------------------------------------------ start
  renderService();
  size();
  go({ ...readHash() }, { animate: false });
})();
