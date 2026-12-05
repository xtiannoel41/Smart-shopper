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

// A barcode search is a number, not words. Two rules, mirroring the
// Muse app's fix for the same bug (a scanned coffee barcode resolving
// to peanut butter because the raw number was price-searched as text):
//   1. The check digit must add up. A scanned number that fails it was
//      mis-read — searching it anyway can only return some other
//      product, so the search is refused outright with a note saying so.
//   2. A store may only answer a barcode search with the product whose
//      barcode field is that exact number. A product whose barcode
//      field is present but different is dropped; a product with no
//      barcode recorded keeps the store's own match (the store searched
//      the number itself), as before.
const BARCODE_RE = /^\d{8,14}$/;

function isBarcodeQuery(query) {
  return BARCODE_RE.test(String(query || '').trim());
}

function digitsOnly(s) {
  return String(s || '').replace(/\D/g, '');
}

// EAN/UPC/GTIN check digit: from the right, the digit next to the check
// digit counts x3, then x1, x3, ... ; the check digit is (10 - sum % 10)
// % 10. Same rule for 8, 12, 13 and 14 digit codes.
function validBarcode(code) {
  const d = digitsOnly(code);
  if (!/^\d{8,14}$/.test(d)) return false;
  const check = Number(d[d.length - 1]);
  let sum = 0;
  for (let i = d.length - 2, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) {
    sum += Number(d[i]) * w;
  }
  return (10 - (sum % 10)) % 10 === check;
}

function barcodeMatches(product, query) {
  if (!product || !product.barcode) return true;
  return digitsOnly(product.barcode) === digitsOnly(query);
}

const BARCODE_MISREAD_NOTE =
  "That barcode doesn't add up — it was probably mis-read. Try scanning again, or search by the product name instead.";

// Words of a name with size tokens dropped but marketing words kept
// ("classic", "light", ...), so a variant word still counts as a word.
// Used only by the barcode fallback's name comparison.
function rawNameWords(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !/^\d+(\.\d+)?(kg|g|l|ml|pk|pack|x)?$/.test(w));
}

// A name-search candidate is the same product the barcode resolved to
// only when it is an exact match under the codebase's own definition of
// "same name": identical meaningful tokens (similarity 1 — tokens()
// already drops stop words like "classic"/"light" and size tokens), no
// extra distinguishing word either way (the raw words, sizes aside, must
// be a subset in one direction — this is what keeps a "Light" or
// "Robust" variant out when the only difference is a word tokens()
// drops), and the same pack size, which must be parseable on both sides.
// Coles needs this: its search page carries no barcode field at all, and
// it names the Classic 750mL simply "Cobram Estate Extra Virgin Olive
// Oil 750mL", so a literal string comparison against Woolworths'
// "… Classic … 750mL" can never match it — while the Light and Robust
// 750mL bottles at the same price must still be refused.
function acceptBarcodeFallback(products, query, resolvedProduct) {
  if (!products || !products.length) return null;
  const resolvedSize = parseSize(`${resolvedProduct.name} ${resolvedProduct.size || ''}`);
  const resolvedRaw = rawNameWords(resolvedProduct.name);
  const isSubset = (a, b) => a.every((w) => b.includes(w));
  let best = null;
  let bestScore = 0;
  for (const p of products) {
    if (p.barcode) {
      if (digitsOnly(p.barcode) !== digitsOnly(query)) continue;
    } else {
      if (similarity(resolvedProduct.name, p.name) !== 1) continue;
      const candidateRaw = rawNameWords(p.name);
      if (!isSubset(candidateRaw, resolvedRaw) && !isSubset(resolvedRaw, candidateRaw)) continue;
      const pSize = parseSize(`${p.name} ${p.size || ''}`);
      if (!resolvedSize || !pSize) continue; // no size to check against — refuse rather than guess
      if (!sameSize(resolvedSize, pSize)) continue;
    }
    const score = similarity(resolvedProduct.name, p.name);
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best;
}

// Barcode fallback: a store's own search does not always match a bare
// number — Coles returns nothing for a barcode it stocks. Once any store
// has resolved the barcode to a product name, re-search the stores whose
// barcode-number search came back "not_found" by that name, accepting
// only an exact barcode match (or, where the store records no barcode,
// the exact name + size match above). A blocked or errored store is left
// as it was: its name search would hit the same gate.
async function barcodeFallback(firstPass, settled, query) {
  const exact = firstPass.find((fp) => fp.product && fp.product.barcode && barcodeMatches(fp.product, query));
  const resolved = exact || firstPass.find((fp) => fp.product);
  if (!resolved) return;
  const nameQuery = resolved.product.name;
  const retryIdx = [];
  firstPass.forEach((fp, i) => {
    // A search that ran fine but matched nothing reports 'ok' (with no
    // product) or 'not_found' — both mean "no match", and both get a
    // second try by name. 'blocked'/'error' mean the search itself
    // failed, so those stores stay as they were.
    if (!fp.product && (fp.result.status === 'ok' || fp.result.status === 'not_found')) retryIdx.push(i);
  });
  if (!retryIdx.length) return;
  const results = await Promise.all(
    retryIdx.map((i) =>
      withTimeout(FETCHERS[i].search(nameQuery), SEARCH_TIMEOUT_MS).catch((e) => ({
        store: FETCHERS[i].STORE, status: 'error', products: [], error: e.message,
      }))
    )
  );
  results.forEach((rr, k) => {
    const i = retryIdx[k];
    const accepted = acceptBarcodeFallback(rr.products, query, resolved.product);
    if (accepted) {
      const result = { ...rr, status: 'ok', note: `Barcode match — ${rr.store} lists this product under the scanned barcode.` };
      firstPass[i] = { result, product: accepted };
      settled[i] = result;
    } else if (rr.status === 'blocked' || rr.status === 'error') {
      // The name search hit the same wall — say so honestly instead of
      // leaving the store as "not found".
      firstPass[i] = { result: rr, product: null };
      settled[i] = rr;
    }
    // Otherwise the store genuinely has no match for the name either;
    // keep the original not_found ticket.
  });
}

// Fast barcode resolution for scan-add: turn a scanned number into a
// product name WITHOUT running the full four-store price comparison.
// All four stores are asked for the number in parallel (short timeout),
// and the answer is the first product tied to that exact barcode —
// preferring a product whose barcode field matches, then a store's own
// first-product match for the number (a store with no barcode field
// keeps its own match, the same rule searchAll uses). A mis-read number
// is refused before any fetch, and a number no store can tie to a
// product resolves to nothing — the caller then asks the user to type
// the name instead of guessing.
const RESOLVE_TIMEOUT_MS = 8000;

async function resolveBarcode(code) {
  const digits = digitsOnly(code);
  if (!validBarcode(digits)) {
    return { ok: false, reason: 'misread', note: BARCODE_MISREAD_NOTE };
  }
  const rawPromises = FETCHERS.map((f) =>
    withTimeout(f.search(digits), RESOLVE_TIMEOUT_MS).catch((e) => ({
      store: f.STORE, status: 'error', products: [], error: e.message,
    }))
  );
  // First exact-barcode match wins — no waiting for the slowest store
  // (ALDI's site alone can take ~6s; Woolworths usually answers in
  // ~2–3s). A branch that finds no exact match never settles, so the
  // race also ends when every store has answered.
  const exactPromises = rawPromises.map((rp) =>
    rp.then((r) => {
      if (!r.products) return null;
      const p = r.products.find((x) => x.barcode && digitsOnly(x.barcode) === digits);
      return p ? { name: p.name, size: p.size || '', barcode: digits, source: p.source, sourceUrl: p.sourceUrl } : null;
    })
  );
  const firstExact = await Promise.race([
    ...exactPromises.map((p) => p.then((v) => (v === null ? new Promise(() => {}) : v))),
    Promise.all(rawPromises).then(() => null),
  ]);
  if (firstExact) return { ok: true, product: firstExact };
  const settled = await Promise.all(rawPromises);
  // Pass 2: the store's own match for the number (its search returned
  // this product for the number, and it records no barcode to check).
  for (const r of settled) {
    const p = bestProduct(r, digits);
    if (p && barcodeMatches(p, digits)) {
      return { ok: true, product: { name: p.name, size: p.size || '', barcode: digits, source: p.source, sourceUrl: p.sourceUrl } };
    }
  }
  return { ok: false, reason: 'not_found' };
}

function barcodeMisreadResult(query) {
  const fetchedAt = new Date().toISOString();
  const stores = ['Woolworths', 'Coles', 'ALDI', 'IGA'];
  return {
    query,
    fetchedAt,
    tickets: stores.map((store) => ({
      store,
      status: 'not_found',
      product: null,
      source: null,
      sourceUrl: null,
      note: BARCODE_MISREAD_NOTE,
      comparable: false,
    })),
    verdict: null,
    alternatives: [],
    stores: { woolworths: 'not_found', coles: 'not_found', aldi: 'not_found', iga: 'not_found' },
  };
}

async function searchAll(query) {
  // Rule 1: never price-search a mis-read barcode.
  if (isBarcodeQuery(query) && !validBarcode(query)) {
    return barcodeMisreadResult(query);
  }
  const fetchedAt = new Date().toISOString();
  const settled = await Promise.all(
    FETCHERS.map((f) => withTimeout(f.search(query), SEARCH_TIMEOUT_MS).catch((e) => ({
      store: f.STORE, status: 'error', products: [], error: e.message,
    })))
  );

  // Provisional best product per store, with the barcode rule applied.
  const firstPass = settled.map((r) => {
    let p = bestProduct(r, query);
    // Rule 2: a barcode search may only be answered by the product
    // carrying that exact barcode.
    if (p && isBarcodeQuery(query) && !barcodeMatches(p, query)) p = null;
    return { result: r, product: p };
  });

  // Barcode fallback: a store's own search does not always match a bare
  // number (Coles returns nothing for a barcode it stocks). Once any
  // store has resolved the barcode to a product name, re-search the
  // stores that came back empty by that name.
  if (isBarcodeQuery(query)) {
    await barcodeFallback(firstPass, settled, query);
  }

  // One ticket per store: the store's best match.
  const tickets = [];
  for (const { result: r, product: p } of firstPass) {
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

module.exports = { searchAll, bestProduct, isBarcodeQuery, validBarcode, barcodeMatches, acceptBarcodeFallback, rawNameWords, resolveBarcode };
