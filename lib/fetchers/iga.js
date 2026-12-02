// IGA — best-effort live check.
// IGA prices vary by store and IGA Shop Online (igashop.com.au) needs a
// store selected before it shows any prices, so there is no single IGA
// price to fetch. This fetcher checks IGA's published weekly specials
// and only reports a price when one is actually found next to a matching
// product name. When nothing is found it reports not_found — the app
// shows "No current price found" rather than guessing a store's price.
const { fetchText, money } = require('./http');

const STORE = 'IGA';
const SEARCH_URL = () => 'https://www.iga.com.au/specials';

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
  const sourceUrl = SEARCH_URL();
  const qWords = query.toLowerCase().split(/\s+/).filter(Boolean);
  try {
    const res = await fetchText('https://www.iga.com.au/specials', { timeoutMs: 12000 });
    if (!res.ok) {
      return {
        store: STORE, status: 'not_found', products: [], source: sourceUrl,
        note: 'IGA prices vary by store — IGA Shop Online needs a store selected before it shows prices.',
      };
    }
    const lines = stripTags(res.text).split('\n').map((l) => l.trim()).filter(Boolean);
    const products = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lower = line.toLowerCase();
      if (!qWords.every((w) => lower.includes(w))) continue;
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
              source: 'iga.com.au',
              sourceUrl,
            });
          }
          break;
        }
      }
      if (products.length >= 4) break;
    }

    return products.length
      ? { store: STORE, status: 'ok', products: products.slice(0, 4), source: sourceUrl }
      : {
          store: STORE, status: 'not_found', products: [], source: sourceUrl,
          note: 'IGA prices vary by store — IGA Shop Online needs a store selected before it shows prices.',
        };
  } catch (e) {
    return { store: STORE, status: 'error', products: [], source: sourceUrl, error: `IGA fetch failed: ${e.message}` };
  }
}

module.exports = { search, STORE };
