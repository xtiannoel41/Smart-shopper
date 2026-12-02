// Coles — live search by fetching the store's own search page and reading
// the product data embedded in it (the Next.js page data). The page is
// server-rendered, so name, price, was-price and unit price are all in the
// HTML the store itself serves.
const { fetchText, money, promoPct } = require('./http');

const STORE = 'Coles';
const SEARCH_URL = (q) => `https://www.coles.com.au/search/products?q=${encodeURIComponent(q)}`;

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
    const res = await fetchText(sourceUrl, { timeoutMs: 15000 });
    if (!res.ok) {
      return { store: STORE, status: 'error', products: [], source: sourceUrl, error: `Coles search page returned HTTP ${res.status}` };
    }
    const html = res.text;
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

    return products.length
      ? { store: STORE, status: 'ok', products, source: sourceUrl }
      : { store: STORE, status: 'not_found', products: [], source: sourceUrl };
  } catch (e) {
    return { store: STORE, status: 'error', products: [], source: sourceUrl, error: `Coles fetch failed: ${e.message}` };
  }
}

module.exports = { search, STORE };
