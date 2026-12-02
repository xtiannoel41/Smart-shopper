// Woolworths — live search via the store's own search API.
// Flow: GET the homepage to collect session cookies, then POST
// /apis/ui/Search/products. No API key exists for the public; this uses the
// same endpoints the Woolworths website itself calls.
//
// The homepage GET must look like a real desktop Chrome navigation: with
// only a User-Agent it answers 403 "Access Denied" from Akamai, but with
// the full Sec-Ch-Ua / Sec-Fetch / Upgrade-Insecure-Requests header set it
// answers 200 and issues the session cookies the search API needs.
// Verified from a datacentre network Dec 3 2026 (homepage 200, search 200).
//
// Honest limitation: if Akamai still refuses the homepage (403) the
// fetcher reports `blocked` and the app shows no Woolworths price rather
// than a made-up one. The homepage response is used as the gate: a 403
// there means the API is blocked too, so the search does not hang waiting
// for it.
//
// Response shape: the API returns `Products` as groups, each holding a
// nested `Products` array of the actual products. The product's
// DisplayName is the clean name ("Dairy Farmers Full Cream Milk 2L");
// Name repeats the brand ("... Full Cream Milk Full Cream Milk").
const { fetchText, fetchJson, money, promoPct } = require('./http');

const STORE = 'Woolworths';
const SEARCH_URL = (q) => `https://www.woolworths.com.au/shop/search/products?searchTerm=${encodeURIComponent(q)}`;
const BLOCKED_NOTE = 'Woolworths is blocking automated price checks from this network (Akamai "Access Denied"). No price shown — never guessed.';

// Full desktop Chrome header set. Akamai refuses the request without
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
const API_HEADERS = {
  'user-agent': CHROME_UA,
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-AU,en;q=0.9',
  'sec-ch-ua': SEC_CH_UA,
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-origin',
};

async function search(query) {
  const sourceUrl = SEARCH_URL(query);
  try {
    // 1. Session cookies from the homepage — also the block detector.
    const home = await fetchText('https://www.woolworths.com.au/', { timeoutMs: 8000, headers: NAV_HEADERS });
    if (!home.ok) {
      return { store: STORE, status: 'blocked', products: [], source: sourceUrl, note: BLOCKED_NOTE, error: `Woolworths homepage returned HTTP ${home.status}` };
    }
    const setCookie = home.headers.getSetCookie ? home.headers.getSetCookie() : [];
    const cookie = setCookie.map((c) => c.split(';')[0]).join('; ');

    // 2. Product search POST.
    const res = await fetchJson('https://www.woolworths.com.au/apis/ui/Search/products', {
      method: 'POST',
      timeoutMs: 12000,
      headers: {
        origin: 'https://www.woolworths.com.au',
        referer: sourceUrl,
        ...API_HEADERS,
        ...(cookie ? { cookie } : {}),
      },
      body: {
        searchTerm: query,
        pageNumber: 1,
        pageSize: 12,
        sortType: 'TraderRelevance',
        location: `/shop/search/products?searchTerm=${encodeURIComponent(query)}`,
        formatObject: '{"name":"Search"}',
        isSpecial: false,
        isMarketplaceProduct: false,
        filters: [],
      },
    });

    if (!res.ok || !res.json) {
      return { store: STORE, status: 'error', products: [], source: sourceUrl, error: `Woolworths search returned HTTP ${res.status}` };
    }

    // Groups each hold a nested Products array; flatten to real products.
    // (Defensive: if the API ever returns flat products, accept those too.)
    const groups = res.json.Products || res.json.products || res.json.Bundles || [];
    const flat = [];
    for (const g of groups) {
      const inner = g.Products || g.products || (g.Price != null || g.Stockcode ? [g] : []);
      for (const p of inner) flat.push(p);
    }

    const products = [];
    for (const p of flat.slice(0, 8)) {
      const name = p.DisplayName || p.Name || p.name;
      const price = money(p.Price ?? p.price);
      if (!name || !price) continue;
      const wasPrice = money(p.WasPrice ?? p.wasPrice);
      const size = p.PackageSize || p.packageSize || p.Size || '';
      const unitPrice = p.CupString
        ? String(p.CupString)
        : (p.CupPrice ? `$${p.CupPrice} / ${p.CupMeasure || '1L'}` : (p.UnitPrice ? String(p.UnitPrice) : null));
      products.push({
        store: STORE,
        name: String(name).trim(),
        size: String(size).trim(),
        price,
        wasPrice: wasPrice && wasPrice > price ? wasPrice : null,
        promoPct: promoPct(price, wasPrice),
        onSpecial: Boolean(p.IsOnSpecial ?? p.isOnSpecial) || (wasPrice ? wasPrice > price : false),
        unitPrice,
        barcode: p.Barcode || p.barcode || null,
        image: (p.SmallImageFile || p.ImageFile || p.image || '').toString().startsWith('http')
          ? (p.SmallImageFile || p.ImageFile || p.image)
          : null,
        source: 'woolworths.com.au',
        sourceUrl,
      });
    }

    return products.length
      ? { store: STORE, status: 'ok', products, source: sourceUrl }
      : { store: STORE, status: 'not_found', products: [], source: sourceUrl };
  } catch (e) {
    return { store: STORE, status: 'error', products: [], source: sourceUrl, error: `Woolworths fetch failed: ${e.message}` };
  }
}

module.exports = { search, STORE };
