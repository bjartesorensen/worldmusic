// Small shared helpers: polite fetching with retries, pacing, concurrency.
export const UA = 'worldmusic-charts/0.1 (+https://github.com/bjartesorensen/worldmusic)';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fetch with retries on network errors and 5xx/429. Returns the Response (which may be a 4xx). */
export async function fetchRetry(url, { tries = 5, timeout = 30000, headers = {}, ...init } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(timeout) });
      if (res.status < 500 && res.status !== 429) return res;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (e) { lastErr = e; }
    await sleep(1500 * 2 ** i);
  }
  throw new Error(`${url}: ${lastErr?.message}`);
}

export async function getJSON(url, opts) {
  const res = await fetchRetry(url, opts);
  if (!res.ok) { const e = new Error(`${url}: HTTP ${res.status}`); e.status = res.status; throw e; }
  return res.json();
}

/** Run fn over items with a fixed number of workers. */
export async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) { const idx = i++; await fn(items[idx], idx); }
  }));
}

/** Returns a function that resolves no more often than once per `ms`. */
export function pacer(ms) {
  let next = 0;
  return async () => {
    const now = Date.now();
    const wait = Math.max(0, next - now);
    next = Math.max(now, next) + ms;
    if (wait) await sleep(wait);
  };
}
