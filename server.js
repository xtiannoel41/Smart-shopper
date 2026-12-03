// Smart Shopper — standalone server.
// Node + Express, file storage, no Muse runtime involved.
// Run: npm install && npm start   (then open http://localhost:3000)
require('dotenv').config();
const path = require('path');
const express = require('express');
const store = require('./lib/store');
const { searchAll } = require('./lib/prices');
const { findSimilarItem } = require('./lib/similar');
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

// ---------- Search (live prices, fetched at search time) ----------
app.get('/api/search', async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) return res.status(400).json({ error: 'Missing search query (?q=...)' });
  // Auto-add is ON by default; the app sends autoAdd=0 when the user
  // switches the "Auto-add cheapest to list" toggle off.
  const autoAddParam = String(req.query.autoAdd ?? '1').toLowerCase();
  const autoAddOn = autoAddParam !== '0' && autoAddParam !== 'false' && autoAddParam !== 'off';
  try {
    const result = await searchAll(query);
    // Auto-add the cheapest (verdict) item to the list, honouring the
    // same duplicate guard as a manual add: a similar item already on
    // the list is never added twice — the response says so instead.
    result.autoAdd = { status: 'none' };
    if (autoAddOn && result.verdict) {
      const ticket = result.tickets.find((t) => t.store === result.verdict.store);
      if (ticket && ticket.product) {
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
        }, false);
        if (out.ok) {
          result.autoAdd = { status: 'added', name: out.item.name, shop: out.item.shop, price: out.item.price };
        } else if (out.duplicate) {
          result.autoAdd = { status: 'already', name: p.name, existingShop: out.existing.shop, existingName: out.existing.name, existingPrice: out.existing.price };
        }
      }
    }
    // Recent searches + price history (labelled with the fetch time).
    const d = store.data;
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

// ---------- Shopping list ----------
// Shared by POST /api/list/add and the search auto-add. Returns
// { ok, item } on success, { duplicate, existing, score } when a
// similar item is already on the list, or { error } when invalid.
function tryAddItem(fields, addAnyway) {
  const { name, shop, price, wasPrice, promoPct, onSpecial, source, sourceUrl, size, prices, qty } = fields || {};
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
