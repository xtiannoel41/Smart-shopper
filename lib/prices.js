// Search orchestrator: fetches live prices from all four stores in
// parallel, applies the like-for-like size guard, and builds the
// "Buy it at ..." verdict. Every price here was fetched at search time
// from the store's own public pages — nothing is cached or invented.
const { parseSize, sameSize, sizeKey } = require('./sizes');
const { similarity, tokens, formWordPenalty } = require('./similar');
const { findAlternatives } = require('./alternatives');
const woolworths = require('./fetchers/woolworths');
const coles = require('./fetchers/coles');
const aldi = require('./fetchers/aldi');
const iga = require('./fetchers/iga');

const FETCHERS = [woolworths, coles, aldi, iga];
const SEARCH_TIMEOUT_MS = 30000;

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve({ store: 'unknown', status: 'error', products: [], error: 'Search timed out' }), ms)),
  ]);
}

// A store's ticket is the product whose name best matches the search
// words — never just the first thing the store's page returned. The
// stores mix related/recommended products into their search pages (and
// their own search is fuzzy: ALDI matched "20" in "Top 20" chips for a
// "Glen 20" search), so without this a handwash can show up as Coles'
// answer for a disinfectant spray. A product that shares no meaningful
// word with the search is dropped entirely — that store then reports
// not_found rather than a wrong category. Own-brand alternatives still
// pass: they share the product-type words with the search ("laundry",
// "liquid"), just not the brand. If the search itself has no meaningful
// words, fall back to the store's first product.
//
// Form guard: a product carrying a form word the search did not ask for
// (paste, minced, powder, ...) is a different category from the plain
// product, so it ranks below every plain match no matter how cheap or
// how similar it scores — a GARLIC search must show a garlic head, not
// garlic paste or minced garlic, and the cheapest verdict is then worked
// out from the plain matches only. When the search itself names the form
// ("garlic paste") there is no penalty.
function bestProduct(result, query) {
  if (!result || !result.products || !result.products.length) return null;
  if (!tokens(query).length) return result.products[0];
  let best = null;
  let bestScore = 0;
  let bestPenalty = Infinity;
  for (const p of result.products) {
    const score = similarity(query, p.name);
    const penalty = formWordPenalty(query, p.name);
    if (penalty < bestPenalty || (penalty === bestPenalty && score > bestScore)) {
      bestPenalty = penalty; bestScore = score; best = p;
    }
  }
  return bestScore > 0 ? best : null;
}

async function searchAll(query) {
  const fetchedAt = new Date().toISOString();
  const settled = await Promise.all(
    FETCHERS.map((f) => withTimeout(f.search(query), SEARCH_TIMEOUT_MS).catch((e) => ({
      store: f.STORE, status: 'error', products: [], error: e.message,
    })))
  );

  // One ticket per store: the store's best match.
  const tickets = [];
  for (const r of settled) {
    const p = bestProduct(r, query);
    if (!p) {
      tickets.push({
        store: r.store,
        status: r.status === 'ok' ? 'not_found' : r.status,
        product: null,
        source: r.source || null,
        sourceUrl: r.source || null,
        note: r.note || null,
        error: r.error || null,
      });
      continue;
    }
    const size = parseSize(`${p.name} ${p.size || ''}`);
    tickets.push({
      store: r.store,
      status: 'ok',
      product: { ...p, sizeParsed: size, sizeKey: sizeKey(size) },
      source: p.source,
      sourceUrl: p.sourceUrl,
      note: r.note || null,
    });
  }

  // Like-for-like size guard: the reference size is the most common
  // normalised size among the tickets that have one. A ticket whose size
  // is known and different is NOT comparable — it can never be ranked
  // cheapest, and the UI flags it "different size".
  const sizeCounts = {};
  for (const t of tickets) {
    if (t.product && t.product.sizeKey) sizeCounts[t.product.sizeKey] = (sizeCounts[t.product.sizeKey] || 0) + 1;
  }
  let referenceSizeKey = null;
  let referenceCount = 0;
  for (const [key, count] of Object.entries(sizeCounts)) {
    if (count > referenceCount) { referenceCount = count; referenceSizeKey = key; }
  }
  for (const t of tickets) {
    if (!t.product) { t.comparable = false; continue; }
    if (!t.product.sizeKey || !referenceSizeKey) { t.comparable = true; continue; }
    t.comparable = t.product.sizeKey === referenceSizeKey;
    t.sizeNote = t.comparable ? null : 'different size';
  }

  const comparable = tickets.filter((t) => t.product && t.comparable);
  comparable.sort((a, b) => a.product.price - b.product.price);
  const cheapest = comparable[0] || null;

  const verdict = cheapest
    ? {
        store: cheapest.store,
        price: cheapest.product.price,
        productName: cheapest.product.name,
        savingVsMostExpensive:
          comparable.length > 1
            ? Math.round((comparable[comparable.length - 1].product.price - cheapest.product.price) * 100) / 100
            : 0,
      }
    : null;

  return {
    query,
    fetchedAt,
    tickets,
    verdict,
    alternatives: findAlternatives(query),
    stores: {
      woolworths: settled[0].status,
      coles: settled[1].status,
      aldi: settled[2].status,
      iga: settled[3].status,
    },
  };
}

module.exports = { searchAll, bestProduct };
