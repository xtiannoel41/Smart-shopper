// IGA — live prices from IGA Shop Online (igashop.com.au), for one store.
// IGA prices vary by store, so this fetcher is pinned to the user's local
// store: IGA Jubilee, Wyndham Vale VIC 3024 (retailerStoreId 227615),
// the closest IGA Shop Online store to Manor Lakes that offers delivery
// and pickup. Found via the site's own store finder:
//   GET /api/storefront/near/{latitude}/{longitude}/{km}/{n}/stores
// To change the store, find its retailerStoreId from that endpoint and
// replace RETAILER_STORE_ID below.
//
// Flow: GET the storefront search API through igashop.com.au's own
// /api/storefront proxy — the same endpoint the website itself calls.
// No login is needed and no cookies are required; a plain browser-like
// request works from a datacentre network (verified Dec 3 2026).
//
// Prices are that store's IGA Shop Online prices, labelled with the
// store name in the ticket note. Specials come through as priceSource
// "tpr" with a was-price. When the API fails, the fetcher reports an
// error or not_found — never a guessed price.
const { fetchJson, money, promoPct } = require('./http');

const STORE = 'IGA';
const RETAILER_STORE_ID = '227615';
const STORE_NAME = 'IGA Jubilee, Wyndham Vale';
const STORE_POSTCODE = '3024';
const SEARCH_URL = (q) => `https://www.igashop.com.au/search?q=${encodeURIComponent(q)}`;
const API_URL = (q) => `https://www.igashop.com.au/api/storefront/stores/${RETAILER_STORE_ID}/search?q=${encodeURIComponent(q)}&take=8&skip=0&misspelling=true`;
const NOTE = `Prices from IGA Shop Online — ${STORE_NAME} (${STORE_POSTCODE}). IGA prices vary by store.`;

function sizeLabel(unitOfSize) {
  if (!unitOfSize || unitOfSize.size == null) return '';
  const abbr = unitOfSize.abbreviation || '';
  if (!abbr) return '';
  // API returns lowercase "l"; display the usual "L" for litres.
  const display = { l: 'L', ml: 'ml', g: 'g', kg: 'kg' }[abbr.toLowerCase()] || abbr;
  return `${unitOfSize.size}${display}`;
}

async function search(query) {
  const sourceUrl = SEARCH_URL(query);
  try {
    const res = await fetchJson(API_URL(query), {
      timeoutMs: 12000,
      headers: { referer: 'https://www.igashop.com.au/' },
    });
    if (!res.ok || !res.json || !Array.isArray(res.json.items)) {
      return {
        store: STORE, status: 'error', products: [], source: sourceUrl, note: NOTE,
        error: `IGA Shop Online search returned HTTP ${res.status}`,
      };
    }

    const products = [];
    for (const p of res.json.items) {
      if (p.available === false) continue;
      const name = p.name;
      const price = money(p.priceNumeric ?? p.wholePrice);
      if (!name || !price) continue;
      const size = sizeLabel(p.unitOfSize);
      const wasPrice = money(p.wasPriceNumeric ?? p.wasWholePrice);
      const onSpecial = p.priceSource ? String(p.priceSource).toLowerCase() !== 'regular' : false;
      products.push({
        store: STORE,
        name: size ? `${String(name).trim()} ${size}` : String(name).trim(),
        size,
        price,
        wasPrice: wasPrice && wasPrice > price ? wasPrice : null,
        promoPct: promoPct(price, wasPrice),
        onSpecial: onSpecial || (wasPrice ? wasPrice > price : false),
        unitPrice: p.pricePerUnit ? String(p.pricePerUnit) : null,
        barcode: null, // IGA sku is an internal store code, not a barcode.
        image: p.image && typeof p.image.default === 'string' && p.image.default.startsWith('http')
          ? p.image.default
          : null,
        source: 'iga.com.au',
        sourceUrl,
      });
      if (products.length >= 4) break;
    }

    return products.length
      ? { store: STORE, status: 'ok', products, source: sourceUrl, note: NOTE }
      : { store: STORE, status: 'not_found', products: [], source: sourceUrl, note: NOTE };
  } catch (e) {
    return { store: STORE, status: 'error', products: [], source: sourceUrl, note: NOTE, error: `IGA fetch failed: ${e.message}` };
  }
}

module.exports = { search, STORE };
