// ALDI — best-effort live check.
// ALDI publishes no searchable online price list (its own site says it
// only displays current prices for reduced items), so there is no ALDI
// search API to call. This fetcher checks ALDI's current specials pages
// for the product and only reports a price when one is actually found
// next to a matching product name. When nothing is found it reports
// not_found — the app shows "No current price found" rather than guessing.
const { fetchText, money, promoPct } = require('./http');

const STORE = 'ALDI';
const SEARCH_URL = (q) => `https://www.aldi.com.au/en/special-buys/`;

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{2,}/g, '\n');
}

async function search(query) {
  const sourceUrl = SEARCH_URL(query);
  const qWords = query.toLowerCase().split(/\s+/).filter(Boolean);
  try {
    // ALDI's specials/catalogue landing pages carry the current week's
    // specials with prices. Scan the text for the query words near a price.
    const urls = [
      'https://www.aldi.com.au/en/special-buys/',
      'https://www.aldi.com.au/en/groceries/',
    ];
    const products = [];
    for (const url of urls) {
      const res = await fetchText(url, { timeoutMs: 12000 });
      if (!res.ok) continue;
      const lines = stripTags(res.text).split('\n').map((l) => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lower = line.toLowerCase();
        if (!qWords.every((w) => lower.includes(w))) continue;
        // Look for a $ price on this line or the next two lines.
        for (let j = i; j < Math.min(i + 3, lines.length); j++) {
          const pm = lines[j].match(/\$\s?(\d+(?:\.\d{2})?)/);
          if (pm) {
            const price = money(pm[1]);
            if (price) {
              products.push({
                store: STORE,
                name: line,
                size: '',
                price,
                wasPrice: null,
                promoPct: null,
                onSpecial: true,
                unitPrice: null,
                barcode: null,
                image: null,
                source: 'aldi.com.au',
                sourceUrl: url,
              });
            }
            break;
          }
        }
        if (products.length >= 4) break;
      }
      if (products.length) break;
    }

    return products.length
      ? { store: STORE, status: 'ok', products: products.slice(0, 4), source: sourceUrl }
      : {
          store: STORE,
          status: 'not_found',
          products: [],
          source: sourceUrl,
          note: 'ALDI publishes no searchable online price list — only the current catalogue specials are checked.',
        };
  } catch (e) {
    return { store: STORE, status: 'error', products: [], source: sourceUrl, error: `ALDI fetch failed: ${e.message}` };
  }
}

module.exports = { search, STORE };
