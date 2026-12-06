// Coles — live search by fetching the store's own search page and reading
// the product data embedded in it (the Next.js page data). The page is
// server-rendered, so name, price, was-price and unit price are all in the
// HTML the store itself serves.
//
// Coles sits behind Imperva. The search page must be fetched with a full
// desktop Chrome header set and the session cookies from a homepage visit
// first — the same approach that got past Woolworths' Akamai gate. With
// only a User-Agent, some networks (e.g. Render's shared egress IPs) get
// a challenge or empty page and no products parse, so the fetcher reports
// not_found even though the request "succeeds". Verified from a datacentre
// network Dec 3 2026: minimal headers work from one host but not from
// Render, so the browser-like flow is used everywhere.
//
// Honest limitation: if Imperva still refuses or challenges the request,
// the fetcher reports `blocked` (or `not_found` with a diagnostic in the
// error field) and the app shows no Coles price rather than a made-up one.
const { fetchText, money, promoPct } = require('./http');

// Optional residential proxy for Coles only (env COLES_PROXY_URL, e.g.
// http://user:pass@host:port). Set it in the hosting dashboard — never in
// chat or in the repo. With no proxy the fetcher behaves exactly as
// before; with one, Coles sees a residential exit and Imperva usually
// lets the checks through. Only Coles traffic ever uses the proxy.
const COLES_PROXY_URL = (process.env.COLES_PROXY_URL || '').trim() || null;

const STORE = 'Coles';
const SEARCH_URL = (q) => `https://www.coles.com.au/search/products?q=${encodeURIComponent(q)}`;
const BLOCKED_NOTE = 'Coles is blocking automated price checks from this network. No price shown — never guessed.';

// Full desktop Chrome header set. Imperva scores the request without
// these, even with a genuine Chrome User-Agent.
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SEC_CH_UA = '"Not/A)Brand";v="8", "Chromium";v="126", "Google Chrome";v="126"';
const NAV_HEADERS = {
  'user-agent': CHROME_UA,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
  'accept-language': 'en-AU,en;q=0.9',
  'sec-ch-ua': SEC_CH_UA,
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'none',
  'sec-fetch-user': '?1',
  'upgrade-insecure-requests': '1',
};

// Walk any JSON tree and collect objects that look like a product:
// a string name plus a numeric price (pricing.now or price).
function collectProducts(node, out, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return;
  if (Array.isArray(node)) {
    for (const item of node) collectProducts(item, out, depth + 1);
    return;
  }
  const name = node.name;
  const pricing = node.pricing || node.priceDetails || null;
  const now = pricing ? money(pricing.now ?? pricing.price) : money(node.price);
  if (typeof name === 'string' && now) {
    const was = pricing ? money(pricing.was) : money(node.wasPrice);
    const unit = pricing && pricing.unit ? pricing.unit : null;
    // Coles supplies a ready-made unit price string ("$1.65/ 1L"); use it
    // when present, otherwise build one from the unit fields.
    let unitPrice = pricing && typeof pricing.comparable === 'string' ? pricing.comparable : null;
    if (!unitPrice) {
      unitPrice = unit && (unit.price || unit.value)
        ? `$${unit.price || unit.value}/${unit.ofMeasureUnits ? '1' + unit.ofMeasureUnits.toUpperCase() : (unit.per || unit.unit || '1')}`
        : (node.unitPrice ? String(node.unitPrice) : null);
    }
    // Shelf label style: brand + name + size, e.g. "Coles Full Cream Milk 3L".
    const brand = String(node.brand || '').trim();
    const size = String(node.size || node.packageSize || '').trim();
    const displayName = [brand, name.trim(), size].filter(Boolean).join(' ');
    const img = Array.isArray(node.imageUris) && node.imageUris[0] && node.imageUris[0].uri
      ? 'https://cdn.productimages.coles.com.au/productimages' + node.imageUris[0].uri
      : null;
    out.push({
      name: displayName,
      price: now,
      wasPrice: was && was > now ? was : null,
      size,
      unitPrice,
      barcode: node.barcode || node.ean || null,
      id: node.id || node.productId || null,
      image: img,
      sponsored: Boolean(node.adId || node.adSource),
    });
    return; // don't descend into a product's children
  }
  for (const key of Object.keys(node)) collectProducts(node[key], out, depth + 1);
}

async function search(query) {
  const sourceUrl = SEARCH_URL(query);
  try {
    // 1. Session cookies from the homepage — also the block detector.
    const home = await fetchText('https://www.coles.com.au/', { timeoutMs: 8000, headers: NAV_HEADERS, proxyUrl: COLES_PROXY_URL });
    if (!home.ok) {
      return { store: STORE, status: 'blocked', products: [], source: sourceUrl, note: BLOCKED_NOTE, error: `Coles homepage returned HTTP ${home.status}` };
    }
    // Imperva answers some networks with a "Pardon Our Interruption"
    // block page served as HTTP 200, so a 200 alone proves nothing.
    if (home.text.includes('Pardon Our Interruption')) {
      return { store: STORE, status: 'blocked', products: [], source: sourceUrl, note: BLOCKED_NOTE, error: 'Coles homepage served the Imperva "Pardon Our Interruption" block page (HTTP 200)' };
    }
    const setCookie = home.headers.getSetCookie ? home.headers.getSetCookie() : [];
    const cookie = setCookie.map((c) => c.split(';')[0]).join('; ');

    // 2. Product search page, as a same-origin navigation carrying the
    // session cookies.
    const res = await fetchText(sourceUrl, {
      timeoutMs: 15000,
      proxyUrl: COLES_PROXY_URL,
      headers: {
        ...NAV_HEADERS,
        'sec-fetch-site': 'same-origin',
        referer: 'https://www.coles.com.au/',
        ...(cookie ? { cookie } : {}),
      },
    });
    if (!res.ok) {
      return { store: STORE, status: 'blocked', products: [], source: sourceUrl, note: BLOCKED_NOTE, error: `Coles search page returned HTTP ${res.status}` };
    }
    const html = res.text;
    // Imperva block page served as HTTP 200 — report it as blocked, not
    // as "no products found".
    if (html.includes('Pardon Our Interruption')) {
      return { store: STORE, status: 'blocked', products: [], source: sourceUrl, note: BLOCKED_NOTE, error: `Coles search page served the Imperva "Pardon Our Interruption" block page (HTTP 200, ${html.length} bytes)` };
    }
    let found = [];

    // Strategy 1: __NEXT_DATA__ JSON blob.
    const nextMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (nextMatch) {
      try {
        const data = JSON.parse(nextMatch[1]);
        collectProducts(data, found);
      } catch (_) { /* fall through to regex */ }
    }

    // Strategy 2: raw JSON fragments in the HTML (pricing objects).
    if (!found.length) {
      const re = /"name"\s*:\s*"((?:[^"\\]|\\.)+)"[^}]{0,400}?"pricing"\s*:\s*\{[^}]*?"now"\s*:\s*([\d.]+)[^}]*?(?:"was"\s*:\s*([\d.]+))?/g;
      let m;
      while ((m = re.exec(html)) && found.length < 30) {
        const name = JSON.parse(`"${m[1]}"`);
        const price = money(m[2]);
        const was = m[3] ? money(m[3]) : null;
        if (name && price) found.push({ name, price, wasPrice: was && was > price ? was : null, size: '', unitPrice: null, barcode: null, id: null });
      }
    }

    // De-duplicate by name + price. Sponsored tiles go last so the
    // store's organic best match leads; keep the first 8.
    const seen = new Set();
    const all = [];
    for (const p of found) {
      const key = `${p.name.toLowerCase()}|${p.price}`;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(p);
    }
    all.sort((a, b) => Number(a.sponsored || false) - Number(b.sponsored || false));
    const products = [];
    for (const p of all) {
      products.push({
        store: STORE,
        name: p.name,
        size: p.size || '',
        price: p.price,
        wasPrice: p.wasPrice || null,
        promoPct: promoPct(p.price, p.wasPrice),
        onSpecial: Boolean(p.wasPrice && p.wasPrice > p.price),
        unitPrice: p.unitPrice || null,
        barcode: p.barcode || null,
        image: p.image || null,
        source: 'coles.com.au',
        sourceUrl,
      });
      if (products.length >= 8) break;
    }

    if (products.length) {
      return { store: STORE, status: 'ok', products, source: sourceUrl };
    }
    // Diagnostic for the live log: what the page actually contained.
    const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || 'no title';
    return {
      store: STORE,
      status: 'not_found',
      products: [],
      source: sourceUrl,
      error: `Coles search page HTTP ${res.status}, ${html.length} bytes, __NEXT_DATA__: ${Boolean(nextMatch)}, title: ${title}`,
    };
  } catch (e) {
    return { store: STORE, status: 'error', products: [], source: sourceUrl, error: `Coles fetch failed: ${e.message}` };
  }
}

module.exports = { search, STORE };
