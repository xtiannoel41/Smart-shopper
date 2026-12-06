// Cut-off snapshot pricing (6 Dec 2026).
//
// A snapshot is the full stored record of one live price check: all four
// stores' tickets plus the verdict, with the time it was checked. It is
// recorded whenever a live check runs (a typed search, or Finalize
// pricing an item) — never invented, never edited.
//
// The cut-off is the last time Finalize ran (data.lastFinalizeAt). When a
// NEW item is entered — typed search, barcode scan-add, or a confirmed
// photo name — and the app already holds a snapshot for that exact item
// checked at or after the cut-off, the stored price is used immediately
// with its checked date shown, and NO live search runs. Anything older
// than the cut-off (or with no snapshot at all) gets exactly one fresh
// live check, whose result replaces the snapshot. Finalize still
// re-checks everything live before shopping, subject to its own
// skip-today rule.
//
// Matching is strict, because a wrong price is worse than a slow one:
// a barcode matches only its own digits; a query matches only the same
// normalised query; a name matches only the same normalised product
// name, and when both sides carry a pack size those must agree too.
const { parseSize, sameSize } = require('./sizes');
const { findAlternatives } = require('./alternatives');

const MAX_SNAPSHOTS = 100;

function digitsOnly(s) {
  return String(s || '').replace(/\D/g, '');
}

// Normalised lookup key: lower case, punctuation dropped, single spaces.
function normalizeKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

// Calendar-day key in Chris's timezone (Australia/Melbourne), so
// "checked today" means today where he shops, not today on the server.
function dayKey(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Melbourne',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function entryKeys(entry) {
  return Array.isArray(entry.keys) ? entry.keys : [];
}

// Find the snapshot for an exact item. lookup may carry:
//   query   — a typed search string (matches the same normalised query)
//   barcode — scanned digits (matches only that exact barcode)
//   name / names — product name(s) (match the same normalised name)
//   size    — pack size string, checked against the snapshot's size
//             when both sides carry a parseable size.
// Returns the entry or null. A barcode lookup never falls through to a
// name match: the same digits are the same product, anything else is not.
function findSnapshot(data, lookup) {
  const snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
  if (!snapshots.length) return null;
  const wanted = new Set();
  if (lookup.barcode) wanted.add('barcode:' + digitsOnly(lookup.barcode));
  if (lookup.query) wanted.add('query:' + normalizeKey(lookup.query));
  const names = [...(lookup.names || []), ...(lookup.name ? [lookup.name] : [])];
  for (const n of names) {
    const nk = normalizeKey(n);
    if (nk) wanted.add('name:' + nk);
  }
  if (!wanted.size) return null;
  for (const entry of snapshots) {
    let hit = false;
    for (const k of entryKeys(entry)) {
      if (wanted.has(k)) { hit = true; break; }
    }
    if (!hit) continue;
    // Name matches must also agree on pack size when both sides carry
    // one in the SAME unit — a 1kg bag is not the 500g bag, even under
    // the same name. Different units are not comparable (a "12 pack"
    // count against a "700g" weight is the same box of eggs, not a
    // different size), so they never refuse a match on their own.
    const a = parseSize(`${lookup.name || ''} ${lookup.size || ''}`);
    const b = parseSize(`${entry.name || ''} ${entry.size || ''}`);
    if (a && b && a.unit === b.unit && !sameSize(a, b)) continue;
    return entry;
  }
  return null;
}

// A snapshot is usable when it was checked at or after the cut-off (the
// last Finalize). Before any Finalize has ever run there is no cut-off,
// so any stored price counts.
function snapshotUsable(entry, lastFinalizeAt) {
  if (!entry || !entry.fetchedAt) return false;
  if (!lastFinalizeAt) return true;
  return Date.parse(entry.fetchedAt) >= Date.parse(lastFinalizeAt);
}

// Record a live searchAll result as the snapshot for that item. Only
// results with a verdict are stored — a check that found no price
// anywhere is not a price. A newer check for the same item (same query,
// name or barcode) supersedes the old one. Returns the entry or null.
function recordSnapshot(data, result, lookup) {
  if (!result || !result.verdict) return null;
  const tickets = result.tickets || [];
  const prices = {};
  for (const t of tickets) if (t.product) prices[t.store] = t.product.price;
  const verdictTicket = tickets.find((t) => t.store === result.verdict.store);
  const vp = (verdictTicket && verdictTicket.product) || {};
  const keys = new Set();
  if (lookup.barcode) keys.add('barcode:' + digitsOnly(lookup.barcode));
  if (lookup.query) keys.add('query:' + normalizeKey(lookup.query));
  const names = [...(lookup.names || []), ...(lookup.name ? [lookup.name] : []), result.verdict.productName];
  for (const n of names) {
    const nk = normalizeKey(n);
    if (nk) keys.add('name:' + nk);
  }
  if (vp.barcode) keys.add('barcode:' + digitsOnly(vp.barcode));
  if (!keys.size) return null;
  const entry = {
    keys: [...keys],
    query: lookup.query || null,
    name: result.verdict.productName,
    size: vp.size || '',
    barcode: vp.barcode
      ? digitsOnly(vp.barcode)
      : lookup.barcode
        ? digitsOnly(lookup.barcode)
        : null,
    fetchedAt: result.fetchedAt,
    tickets: tickets.map((t) => ({ ...t })),
    verdict: { ...result.verdict },
    prices,
  };
  if (!Array.isArray(data.snapshots)) data.snapshots = [];
  data.snapshots = data.snapshots.filter((e) => !entryKeys(e).some((k) => keys.has(k)));
  data.snapshots.unshift(entry);
  data.snapshots = data.snapshots.slice(0, MAX_SNAPSHOTS);
  return entry;
}

// Rebuild a search-shaped result from a stored snapshot, flagged so the
// UI can label it with when it was checked instead of calling it live.
function snapshotToResult(entry, query) {
  const stores = {};
  for (const t of entry.tickets || []) {
    stores[String(t.store).toLowerCase()] = t.status === 'ok' ? 'ok' : t.status;
  }
  return {
    query: query || entry.query || entry.name,
    fetchedAt: entry.fetchedAt,
    tickets: entry.tickets,
    verdict: entry.verdict,
    alternatives: findAlternatives(query || entry.query || entry.name),
    stores,
    fromSnapshot: true,
    checkedAt: entry.fetchedAt,
  };
}

module.exports = { normalizeKey, dayKey, findSnapshot, snapshotUsable, recordSnapshot, snapshotToResult };
