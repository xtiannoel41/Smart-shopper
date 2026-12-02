// ALDI — live check against ALDI's own product search page.
// aldi.com.au/results?q=<query> is server-rendered (Nuxt) and lists real
// products with prices, so the search page itself is the price source.
// The page is fronted by Akamai: with only a User-Agent it answers 403
// "Access Denied", so the request is sent with the full desktop Chrome
// header set (the same set that got Woolworths past Akamai). If the page
// is still refused the fetcher reports `blocked` and falls back to the
// specials pages; when nothing is found anywhere it reports not_found —
// the app shows "No current price found" rather than guessing.
const { fetchText, money, promoPct } = require('./http');

const STORE = 'ALDI';
const SEARCH_URL = (q) => `https://www.aldi.com.au/results?q=${encodeURIComponent(q)}`;
const BLOCKED_NOTE = 'ALDI is blocking automated price checks from this network (Akamai "Access Denied"). No price shown — never guessed.';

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

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{2,}/g, '\n');
}

function titleCase(s) {
  const small = new Set(['and', 'of', 'the', 'per', 'for', 'with', 'a', 'an', 'in', 'on', '&']);
  return s
    .toLowerCase()
    .split(/\s+/)
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

// Parse the server-rendered product tiles from a /results page.
// Tile markup (verified against the live page Dec 3 2026):
//   <div class="product-tile" ... title="NAME">
//     <div class="product-tile__brandname">BRAND</div>
//     <div class="product-tile__name"><p>NAME</p></div>
//     <div class="product-tile__comparison-price"><p>($X per 1 kg)</p></div>
//     <div class="base-price ..."><span class="base-price__regular">
//       <span>$X.XX</span><span class="base-price__interval">/1 kg</span>
//     </span></div>
function parseTiles(html, sourceUrl) {
  const products = [];
  const chunks = html.split('<div class="product-tile"');
  for (let i = 1; i < chunks.length; i++) {
    const tile = chunks[i];
    const nameMatch = tile.match(/product-tile__name"[^>]*>\s*<p[^>]*>([^<]+)<\/p>/);
    const priceMatch = tile.match(/base-price__regular">\s*<span>\$\s?([\d,]+\.\d{2})<\/span>/);
    if (!nameMatch || !priceMatch) continue;
    const price = money(priceMatch[1]);
    if (!price) continue;
    const name = nameMatch[1].trim();
    const brandMatch = tile.match(/product-tile__brandname"[^>]*>([\s\S]*?)<\/div>/);
    const brandRaw = brandMatch ? stripTags(brandMatch[1]).trim() : '';
    const brand = brandRaw && !name.toLowerCase().includes(brandRaw.toLowerCase()) ? titleCase(brandRaw) : '';
    const intervalMatch = tile.match(/base-price__interval">([^<]+)<\/span>/);
    const interval = intervalMatch ? intervalMatch[1].trim() : '';
    const compMatch = tile.match(/product-tile__comparison-price"[^>]*>\s*(?:<p>([^<]+)<\/p>)?/);
    const comparison = compMatch && compMatch[1] ? compMatch[1].replace(/^\(|\)$/g, '').trim() : '';
    const imgMatch = tile.match(/<img[^>]+src="(https:\/\/[^"]+)"/);
    products.push({
      store: STORE,
      name: brand ? `${brand} ${name}` : name,
      size: interval.replace(/^\//, '').trim(),
      price,
      wasPrice: null,
      promoPct: null,
      onSpecial: false,
      unitPrice: comparison || (interval ? `$${price.toFixed(2)} ${interval}` : null),
      barcode: null,
      image: imgMatch ? imgMatch[1] : null,
      source: 'aldi.com.au',
      sourceUrl,
    });
    if (products.length >= 8) break;
  }
  // De-dupe by name + price, keeping order.
  const seen = new Set();
  return products.filter((p) => {
    const key = `${p.name}|${p.price}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Fallback: ALDI's specials/catalogue landing pages carry the current
// week's specials with prices. Scan the text for the query words near
// a price. Only used when the search page cannot be read.
async function searchSpecials(query) {
  const qWords = query.toLowerCase().split(/\s+/).filter(Boolean);
  const urls = [
    'https://www.aldi.com.au/en/special-buys/',
    'https://www.aldi.com.au/en/groceries/',
  ];
  const products = [];
  for (const url of urls) {
    const res = await fetchText(url, { timeoutMs: 12000, headers: NAV_HEADERS });
    if (!res.ok) continue;
    const lines = stripTags(res.text).split('\n').map((l) => l.trim()).filter(Boolean);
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
  return products.slice(0, 4);
}

async function search(query) {
  const sourceUrl = SEARCH_URL(query);
  try {
    const res = await fetchText(sourceUrl, {
      timeoutMs: 12000,
      headers: { ...NAV_HEADERS, referer: 'https://www.aldi.com.au/' },
    });

    if (res.ok) {
      const products = parseTiles(res.text, sourceUrl);
      if (products.length) {
        return { store: STORE, status: 'ok', products, source: sourceUrl };
      }
      // Page loaded but no tiles matched: fall through to specials.
      const specials = await searchSpecials(query);
      return specials.length
        ? { store: STORE, status: 'ok', products: specials, source: sourceUrl }
        : { store: STORE, status: 'not_found', products: [], source: sourceUrl };
    }

    // Search page refused (e.g. Akamai 403): specials fallback, then blocked.
    const specials = await searchSpecials(query);
    if (specials.length) {
      return { store: STORE, status: 'ok', products: specials, source: sourceUrl };
    }
    return {
      store: STORE,
      status: 'blocked',
      products: [],
      source: sourceUrl,
      note: BLOCKED_NOTE,
      error: `ALDI search page returned HTTP ${res.status}`,
    };
  } catch (e) {
    return { store: STORE, status: 'error', products: [], source: sourceUrl, error: `ALDI fetch failed: ${e.message}` };
  }
}

module.exports = { search, STORE, parseTiles };
