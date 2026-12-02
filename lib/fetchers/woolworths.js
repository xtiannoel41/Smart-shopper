// Woolworths — live search via the store's own search API.
// Flow: GET the homepage to collect session cookies, then POST
// /apis/ui/Search/products. No API key exists for the public; this uses the
// same endpoints the Woolworths website itself calls.
//
// Honest limitation: Woolworths sits behind Akamai bot protection. From
// some networks (including the datacenter IP this was first tested from)
// the homepage answers 403 "Access Denied" and the search API never
// answers at all. When that happens this fetcher reports `blocked` and
// the app shows no Woolworths price rather than a made-up one. The
// homepage response is used as the gate: a 403 there means the API is
// blocked too, so the search does not hang waiting for it.
const { fetchText, fetchJson, money, promoPct } = require('./http');

const STORE = 'Woolworths';
const SEARCH_URL = (q) => `https://www.woolworths.com.au/shop/search/products?searchTerm=${encodeURIComponent(q)}`;
const BLOCKED_NOTE = 'Woolworths is blocking automated price checks from this network (Akamai "Access Denied"). No price shown — never guessed.';

async function search(query) {
  const sourceUrl = SEARCH_URL(query);
  try {
    // 1. Session cookies from the homepage — also the block detector.
    const home = await fetchText('https://www.woolworths.com.au/', { timeoutMs: 8000 });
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
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'cors',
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

    const list = res.json.Products || res.json.products || res.json.Bundles || [];
    const products = [];
    for (const p of list.slice(0, 8)) {
      const name = p.Name || p.name || p.DisplayName;
      const price = money(p.Price ?? p.price);
      if (!name || !price) continue;
      const wasPrice = money(p.WasPrice ?? p.wasPrice);
      const size = p.PackageSize || p.packageSize || p.Size || '';
      products.push({
        store: STORE,
        name: String(name).trim(),
        size: String(size).trim(),
        price,
        wasPrice: wasPrice && wasPrice > price ? wasPrice : null,
        promoPct: promoPct(price, wasPrice),
        onSpecial: Boolean(p.IsOnSpecial ?? p.isOnSpecial) || (wasPrice ? wasPrice > price : false),
        unitPrice: p.CupPrice ? String(p.CupPrice) : (p.UnitPrice ? String(p.UnitPrice) : null),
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
