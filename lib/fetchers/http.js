// Shared HTTP helper for the store fetchers.
// Every price shown by this app comes from a live fetch at search time.
// There is no price cache: a failed or empty fetch is reported as
// "No current price found", never papered over with an old price.
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Optional proxy support (e.g. COLES_PROXY_URL): when a fetcher passes a
// proxyUrl, requests go through undici's ProxyAgent so the store sees a
// residential exit instead of the datacentre IP. With no proxyUrl the
// behaviour is exactly as before — plain direct fetch. Agents are cached
// per URL; a bad proxy surfaces as a normal fetch failure, never a crash.
const proxyAgents = new Map();
function dispatcherFor(proxyUrl) {
  if (!proxyUrl) return undefined;
  if (!proxyAgents.has(proxyUrl)) {
    const { ProxyAgent } = require('undici');
    proxyAgents.set(proxyUrl, new ProxyAgent(proxyUrl));
  }
  return proxyAgents.get(proxyUrl);
}

async function fetchText(url, { headers = {}, timeoutMs = 12000, proxyUrl = null } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'user-agent': UA, accept: 'text/html,application/json,*/*;q=0.8', 'accept-language': 'en-AU,en;q=0.9', ...headers },
      redirect: 'follow',
      ...(proxyUrl ? { dispatcher: dispatcherFor(proxyUrl) } : {}),
    });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, { headers = {}, timeoutMs = 12000, method = 'GET', body = null } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      method,
      headers: {
        'user-agent': UA,
        accept: 'application/json, text/plain, */*',
        'accept-language': 'en-AU,en;q=0.9',
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'follow',
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
    return { status: res.status, ok: res.ok, json, text, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

function money(v) {
  const n = typeof v === 'string' ? parseFloat(v.replace(/[^0-9.]/g, '')) : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

// Promo % off from a shelf price and a was-price. Returns null when there
// is no genuine was-price to compare against.
function promoPct(price, wasPrice) {
  if (!price || !wasPrice || wasPrice <= price) return null;
  return Math.round(((wasPrice - price) / wasPrice) * 100);
}

module.exports = { fetchText, fetchJson, money, promoPct, UA };
