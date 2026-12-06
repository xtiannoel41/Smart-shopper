// Smart Shopper — standalone server.
// Node + Express, file storage, no Muse runtime involved.
// Run: npm install && npm start   (then open http://localhost:3000)
require('dotenv').config();
const path = require('path');
const express = require('express');
const store = require('./lib/store');
const { searchAll, resolveBarcode, isBarcodeQuery, validBarcode } = require('./lib/prices');
const { findSimilarItem } = require('./lib/similar');
const { findSnapshot, snapshotUsable, recordSnapshot, snapshotToResult, dayKey } = require('./lib/snapshot');
const { buildChecklistPdf, listAsText } = require('./lib/pdf');
const mailer = require('./lib/mailer');

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Privacy by construction: no analytics, no tracking scripts, no ads,
// no third-party resources of any kind. The browser loads only files
// served from this server (the barcode library is vendored locally under
// /vendor, as are TensorFlow.js and the COCO-SSD object model under
// /vendor/tfjs, /vendor/coco-ssd and /model). The only things that ever
// leave this server are (1) product search queries sent to the four
// stores' own public pages, and (2) the PDF checklist email, sent to the
// user's own address only when they tap the Email PDF button. No location,
// contacts, microphone, notification or any other permission is ever
// requested by the server or the page.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
// Barcode scanner library (vendored from node_modules, served locally).
app.use('/vendor', express.static(path.join(__dirname, 'node_modules', '@zxing', 'library', 'umd')));
// On-device object identification: TensorFlow.js + COCO-SSD, vendored
// from node_modules and served locally. The model files live under
// public/model/coco-ssd and are served by the static route above.
// Nothing is fetched from a CDN at runtime.
app.use('/vendor/tfjs', express.static(path.join(__dirname, 'node_modules', '@tensorflow', 'tfjs', 'dist')));
app.use('/vendor/coco-ssd', express.static(path.join(__dirname, 'node_modules', '@tensorflow-models', 'coco-ssd', 'dist')));

const SHOPS = ['ALDI', 'Woolworths', 'Coles', 'IGA'];

function listTotals(list) {
  const byShop = {};
  for (const shop of SHOPS) byShop[shop] = { items: [], subtotal: 0 };
  for (const item of list) {
    const shop = SHOPS.includes(item.shop) ? item.shop : 'Woolworths';
    byShop[shop].items.push(item);
    byShop[shop].subtotal += (item.price || 0) * (item.qty || 1);
  }
  const total = list.reduce((s, i) => s + (i.price || 0) * (i.qty || 1), 0);
  // Saving vs buying everything at the single most expensive store that
  // carries every item is unknowable without full price data; instead the
  // saving shown is vs the most expensive single-shop subtotal among the
  // shops actually used — a conservative, honest figure.
  const used = SHOPS.filter((s) => byShop[s].items.length);
  const singleStoreTotals = {};
  for (const shop of used) {
    // If every item were bought at this shop at the price recorded for it
    // (only valid where the item was priced at that shop); items not
    // priced at a shop are excluded from that shop's total.
    let sum = 0;
    let complete = true;
    for (const item of list) {
      const priced = (item.prices || {})[shop];
      if (priced == null) { complete = false; break; }
      sum += priced * (item.qty || 1);
    }
    if (complete) singleStoreTotals[shop] = Math.round(sum * 100) / 100;
  }
  const bestSingle = Object.values(singleStoreTotals).sort((a, b) => a - b)[0];
  const saving = bestSingle != null ? Math.max(0, Math.round((bestSingle - total) * 100) / 100) : 0;
  return { byShop, total: Math.round(total * 100) / 100, saving, singleStoreTotals };
}

// ---------- Search ----------
// A typed search first checks the cut-off snapshot: a price for that
// exact item checked at or after the last Finalize is reused immediately
// — no live search. Otherwise exactly one live check runs (searchAll),
// and its result replaces the snapshot for that item. A mis-read barcode
// never matches a snapshot; the live path below refuses it as before.
app.get('/api/search', async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) return res.status(400).json({ error: 'Missing search query (?q=...)' });
  // Auto-add is ON by default; the app sends autoAdd=0 when the user
  // switches the "Auto-add cheapest to list" toggle off.
  const autoAddParam = String(req.query.autoAdd ?? '1').toLowerCase();
  const autoAddOn = autoAddParam !== '0' && autoAddParam !== 'false' && autoAddParam !== 'off';
  const d = store.data;
  // A barcode query is a number, not words: it can only match a
  // snapshot keyed by that exact barcode, never a name.
  const snap = (!isBarcodeQuery(query) || validBarcode(query))
    ? findSnapshot(d, isBarcodeQuery(query) ? { query, barcode: query } : { query })
    : null;
  if (snap && snapshotUsable(snap, d.lastFinalizeAt)) {
    const result = snapshotToResult(snap, query);
    result.autoAdd = { status: 'none' };
    if (autoAddOn) result.autoAdd = autoAddVerdict(result, 'snapshot');
    d.recent = [query, ...d.recent.filter((r) => r.toLowerCase() !== query.toLowerCase())].slice(0, 10);
    d.history.unshift({
      query,
      fetchedAt: result.fetchedAt,
      snapshot: true,
      tickets: result.tickets.map((t) => ({
        store: t.store,
        status: t.status,
        price: t.product ? t.product.price : null,
        wasPrice: t.product ? t.product.wasPrice : null,
        promoPct: t.product ? t.product.promoPct : null,
        name: t.product ? t.product.name : null,
        source: t.source,
      })),
      verdict: result.verdict,
    });
    d.history = d.history.slice(0, 30);
    store.save();
    return res.json(result);
  }
  try {
    const result = await searchAll(query);
    // Auto-add the cheapest (verdict) item to the list, honouring the
    // same duplicate guard as a manual add: a similar item already on
    // the list is never added twice — the response says so instead.
    result.autoAdd = { status: 'none' };
    if (autoAddOn) result.autoAdd = autoAddVerdict(result, 'live');
    // The live check's result becomes the snapshot for this item, so a
    // later re-entry can reuse it instead of searching again.
    recordSnapshot(d, result, { query });
    // Recent searches + price history (labelled with the fetch time).
    d.recent = [query, ...d.recent.filter((r) => r.toLowerCase() !== query.toLowerCase())].slice(0, 10);
    d.history.unshift({
      query,
      fetchedAt: result.fetchedAt,
      tickets: result.tickets.map((t) => ({
        store: t.store,
        status: t.status,
        price: t.product ? t.product.price : null,
        wasPrice: t.product ? t.product.wasPrice : null,
        promoPct: t.product ? t.product.promoPct : null,
        name: t.product ? t.product.name : null,
        source: t.source,
      })),
      verdict: result.verdict,
    });
    d.history = d.history.slice(0, 30);
    store.save();
    res.json(result);
  } catch (e) {
    console.error('[search]', e);
    res.status(500).json({ error: 'Search failed: ' + e.message });
  }
});

// Shared by the live search and the snapshot path: add the cheapest
// (verdict) item to the list, honouring the same duplicate guard as a
// manual add. priceSource records whether the price came from a live
// check or from the cut-off snapshot, so the UI can label it honestly.
function autoAddVerdict(result, priceSource) {
  if (!result.verdict) return { status: 'none' };
  const ticket = result.tickets.find((t) => t.store === result.verdict.store);
  if (!ticket || !ticket.product) return { status: 'none' };
  const prices = {};
  for (const t of result.tickets) if (t.product) prices[t.store] = t.product.price;
  const p = ticket.product;
  const out = tryAddItem({
    name: p.name,
    shop: ticket.store,
    price: p.price,
    wasPrice: p.wasPrice,
    promoPct: p.promoPct,
    onSpecial: p.onSpecial,
    source: p.source,
    sourceUrl: p.sourceUrl,
    size: p.size,
    prices,
    barcode: p.barcode || null,
    priceCheckedAt: result.fetchedAt,
    priceSource,
  }, false);
  if (out.ok) {
    return { status: 'added', name: out.item.name, shop: out.item.shop, price: out.item.price };
  }
  if (out.duplicate) {
    return { status: 'already', name: p.name, existingShop: out.existing.shop, existingName: out.existing.name, existingPrice: out.existing.price };
  }
  return { status: 'none' };
}

// ---------- Shopping list ----------
// Shared by POST /api/list/add and the search auto-add. Returns
// { ok, item } on success, { duplicate, existing, score } when a
// similar item is already on the list, or { error } when invalid.
function tryAddItem(fields, addAnyway) {
  const { name, shop, price, wasPrice, promoPct, onSpecial, source, sourceUrl, size, prices, qty, barcode, pending, priceCheckedAt, priceSource } = fields || {};
  if (!name || !String(name).trim()) return { error: 'Item name is required' };
  const targetShop = SHOPS.includes(shop) ? shop : 'Woolworths';
  const d = store.data;
  const similar = findSimilarItem(d.list, name);
  if (similar && !addAnyway) return { duplicate: true, existing: similar.item, score: similar.score };
  const item = {
    id: store.uid(),
    name: String(name).trim(),
    shop: targetShop,
    price: typeof price === 'number' ? price : null,
    wasPrice: typeof wasPrice === 'number' ? wasPrice : null,
    promoPct: typeof promoPct === 'number' ? promoPct : null,
    onSpecial: Boolean(onSpecial),
    source: source || null,
    sourceUrl: sourceUrl || null,
    size: size || '',
    prices: prices && typeof prices === 'object' ? prices : {},
    qty: Number.isFinite(qty) && qty > 0 ? Math.floor(qty) : 1,
    // Scanned items: the barcode they were scanned with, and whether
    // they still need pricing. A pending item has no store assignment
    // that means anything yet — Finalize the list gives it one.
    barcode: barcode ? String(barcode).replace(/\D/g, '') : null,
    pending: Boolean(pending),
    finalizedAt: null,
    noPrice: false,
    // When this price was checked, and whether it came from a live
    // check or the cut-off snapshot — Finalize's skip-today rule and
    // the "Price from …" label both read these.
    priceCheckedAt: typeof priceCheckedAt === 'string' && priceCheckedAt ? priceCheckedAt : null,
    priceSource: priceSource === 'snapshot' || priceSource === 'live' ? priceSource : null,
    // True once the user moves the item to a shop by hand — Finalize
    // then keeps that shop instead of moving it to the cheapest.
    manualShop: false,
    addedAt: new Date().toISOString(),
  };
  d.list.push(item);
  store.save();
  return { ok: true, item };
}

app.get('/api/list', (req, res) => {
  res.json({ items: store.data.list, ...listTotals(store.data.list) });
});

app.post('/api/list/add', (req, res) => {
  const out = tryAddItem(req.body || {}, Boolean(req.body && req.body.addAnyway));
  if (out.error) return res.status(400).json({ error: out.error });
  if (out.duplicate) {
    return res.status(409).json({
      error: 'duplicate',
      message: `Already on your list`,
      existing: out.existing,
      score: out.score,
    });
  }
  res.status(201).json({ added: out.item, ...listTotals(store.data.list) });
});

app.post('/api/list/move', (req, res) => {
  const { id, shop } = req.body || {};
  if (!SHOPS.includes(shop)) return res.status(400).json({ error: 'Unknown shop: ' + shop });
  const item = store.data.list.find((i) => i.id === id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  const cheapest = Object.entries(item.prices || {}).sort((a, b) => a[1] - b[1])[0];
  item.shop = shop;
  // A hand move is the user's choice: Finalize keeps this shop instead
  // of moving the item to the cheapest.
  item.manualShop = true;
  if (item.prices && typeof item.prices[shop] === 'number') item.price = item.prices[shop];
  store.save();
  res.json({ moved: item, cheapestShop: cheapest ? cheapest[0] : null, ...listTotals(store.data.list) });
});

app.post('/api/list/remove', (req, res) => {
  const { id } = req.body || {};
  const d = store.data;
  const before = d.list.length;
  d.list = d.list.filter((i) => i.id !== id);
  if (d.list.length === before) return res.status(404).json({ error: 'Item not found' });
  store.save();
  res.json({ removed: id, ...listTotals(d.list) });
});

app.post('/api/list/clear', (req, res) => {
  store.data.list = [];
  store.save();
  res.json({ cleared: true, ...listTotals([]) });
});

// ---------- Fast scan-add ----------
// The all-week flow: a scanned barcode (or a photographed product's
// confirmed name) goes on the list FAST — no four-store price
// comparison. The barcode is resolved to a product name with one quick
// lookup (resolveBarcode); a mis-read barcode is refused with the same
// note as a search, and a barcode no store can tie to a product comes
// back unresolved so the app can ask for the name instead of guessing.
// The price and shop assignment are Finalize's job, not this call's —
// unless the cut-off snapshot already holds a price for this exact item
// checked at or after the last Finalize, in which case the stored price
// is used immediately (labelled with when it was checked) and no live
// search runs. The duplicate guard is the same one manual adds use.
app.post('/api/list/scan-add', async (req, res) => {
  const { barcode, name, size, addAnyway } = req.body || {};
  try {
    let productName = String(name || '').trim();
    let productSize = String(size || '').trim();
    let productBarcode = barcode ? String(barcode).replace(/\D/g, '') : null;
    if (productBarcode) {
      const resolved = await resolveBarcode(productBarcode);
      if (!resolved.ok && resolved.reason === 'misread') {
        return res.status(400).json({ error: 'misread', message: resolved.note });
      }
      if (resolved.ok) {
        productName = resolved.product.name;
        productSize = resolved.product.size || productSize;
      } else if (!productName) {
        return res.status(404).json({
          error: 'unresolved',
          message: 'No product could be matched to this barcode — type the product name instead.',
        });
      }
    }
    if (!productName) return res.status(400).json({ error: 'Item name is required' });
    // Cut-off snapshot: a price for this exact item (by barcode, or by
    // name + size) checked at or after the last Finalize is used
    // immediately — no live search. The item goes on the list already
    // priced, at its cheapest shop, labelled with when it was checked.
    // With no usable snapshot the fast path stands: the item goes on
    // unpriced (pending) and Finalize does the one live check at
    // shopping time — scanning stays fast all week, as designed.
    const d = store.data;
    const snap = findSnapshot(d, { barcode: productBarcode, name: productName, names: [productName], size: productSize });
    if (snap && snapshotUsable(snap, d.lastFinalizeAt)) {
      const ticket = snap.tickets.find((t) => t.store === snap.verdict.store);
      const p = ticket && ticket.product;
      const out = tryAddItem({
        name: productName,
        shop: snap.verdict.store,
        price: snap.verdict.price,
        wasPrice: p ? (p.wasPrice || null) : null,
        promoPct: p ? (p.promoPct || null) : null,
        onSpecial: p ? Boolean(p.onSpecial) : false,
        source: p ? p.source : null,
        sourceUrl: p ? p.sourceUrl : null,
        size: productSize || (p && p.size) || '',
        prices: snap.prices || {},
        barcode: productBarcode,
        priceCheckedAt: snap.fetchedAt,
        priceSource: 'snapshot',
      }, Boolean(addAnyway));
      if (out.error) return res.status(400).json({ error: out.error });
      if (out.duplicate) {
        return res.status(409).json({
          error: 'duplicate',
          message: 'Already on your list',
          name: productName,
          existing: out.existing,
          score: out.score,
        });
      }
      return res.status(201).json({ added: out.item, fromSnapshot: true, checkedAt: snap.fetchedAt, ...listTotals(store.data.list) });
    }
    const out = tryAddItem({
      name: productName,
      size: productSize,
      barcode: productBarcode,
      pending: true,
    }, Boolean(addAnyway));
    if (out.error) return res.status(400).json({ error: out.error });
    if (out.duplicate) {
      return res.status(409).json({
        error: 'duplicate',
        message: 'Already on your list',
        name: productName,
        existing: out.existing,
        score: out.score,
      });
    }
    res.status(201).json({ added: out.item, ...listTotals(store.data.list) });
  } catch (e) {
    console.error('[scan-add]', e);
    res.status(500).json({ error: 'Could not add: ' + e.message });
  }
});

// ---------- Finalize the list ----------
// Pressed when it's time to go shopping: re-checks every item live
// across all four stores (by barcode when the item has one — the same
// searchAll with its barcode name-fallback — otherwise by name), moves
// each item to its cheapest store, refreshes its price, and rebuilds
// the list grouped by shop. Items no store can price stay on the list
// marked "No current price found" — nothing is ever dropped silently.
// Runs as a background job so the phone can watch progress ("Checking
// 3 of 8…") instead of staring at one long request; the list is saved
// after each item, so a restart mid-finalize keeps what's done.
//
// Two speed rules (6 Dec 2026):
//   - Items are checked 4 at a time, not one by one.
//   - A price already checked today is NEVER re-checked: items priced
//     today keep their stored price and shop and are reported as
//     fresh. Only waiting items and items last checked before today
//     get a live check. (An item with no price at all is always
//     re-checked — there is no price to keep.)
// A hand move is respected: an item the user moved to a shop by hand
// stays at that shop, priced at that shop's price. When the run
// completes, lastFinalizeAt is updated — it is the cut-off for snapshot
// pricing until the next Finalize.
let finalizeJob = null;

const FINALIZE_CONCURRENCY = 4;

// True when the item already carries a price checked today (in Chris's
// timezone) — from a search, a snapshot add, or an earlier Finalize.
// priceCheckedAt is preferred; finalizedAt covers items priced before
// this field existed.
function pricedToday(item) {
  const at = item.priceCheckedAt || item.finalizedAt;
  if (!at || item.price == null || item.pending) return false;
  try {
    return dayKey(new Date(at)) === dayKey(new Date());
  } catch (_) {
    return false;
  }
}

async function runFinalize(job) {
  const d = store.data;
  let next = 0;

  async function checkOne(entry) {
    const item = d.list.find((i) => i.id === entry.id);
    job.current = entry.name;
    if (!item) { job.summary.skipped += 1; return; }
    if (pricedToday(item)) { job.summary.fresh += 1; return; }
    const query = item.barcode || item.name;
    try {
      const result = await searchAll(query);
      const prices = {};
      for (const t of result.tickets) if (t.product) prices[t.store] = t.product.price;
      if (result.verdict) {
        // Cheapest shop — unless the user moved it by hand, in which
        // case their shop stands and the price shown is that shop's.
        const targetShop = item.manualShop ? item.shop : result.verdict.store;
        const ticket = result.tickets.find((t) => t.store === targetShop);
        const p = ticket && ticket.product;
        if (p) {
          item.shop = targetShop;
          item.price = p.price;
          item.wasPrice = p.wasPrice || null;
          item.promoPct = p.promoPct || null;
          item.onSpecial = Boolean(p.onSpecial);
          item.source = p.source;
          item.sourceUrl = p.sourceUrl;
          item.size = p.size || item.size || '';
          item.prices = prices;
          item.pending = false;
          item.noPrice = false;
          item.priceCheckedAt = result.fetchedAt;
          item.priceSource = 'live';
          item.finalizedAt = new Date().toISOString();
          // This live check becomes the snapshot for the item, so a
          // later re-entry can reuse it instead of searching again.
          recordSnapshot(d, result, { query, barcode: item.barcode, names: [item.name] });
          job.summary.priced += 1;
        } else {
          // No price at the shop the user picked by hand — keep the
          // shop they chose, but say honestly there is no current
          // price for it there. The item stays on the list.
          item.price = null;
          item.wasPrice = null;
          item.promoPct = null;
          item.onSpecial = false;
          item.prices = {};
          item.pending = true;
          item.noPrice = true;
          item.priceCheckedAt = result.fetchedAt;
          item.priceSource = null;
          item.finalizedAt = new Date().toISOString();
          job.summary.noPrice += 1;
        }
      } else {
        // No store could price it right now — keep the item, keep its
        // old shop, but clear the stale price so the list never shows
        // a price that isn't current.
        item.price = null;
        item.wasPrice = null;
        item.promoPct = null;
        item.onSpecial = false;
        item.prices = {};
        item.pending = true;
        item.noPrice = true;
        item.priceCheckedAt = result.fetchedAt;
        item.priceSource = null;
        item.finalizedAt = new Date().toISOString();
        job.summary.noPrice += 1;
      }
    } catch (e) {
      console.error('[finalize]', item.name, e.message);
      job.summary.skipped += 1;
    }
  }

  async function worker() {
    while (true) {
      const idx = next++;
      if (idx >= job.items.length) return;
      await checkOne(job.items[idx]);
      job.done += 1;
      store.save();
    }
  }

  await Promise.all(Array.from({ length: FINALIZE_CONCURRENCY }, () => worker()));
  // The cut-off for snapshot pricing moves to when this run ran — its
  // START, not its finish, so the prices this run checked (recorded
  // during the run) are at or after the cut-off and stay usable for
  // re-entry until the next Finalize. A finish timestamp would strand
  // every snapshot this run recorded just before the cut-off.
  d.lastFinalizeAt = job.startedAt;
  store.save();
  job.status = 'done';
  job.finishedAt = new Date().toISOString();
}

app.post('/api/list/finalize/start', (req, res) => {
  if (finalizeJob && finalizeJob.status === 'running') {
    return res.json({ jobId: finalizeJob.id, total: finalizeJob.total, done: finalizeJob.done, status: 'running', alreadyRunning: true });
  }
  if (!store.data.list.length) return res.status(400).json({ error: 'Your list is empty — add some items first.' });
  const items = store.data.list.map((i) => ({ id: i.id, name: i.name }));
  finalizeJob = {
    id: 'finalize-' + Date.now(),
    status: 'running',
    total: items.length,
    done: 0,
    current: null,
    items,
    summary: { priced: 0, noPrice: 0, skipped: 0, fresh: 0 },
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  runFinalize(finalizeJob).catch((e) => {
    console.error('[finalize] job failed:', e);
    finalizeJob.status = 'error';
  });
  res.json({ jobId: finalizeJob.id, total: finalizeJob.total, done: 0, status: 'running' });
});

app.get('/api/list/finalize/status', (req, res) => {
  const jobId = String(req.query.id || '');
  if (!jobId) return res.status(400).json({ error: 'Missing job id (?id=...)' });
  if (!finalizeJob || finalizeJob.id !== jobId) return res.status(404).json({ error: 'Finalize job not found' });
  const { id, status, total, done, current, summary, startedAt, finishedAt } = finalizeJob;
  res.json({ jobId: id, status, total, done, current, summary, startedAt, finishedAt, lastFinalizeAt: store.data.lastFinalizeAt });
});

// ---------- Watchlist / recent / history ----------
app.get('/api/watchlist', (req, res) => res.json({ items: store.data.watchlist }));

app.post('/api/watchlist/add', (req, res) => {
  const { query } = req.body || {};
  const q = String(query || '').trim();
  if (!q) return res.status(400).json({ error: 'Query is required' });
  const d = store.data;
  if (!d.watchlist.some((w) => w.query.toLowerCase() === q.toLowerCase())) {
    d.watchlist.push({ id: store.uid(), query: q, addedAt: new Date().toISOString() });
    store.save();
  }
  res.status(201).json({ items: d.watchlist });
});

app.post('/api/watchlist/remove', (req, res) => {
  const { id } = req.body || {};
  store.data.watchlist = store.data.watchlist.filter((w) => w.id !== id);
  store.save();
  res.json({ items: store.data.watchlist });
});

app.get('/api/recent', (req, res) => res.json({ items: store.data.recent }));
app.get('/api/history', (req, res) => res.json({ items: store.data.history }));

// ---------- Email PDF checklist ----------
app.get('/api/email/status', (req, res) => res.json(mailer.configSummary()));

app.get('/api/email-checklist/pdf', async (req, res) => {
  try {
    const pdf = await buildChecklistPdf(store.data.list);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="weekly-shopping-checklist.pdf"');
    res.send(pdf);
  } catch (e) {
    res.status(500).json({ error: 'Could not build the PDF: ' + e.message });
  }
});

app.post('/api/email-checklist', async (req, res) => {
  if (!store.data.list.length) return res.status(400).json({ error: 'Your list is empty — add some items first.' });
  try {
    const pdf = await buildChecklistPdf(store.data.list);
    const text = listAsText(store.data.list);
    const result = await mailer.sendChecklist({ pdfBuffer: pdf, textBody: text });
    res.json({ sent: true, to: process.env.EMAIL_TO, messageId: result.messageId, at: new Date().toISOString() });
  } catch (e) {
    if (e.code === 'EMAIL_NOT_CONFIGURED') {
      return res.status(409).json({ error: e.message, configured: false });
    }
    console.error('[email]', e);
    res.status(500).json({ error: 'Email failed: ' + e.message });
  }
});

// ---------- Health ----------
app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString(), emailConfigured: mailer.isConfigured() }));

app.listen(PORT, () => {
  console.log(`Smart Shopper standalone running at http://localhost:${PORT}`);
  console.log(`Data file: ${store.DATA_FILE}`);
  console.log(`Email configured: ${mailer.isConfigured() ? 'yes' : 'no (set SMTP_* in .env — see README)'}`);
});
