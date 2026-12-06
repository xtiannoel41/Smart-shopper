// Smart Shopper — standalone frontend (vanilla JS, no framework).
// Talks only to this server's /api. Prices shown here were fetched live
// by the server at search time; a store with no live price shows
// "No current price found".
(function () {
  'use strict';

  const SHOPS = ['ALDI', 'Woolworths', 'Coles', 'IGA'];
  const SHOP_COLOURS = { ALDI: '#1a3a6b', Woolworths: '#125430', Coles: '#e01f26', IGA: '#7a1f2b' };

  const $ = (id) => document.getElementById(id);
  const money = (n) => '$' + Number(n || 0).toFixed(2);

  // Short "6 Dec, 9:41am" label for a stored price's check time — used
  // wherever a price came from the cut-off snapshot instead of a live
  // check, so it is never mistaken for a fresh price.
  function fmtCheckedAt(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) + ', ' +
        d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
    } catch (_) { return ''; }
  }

  let mode = 'list'; // 'list' | 'compare'
  let currentResults = null;
  let pendingAdd = null;
  let onListKeys = new Set();

  async function api(path, opts) {
    const res = await fetch(path, {
      ...opts,
      headers: { 'content-type': 'application/json', ...(opts && opts.headers ? opts.headers : {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || ('Request failed: ' + res.status));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ---------- Mode ----------
  function setMode(m) {
    mode = m;
    $('mode-list').classList.toggle('active', m === 'list');
    $('mode-compare').classList.toggle('active', m === 'compare');
    // In list mode the camera's name button adds the item fast;
    // in compare mode it runs a price check, as before.
    $('camera-search-name').textContent = m === 'list' ? 'Add to list' : 'Search';
  }
  $('camera-search-name').textContent = 'Add to list'; // default mode is list
  $('mode-list').addEventListener('click', () => setMode('list'));
  $('mode-compare').addEventListener('click', () => setMode('compare'));
  $('dlg-list').addEventListener('click', () => { setMode('list'); closeDialog(); $('search-input').focus(); });
  $('dlg-compare').addEventListener('click', () => { setMode('compare'); closeDialog(); $('search-input').focus(); });
  $('dlg-close').addEventListener('click', closeDialog);
  $('dlg-existing').addEventListener('click', () => { closeDialog(); $('list-section').scrollIntoView({ behavior: 'smooth' }); });
  $('dlg-email').addEventListener('click', () => sendEmail($('dlg-status')));
  $('email-pdf-btn').addEventListener('click', () => sendEmail($('list-status')));

  function openDialog() { $('dialog-overlay').hidden = false; refreshDialogList(); }
  function closeDialog() { $('dialog-overlay').hidden = true; }

  async function refreshDialogList() {
    try {
      const data = await api('/api/list');
      const count = data.items.length;
      $('dlg-existing-count').textContent = count + (count === 1 ? ' item' : ' items');
      $('dlg-existing-total').textContent = money(data.total);
    } catch (_) { /* dialog still works without the count */ }
  }

  // ---------- Auto-add cheapest ----------
  // ON by default; remembered on this device. When on, a search adds
  // the cheapest item to the list automatically (server-side, with the
  // duplicate guard); when off, searches behave as before.
  const AUTO_ADD_KEY = 'smart-shopper-auto-add';
  let autoAddOn = true;
  try { autoAddOn = localStorage.getItem(AUTO_ADD_KEY) !== '0'; } catch (_) { /* private mode — stay on */ }
  $('auto-add-toggle').checked = autoAddOn;
  $('auto-add-toggle').addEventListener('change', (e) => {
    autoAddOn = e.target.checked;
    try { localStorage.setItem(AUTO_ADD_KEY, autoAddOn ? '1' : '0'); } catch (_) { /* not stored */ }
  });

  // ---------- Search ----------
  async function doSearch(query) {
    query = (query || $('search-input').value || '').trim();
    if (!query) return;
    $('search-input').value = query;
    const started = Date.now();
    $('search-status').textContent = 'Checking live prices at Woolworths, Coles, ALDI and IGA…';
    $('search-status').className = 'status';
    $('auto-add-status').textContent = '';
    $('search-btn').disabled = true;
    const timer = setInterval(() => {
      $('search-status').textContent = 'Checking live prices… ' + Math.round((Date.now() - started) / 1000) + 's';
    }, 500);
    try {
      const result = await api('/api/search?q=' + encodeURIComponent(query) + '&autoAdd=' + (autoAddOn ? '1' : '0'));
      clearInterval(timer);
      $('search-btn').disabled = false;
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      // A snapshot price is a stored price, not a live one — say when
      // it was checked instead of claiming it was checked live now.
      $('search-status').textContent = result.fromSnapshot
        ? 'Price from ' + fmtCheckedAt(result.checkedAt) + ' — stored price, re-checked at Finalize'
        : 'Prices checked live at ' + new Date(result.fetchedAt).toLocaleTimeString('en-AU') + ' (' + secs + 's)';
      currentResults = result;
      renderResults(result);
      showAutoAddNote(result);
      renderRecent();
      renderHistory();
    } catch (e) {
      clearInterval(timer);
      $('search-btn').disabled = false;
      $('search-status').textContent = 'Search failed: ' + e.message;
      $('search-status').className = 'status error';
    }
  }

  async function showAutoAddNote(result) {
    const el = $('auto-add-status');
    const aa = result && result.autoAdd;
    if (!aa || aa.status === 'none') { el.textContent = ''; return; }
    if (aa.status === 'added') {
      el.textContent = 'Added to your list: ' + aa.shop + ' ' + aa.name + ' ' + money(aa.price) + ' (cheapest)' +
        (result.fromSnapshot ? ' — price from ' + fmtCheckedAt(result.checkedAt) : '');
      el.className = 'status ok';
      // Refresh the list (and the tickets' "On your list" state).
      await loadList();
      if (currentResults) renderResults(currentResults);
    } else if (aa.status === 'already') {
      el.textContent = 'Already on your list under ' + aa.existingShop + '.';
      el.className = 'status';
    }
  }

  $('search-btn').addEventListener('click', () => doSearch());
  $('search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

  function renderResults(result) {
    const verdictEl = $('verdict');
    if (result.verdict) {
      verdictEl.hidden = false;
      verdictEl.innerHTML =
        '<h2>Buy it at ' + esc(result.verdict.store) + ' — ' + money(result.verdict.price) + '</h2>' +
        '<p>' + esc(result.verdict.productName) +
        (result.verdict.savingVsMostExpensive > 0
          ? ' · saves ' + money(result.verdict.savingVsMostExpensive) + ' vs the dearest like-for-like price'
          : '') + '</p>' +
        (result.fromSnapshot
          ? '<p class="snapshot-note">Price from ' + esc(fmtCheckedAt(result.checkedAt)) + ' — re-checked at Finalize</p>'
          : '');
    } else {
      verdictEl.hidden = true;
    }

    const box = $('results');
    box.innerHTML = '';
    for (const t of result.tickets) {
      const card = document.createElement('div');
      if (t.product) {
        const key = t.store + '|' + t.product.name.toLowerCase();
        const onList = onListKeys.has(key);
        const p = t.product;
        card.className = 'ticket' + (result.verdict && result.verdict.store === t.store ? ' cheapest' : '') + (t.comparable === false ? ' not-comparable' : '');
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.innerHTML =
          '<div class="ticket-head"><span><span class="store-dot" style="background:' + (SHOP_COLOURS[t.store] || '#666') + '"></span>' +
          '<span class="store-name">' + esc(t.store) + '</span></span>' +
          '<span class="add-state">' + (onList ? '✓ On your ' + esc(t.store) + ' list' : '＋ Tap to add') + '</span></div>' +
          '<div class="product-name">' + esc(p.name) + '</div>' +
          '<div class="price">' + money(p.price) + '</div>' +
          (p.wasPrice ? '<div class="was">was ' + money(p.wasPrice) + '</div>' : '') +
          (p.promoPct ? '<span class="promo-badge">' + p.promoPct + '% OFF · was ' + money(p.wasPrice) + ', now ' + money(p.price) + '</span>' : '') +
          (result.verdict && result.verdict.store === t.store ? '<span class="cheapest-badge">Cheapest</span>' : '') +
          (t.comparable === false ? '<span class="size-flag">Different size — not compared</span>' : '') +
          (p.unitPrice ? '<div class="was">' + esc(p.unitPrice) + '</div>' : '') +
          '<div class="source">Source: <a href="' + esc(t.sourceUrl) + '" target="_blank" rel="noopener">' + esc(t.source) + '</a></div>';
        card.addEventListener('click', (ev) => { if (ev.target.tagName !== 'A') addFromTicket(t); });
        card.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') addFromTicket(t); });
      } else {
        card.className = 'ticket empty';
        card.innerHTML =
          '<div class="ticket-head"><span><span class="store-dot" style="background:' + (SHOP_COLOURS[t.store] || '#666') + '"></span>' +
          '<span class="store-name">' + esc(t.store) + '</span></span></div>' +
          '<div class="product-name">No current price found</div>' +
          '<div class="source">' + esc(t.note || 'No live price found for this product at search time.') + '</div>' +
          (t.sourceUrl ? '<div class="source">Checked: <a href="' + esc(t.sourceUrl) + '" target="_blank" rel="noopener">' + esc(t.sourceUrl) + '</a></div>' : '');
      }
      box.appendChild(card);
    }

    // Alternatives
    const altBox = $('alternatives');
    if (result.alternatives && result.alternatives.length) {
      altBox.hidden = false;
      const list = $('alternatives-list');
      list.innerHTML = '';
      for (const a of result.alternatives) {
        const row = document.createElement('div');
        row.className = 'alt-card';
        row.innerHTML = '<div><strong>' + esc(a.query) + '</strong><div class="alt-note">' + esc(a.note) + ' · ' + esc(a.brand) + '</div></div>';
        const btn = document.createElement('button');
        btn.className = 'btn-secondary';
        btn.type = 'button';
        btn.textContent = 'Check price';
        btn.addEventListener('click', () => doSearch(a.query));
        row.appendChild(btn);
        list.appendChild(row);
      }
    } else {
      altBox.hidden = true;
    }
  }

  // ---------- Add to list / duplicates ----------
  function pricesMapFromResults() {
    const map = {};
    if (!currentResults) return map;
    for (const t of currentResults.tickets) {
      if (t.product) map[t.store] = t.product.price;
    }
    return map;
  }

  function addFromTicket(ticket) {
    const p = ticket.product;
    if (!p) return;
    const payload = {
      name: p.name,
      shop: ticket.store,
      price: p.price,
      wasPrice: p.wasPrice,
      promoPct: p.promoPct,
      onSpecial: p.onSpecial,
      source: p.source,
      sourceUrl: p.sourceUrl,
      size: p.size,
      prices: pricesMapFromResults(),
      barcode: p.barcode || null,
      // When this price was checked, and whether it was live or from
      // the cut-off snapshot — Finalize's skip-today rule reads this.
      priceCheckedAt: currentResults ? currentResults.fetchedAt : null,
      priceSource: currentResults && currentResults.fromSnapshot ? 'snapshot' : 'live',
    };
    addToList(payload);
  }

  async function addToList(payload, addAnyway) {
    try {
      const data = await api('/api/list/add', { method: 'POST', body: JSON.stringify({ ...payload, addAnyway: Boolean(addAnyway) }) });
      onListKeys.add(payload.shop + '|' + payload.name.toLowerCase());
      pendingAdd = null;
      renderList(data);
      if (currentResults) renderResults(currentResults);
      $('list-status').textContent = 'Added to your ' + payload.shop + ' list.';
      $('list-status').className = 'status ok';
    } catch (e) {
      if (e.status === 409 && e.data && e.data.existing) {
        pendingAdd = payload;
        $('dup-text').textContent = '"' + payload.name + '" is already on your list under ' + e.data.existing.shop +
          ' at ' + money(e.data.existing.price || 0) + '. Add it again, or keep the one you have?';
        $('dup-overlay').hidden = false;
      } else {
        $('list-status').textContent = 'Could not add: ' + e.message;
        $('list-status').className = 'status error';
      }
    }
  }

  $('dup-see-list').addEventListener('click', () => { $('dup-overlay').hidden = true; $('list-section').scrollIntoView({ behavior: 'smooth' }); });
  $('dup-cancel').addEventListener('click', () => { $('dup-overlay').hidden = true; pendingAdd = null; });
  $('dup-add-anyway').addEventListener('click', () => {
    $('dup-overlay').hidden = true;
    if (!pendingAdd) return;
    if (pendingAdd.scanAdd) {
      const { scanAdd: _drop, ...payload } = pendingAdd;
      scanAdd({ ...payload, addAnyway: true });
    } else {
      addToList(pendingAdd, true);
    }
  });

  // ---------- Fast scan-add ----------
  // A scan (or a confirmed photo suggestion) adds the item to the list
  // WITHOUT a price check — the server resolves the barcode to a name
  // with one quick lookup, and Finalize does the pricing at shopping
  // time — unless the cut-off snapshot already holds a price for that
  // exact item, in which case it comes back already priced, labelled
  // with when it was checked. The duplicate guard is the same one
  // manual adds use; "Add it anyway" re-sends this same call with
  // addAnyway.
  async function scanAdd(payload) {
    try {
      const data = await api('/api/list/scan-add', { method: 'POST', body: JSON.stringify(payload) });
      // Pending items have no shop yet, so mark the name under every
      // shop — a later price check then shows it as already on the list
      // whichever shop's ticket it is.
      for (const s of SHOPS) onListKeys.add(s + '|' + data.added.name.toLowerCase());
      renderList(data);
      // A snapshot-priced scan is labelled with when its price was
      // checked; a pending scan still says Finalize will price it.
      $('list-status').textContent = data.fromSnapshot && data.added.priceCheckedAt
        ? 'Added to your list: ' + data.added.name + (data.added.size ? ' ' + data.added.size : '') + ' — price from ' + fmtCheckedAt(data.added.priceCheckedAt) + ' (stored, re-checked at Finalize).'
        : 'Added to your list: ' + data.added.name + (data.added.size ? ' ' + data.added.size : '') + ' — finalise the list before you shop to get its price.';
      $('list-status').className = 'status ok';
      $('search-status').textContent = '';
    } catch (e) {
      if (e.status === 409 && e.data && e.data.existing) {
        pendingAdd = { ...payload, scanAdd: true };
        $('dup-text').textContent = '"' + (e.data.name || payload.name || payload.barcode || 'This item') + '" is already on your list under ' + e.data.existing.shop +
          (e.data.existing.price ? ' at ' + money(e.data.existing.price) : '') + '. Add it again, or keep the one you have?';
        $('dup-overlay').hidden = false;
        $('search-status').textContent = '';
      } else if (e.status === 404 && e.data && e.data.error === 'unresolved') {
        // No store could tie the barcode to a product — ask for the
        // name instead of guessing. Reopen the camera dialog on the
        // manual name box, where the user already is.
        $('search-status').textContent = '';
        openCamera();
        $('camera-manual').hidden = false;
        $('camera-status').textContent = 'No product matched that barcode — type the product name instead.';
        $('camera-status').className = 'status error';
      } else {
        const msg = (e.data && e.data.message) || e.message;
        $('search-status').textContent = 'Could not add: ' + msg;
        $('search-status').className = 'status error';
      }
    }
  }

  // ---------- Finalize the list ----------
  // Re-checks every item live and rebuilds the list by cheapest shop.
  // Runs as a server job; this polls its progress so the screen shows
  // "Checking 3 of 8…" instead of hanging.
  let finalizeTimer = null;
  $('finalize-btn').addEventListener('click', finalizeList);

  async function finalizeList() {
    if ($('finalize-btn').disabled) return;
    $('finalize-btn').disabled = true;
    $('list-status').textContent = 'Starting finalise…';
    $('list-status').className = 'status';
    try {
      const start = await api('/api/list/finalize/start', { method: 'POST', body: '{}' });
      if (start.alreadyRunning) $('list-status').textContent = 'Finalise already running — picking up its progress…';
      pollFinalize(start.jobId);
    } catch (e) {
      $('finalize-btn').disabled = false;
      $('list-status').textContent = 'Could not finalise: ' + e.message;
      $('list-status').className = 'status error';
    }
  }

  async function pollFinalize(jobId) {
    try {
      const s = await api('/api/list/finalize/status?id=' + encodeURIComponent(jobId));
      if (s.status === 'running') {
        $('list-status').textContent = 'Checking ' + s.done + ' of ' + s.total + (s.current ? ' — ' + s.current : '') + '…';
        $('list-status').className = 'status';
        finalizeTimer = setTimeout(() => pollFinalize(jobId), 1000);
        return;
      }
      $('finalize-btn').disabled = false;
      const sum = s.summary || { priced: 0, noPrice: 0, skipped: 0, fresh: 0 };
      $('list-status').textContent = 'Finalised: ' + sum.priced + ' priced at the cheapest shop' +
        (sum.fresh ? ', ' + sum.fresh + ' already priced today' : '') +
        (sum.noPrice ? ', ' + sum.noPrice + ' with no current price' : '') +
        (sum.skipped ? ', ' + sum.skipped + " couldn't be checked" : '') + '.';
      $('list-status').className = 'status ok';
      await loadList();
    } catch (e) {
      $('finalize-btn').disabled = false;
      $('list-status').textContent = 'Finalise check failed: ' + e.message + ' — your list is unchanged, tap Finalize again to retry.';
      $('list-status').className = 'status error';
    }
  }

  // ---------- List rendering ----------
  async function loadList() {
    try {
      const data = await api('/api/list');
      onListKeys = new Set();
      for (const i of data.items) {
        if (i.pending) {
          for (const s of SHOPS) onListKeys.add(s + '|' + i.name.toLowerCase());
        } else {
          onListKeys.add(i.shop + '|' + i.name.toLowerCase());
        }
      }
      renderList(data);
    } catch (e) {
      $('list-status').textContent = 'Could not load your list: ' + e.message;
      $('list-status').className = 'status error';
    }
  }

  function renderList(data) {
    const groupsEl = $('list-groups');
    groupsEl.innerHTML = '';
    const totalEl = $('list-total');
    if (!data.items.length) {
      groupsEl.innerHTML = '<p class="status">Your list is empty — search a product and tap a price to add it.</p>';
      totalEl.hidden = true;
      refreshDialogList();
      return;
    }
    // Items scanned during the week that have no price yet — shown
    // first, on their own, so they never look like a shop's items.
    const pending = data.items.filter((i) => i.pending);
    if (pending.length) {
      const group = document.createElement('div');
      group.className = 'shop-group pending-group';
      group.innerHTML = '<h3><span>⏳ To finalise</span><span class="subtotal">No prices yet</span></h3>';
      for (const item of pending) {
        const row = document.createElement('div');
        row.className = 'list-item';
        const note = item.finalizedAt ? 'No current price found' : 'No price yet — tap Finalize the list to check prices';
        row.innerHTML =
          '<span class="item-name">' + esc(item.name) + (item.size ? ' <span class="pending-size">' + esc(item.size) + '</span>' : '') + (item.qty > 1 ? ' ×' + item.qty : '') + '</span>' +
          '<span class="pending-note">' + esc(note) + '</span>' +
          '<button class="remove-btn" type="button" title="Remove" aria-label="Remove">✕</button>';
        row.querySelector('.remove-btn').addEventListener('click', async () => {
          try {
            const d = await api('/api/list/remove', { method: 'POST', body: JSON.stringify({ id: item.id }) });
            for (const s of SHOPS) onListKeys.delete(s + '|' + item.name.toLowerCase());
            renderList(d);
          } catch (e) {
            $('list-status').textContent = 'Could not remove: ' + e.message;
            $('list-status').className = 'status error';
          }
        });
        group.appendChild(row);
      }
      groupsEl.appendChild(group);
    }
    for (const shop of SHOPS) {
      const g = data.byShop[shop];
      if (!g || !g.items.length) continue;
      const pricedItems = g.items.filter((i) => !i.pending);
      if (!pricedItems.length) continue;
      const group = document.createElement('div');
      group.className = 'shop-group';
      const cheapestShop = Object.entries(data.singleStoreTotals || {}).sort((a, b) => a[1] - b[1])[0];
      group.innerHTML = '<h3><span><span class="store-dot" style="background:' + (SHOP_COLOURS[shop] || '#666') + '"></span>' + esc(shop) +
        '</span><span class="subtotal">Subtotal ' + money(g.subtotal) + '</span></h3>';
      for (const item of pricedItems) {
        const row = document.createElement('div');
        row.className = 'list-item';
        const cheapestPriceShop = Object.entries(item.prices || {}).sort((a, b) => a[1] - b[1])[0];
        let opts = '';
        for (const s of SHOPS) {
          const price = item.prices && typeof item.prices[s] === 'number' ? ' — ' + money(item.prices[s]) : '';
          const tag = cheapestPriceShop && cheapestPriceShop[0] === s ? ' (cheapest)' : '';
          opts += '<option value="' + s + '"' + (s === item.shop ? ' selected' : '') + '>Move to ' + s + price + tag + '</option>';
        }
        row.innerHTML =
          '<span class="item-name">' + esc(item.name) + (item.qty > 1 ? ' ×' + item.qty : '') + '</span>' +
          (item.promoPct ? '<span class="special-tag">' + item.promoPct + '% off</span>' : '') +
          (item.priceSource === 'snapshot' && item.priceCheckedAt ? '<span class="snapshot-tag">Price from ' + esc(fmtCheckedAt(item.priceCheckedAt)) + ' — re-checked at Finalize</span>' : '') +
          '<span class="item-price">' + money((item.price || 0) * (item.qty || 1)) + '</span>' +
          '<select aria-label="Move to shop">' + opts + '</select>' +
          '<button class="remove-btn" type="button" title="Remove" aria-label="Remove">✕</button>';
        row.querySelector('select').addEventListener('change', async (ev) => {
          const to = ev.target.value;
          if (to === item.shop) return;
          try {
            const d = await api('/api/list/move', { method: 'POST', body: JSON.stringify({ id: item.id, shop: to }) });
            renderList(d);
            $('list-status').textContent = 'Moved to ' + to + (d.cheapestShop && d.cheapestShop !== to ? ' — cheapest is ' + d.cheapestShop + '.' : '.');
            $('list-status').className = 'status ok';
          } catch (e) {
            $('list-status').textContent = 'Could not move: ' + e.message;
            $('list-status').className = 'status error';
          }
        });
        row.querySelector('.remove-btn').addEventListener('click', async () => {
          try {
            const d = await api('/api/list/remove', { method: 'POST', body: JSON.stringify({ id: item.id }) });
            onListKeys.delete(item.shop + '|' + item.name.toLowerCase());
            renderList(d);
            if (currentResults) renderResults(currentResults);
          } catch (e) {
            $('list-status').textContent = 'Could not remove: ' + e.message;
            $('list-status').className = 'status error';
          }
        });
        group.appendChild(row);
      }
      groupsEl.appendChild(group);
    }
    totalEl.hidden = false;
    totalEl.innerHTML = 'List total: ' + money(data.total) +
      (data.saving > 0 ? '<span class="saving">Saving ' + money(data.saving) + ' vs buying everything at one store</span>' : '');
    refreshDialogList();
  }

  // ---------- Email PDF ----------
  async function sendEmail(statusEl) {
    statusEl.textContent = 'Building your PDF checklist…';
    statusEl.className = 'status';
    try {
      const res = await fetch('/api/email-checklist', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && data.configured === false) {
          statusEl.innerHTML = 'Email isn\'t set up on this copy yet (SMTP not configured). ' +
            '<a href="/api/email-checklist/pdf">Download the PDF checklist instead</a>.';
          statusEl.className = 'status error';
        } else {
          statusEl.textContent = 'Email failed: ' + (data.error || res.status);
          statusEl.className = 'status error';
        }
        return;
      }
      statusEl.textContent = '✓ Emailed to ' + data.to + ' at ' + new Date(data.at).toLocaleTimeString('en-AU') + '.';
      statusEl.className = 'status ok';
    } catch (e) {
      statusEl.textContent = 'Email failed: ' + e.message;
      statusEl.className = 'status error';
    }
  }

  // ---------- Watchlist / recent / history ----------
  async function renderWatchlist() {
    try {
      const data = await api('/api/watchlist');
      const ul = $('watchlist');
      ul.innerHTML = '';
      for (const w of data.items) {
        const li = document.createElement('li');
        li.innerHTML = '<span>' + esc(w.query) + '</span>';
        const go = document.createElement('button');
        go.type = 'button'; go.textContent = 'Check now';
        go.addEventListener('click', () => doSearch(w.query));
        const del = document.createElement('button');
        del.type = 'button'; del.textContent = '✕';
        del.addEventListener('click', async () => {
          await api('/api/watchlist/remove', { method: 'POST', body: JSON.stringify({ id: w.id }) });
          renderWatchlist();
        });
        li.appendChild(go);
        li.appendChild(del);
        ul.appendChild(li);
      }
      if (!data.items.length) ul.innerHTML = '<li>Nothing watched yet.</li>';
    } catch (_) { /* non-critical */ }
  }

  $('watch-add-btn').addEventListener('click', async () => {
    const q = $('watch-input').value.trim();
    if (!q) return;
    await api('/api/watchlist/add', { method: 'POST', body: JSON.stringify({ query: q }) });
    $('watch-input').value = '';
    renderWatchlist();
  });

  async function renderRecent() {
    try {
      const data = await api('/api/recent');
      const ul = $('recent-list');
      ul.innerHTML = '';
      for (const q of data.items.slice(0, 8)) {
        const li = document.createElement('li');
        li.innerHTML = '<span>' + esc(q) + '</span>';
        const go = document.createElement('button');
        go.type = 'button'; go.textContent = 'Search again';
        go.addEventListener('click', () => doSearch(q));
        li.appendChild(go);
        ul.appendChild(li);
      }
      if (!data.items.length) ul.innerHTML = '<li>No searches yet.</li>';
    } catch (_) { /* non-critical */ }
  }

  async function renderHistory() {
    try {
      const data = await api('/api/history');
      const ul = $('history-list');
      ul.innerHTML = '';
      for (const h of data.items.slice(0, 8)) {
        const cheapest = (h.tickets || []).filter((t) => t.price != null).sort((a, b) => a.price - b.price)[0];
        const li = document.createElement('li');
        li.innerHTML = '<span>' + esc(h.query) + ' — ' + new Date(h.fetchedAt).toLocaleString('en-AU') +
          (cheapest ? ' · cheapest ' + esc(cheapest.store) + ' ' + money(cheapest.price) : ' · no price found') + '</span>';
        const go = document.createElement('button');
        go.type = 'button'; go.textContent = 'Re-check';
        go.addEventListener('click', () => doSearch(h.query));
        li.appendChild(go);
        ul.appendChild(li);
      }
      if (!data.items.length) ul.innerHTML = '<li>No price checks yet.</li>';
    } catch (_) { /* non-critical */ }
  }

  // ---------- Camera ----------
  // PERMISSIONS: the camera is the ONLY device permission this app ever
  // asks for, and only when the user taps the camera button (openCamera is
  // called from that button's click handler — never on load, never in the
  // background). Video only: audio is explicitly false, so no microphone.
  // The photo is drawn to a canvas and decoded on-device (barcode reader
  // and, when no barcode is found, the TensorFlow.js COCO-SSD object
  // identifier — both vendored locally); it is never uploaded or sent
  // anywhere. No location, contacts, notifications or any other
  // permission is ever requested.
  let cameraStream = null;
  let facingMode = 'user';

  $('camera-btn').addEventListener('click', openCamera);
  $('camera-close').addEventListener('click', closeCamera);
  $('camera-flip').addEventListener('click', async () => {
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    await startCamera();
  });
  $('camera-snap').addEventListener('click', capturePhoto);
  $('camera-search-name').addEventListener('click', () => {
    const name = $('camera-name').value.trim();
    if (!name) return;
    closeCamera();
    if (mode === 'list') {
      $('search-status').textContent = 'Adding "' + name + '" to your list…';
      $('search-status').className = 'status';
      scanAdd({ name });
    } else {
      doSearch(name);
    }
  });

  async function openCamera() {
    $('camera-overlay').hidden = false;
    $('camera-manual').hidden = true;
    $('camera-status').textContent = '';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('camera-status').textContent = 'This device/browser has no camera access. Type the product name instead.';
      $('camera-status').className = 'status error';
      $('camera-manual').hidden = false;
      return;
    }
    await startCamera();
  }

  async function startCamera() {
    stopCameraStream();
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      $('camera-video').srcObject = cameraStream;
      $('camera-status').textContent = facingMode === 'user' ? 'Front camera — hold the barcode steady, it scans live.' : 'Back camera — hold the barcode steady, it scans live.';
      $('camera-status').className = 'status';
      startLiveScan();
    } catch (e) {
      $('camera-status').textContent = 'Camera unavailable: ' + e.message + '. Type the product name instead.';
      $('camera-status').className = 'status error';
      $('camera-manual').hidden = false;
    }
  }

  function stopCameraStream() {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
  }

  function closeCamera() {
    stopLiveScan();
    stopCameraStream();
    $('camera-overlay').hidden = true;
  }

  // ---------- Barcode reading (on-device only) ----------
  // The photo is decoded on-device; it is never uploaded or sent
  // anywhere. The primary reader is the phone's built-in barcode
  // detector (BarcodeDetector, Chrome on Android), which reads real
  // photos — curved bottles, sideways barcodes, glare — far better
  // than the ZXing JavaScript reader. ZXing (vendored locally, with
  // TRY_HARDER) is the fallback where the built-in detector is not
  // available. Two behaviours on top: (1) live scan — while the camera
  // is open, frames are tried every ~600ms, so a sharp frame is caught
  // while the product is held steady; (2) on "Take photo", the shot is
  // retried through enhanced versions (contrast boost, enlargement,
  // centre crop, inverted), which help small, dim or low-contrast
  // barcodes.
  let liveScanTimer = null;
  let liveScanBusy = false;
  let barcodeDetector = undefined; // undefined = not checked yet

  async function getBarcodeDetector() {
    if (barcodeDetector !== undefined) return barcodeDetector;
    barcodeDetector = null;
    try {
      if ('BarcodeDetector' in window) {
        const formats = await BarcodeDetector.getSupportedFormats();
        const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'];
        const use = wanted.filter((f) => formats.includes(f));
        if (use.length) barcodeDetector = new BarcodeDetector({ formats: use });
      }
    } catch (_) { barcodeDetector = null; }
    return barcodeDetector;
  }

  // The phone's built-in detector, when available. Returns the barcode
  // digits, or null. Never guesses — only a real detected code counts.
  async function detectNative(source) {
    const det = await getBarcodeDetector();
    if (!det) return null;
    try {
      const codes = await det.detect(source);
      if (codes && codes.length && codes[0].rawValue) return codes[0].rawValue;
    } catch (_) { /* fall through to ZXing */ }
    return null;
  }

  function makeReader() {
    if (window.ZXing && ZXing.BrowserMultiFormatReader) {
      const hints = new Map();
      if (ZXing.DecodeHintType && ZXing.DecodeHintType.TRY_HARDER !== undefined) {
        hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
      }
      return new ZXing.BrowserMultiFormatReader(hints);
    }
    return null;
  }

  async function tryDecode(canvas) {
    // Built-in detector first — it reads real photos far better than ZXing.
    const native = await detectNative(canvas);
    if (native) return native;
    const reader = makeReader();
    if (!reader) return null;
    try {
      const result = await Promise.race([
        reader.decodeFromImage(canvas),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
      ]);
      return result && result.getText ? result.getText() : null;
    } catch (_) {
      return null; // no barcode in this frame — never guess from the photo
    }
  }

  function processCanvas(src, mode) {
    const w = src.width, h = src.height;
    const out = document.createElement('canvas');
    const ctx = out.getContext('2d');
    if (mode === 'upscale') {
      out.width = w * 2; out.height = h * 2;
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, out.width, out.height);
      return out;
    }
    if (mode === 'crop') {
      const cw = Math.floor(w * 0.6), ch = Math.floor(h * 0.6);
      out.width = w; out.height = h;
      ctx.drawImage(src, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, w, h);
      return out;
    }
    if (mode === 'invert') {
      out.width = w; out.height = h;
      ctx.filter = 'invert(1)';
      ctx.drawImage(src, 0, 0);
      return out;
    }
    // 'contrast': grayscale + contrast stretch
    out.width = w; out.height = h;
    ctx.drawImage(src, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      let v = (g - 128) * 1.7 + 128;
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
    return out;
  }

  function startLiveScan() {
    stopLiveScan();
    liveScanTimer = setInterval(async () => {
      if (liveScanBusy || $('camera-overlay').hidden) return;
      const video = $('camera-video');
      if (!video.videoWidth) return;
      liveScanBusy = true;
      try {
        // Built-in detector reads straight from the live video (full frame).
        const live = await detectNative(video);
        if (live) { onBarcodeFound(live); return; }
        const c = document.createElement('canvas');
        const scale = Math.min(1, 960 / video.videoWidth);
        c.width = Math.max(1, Math.floor(video.videoWidth * scale));
        c.height = Math.max(1, Math.floor(video.videoHeight * scale));
        c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
        const barcode = await tryDecode(c);
        if (barcode) onBarcodeFound(barcode);
      } catch (_) { /* keep scanning */ }
      liveScanBusy = false;
    }, 600);
  }

  function stopLiveScan() {
    if (liveScanTimer) { clearInterval(liveScanTimer); liveScanTimer = null; }
    liveScanBusy = false;
  }

  function onBarcodeFound(barcode) {
    stopLiveScan();
    closeCamera();
    // In list mode a scan just adds the item fast — no full price
    // check; Finalize does the pricing at shopping time. In compare
    // mode a scan is a price check, as before.
    if (mode === 'list') {
      $('search-status').textContent = 'Barcode found: ' + barcode + ' — adding to your list…';
      $('search-status').className = 'status';
      scanAdd({ barcode });
    } else {
      doSearch(barcode);
    }
  }

  // ---------- Object identification (on-device only) ----------
  // TensorFlow.js + COCO-SSD, loaded lazily — only when a photo has no
  // readable barcode, and never on page load. The scripts and the model
  // files are served from this server (/vendor/tfjs, /vendor/coco-ssd,
  // /model/coco-ssd); nothing is fetched from a CDN and the photo is
  // never uploaded — inference runs entirely on the device.
  let objectModel = undefined; // undefined = not loaded yet
  let objectModelLoading = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
  }

  // The model download has no natural end if the connection stalls, so
  // it gets a 60-second cap — without one the camera dialog can sit on
  // "checking what the object is…" forever. A failed load is retried on
  // the next photo instead of being remembered as broken.
  async function getObjectModel() {
    if (objectModel) return objectModel;
    if (objectModelLoading) return objectModelLoading;
    objectModelLoading = (async () => {
      try {
        if (!window.tf) await loadScript('/vendor/tfjs/tf.min.js');
        if (!window.cocoSsd) await loadScript('/vendor/coco-ssd/coco-ssd.min.js');
        objectModel = await withTimeout(window.cocoSsd.load({ modelUrl: '/model/coco-ssd/model.json' }), 60000);
      } catch (_) {
        objectModel = null;
        objectModelLoading = null; // retry on the next photo
      }
      return objectModel;
    })();
    return objectModelLoading;
  }

  // Identify the most prominent object in the photo. Returns the label
  // (e.g. "apple") when the top prediction is confident (>= 0.5),
  // otherwise null. The label is only ever suggested — never searched
  // automatically.
  async function identifyObject(canvas) {
    const model = await getObjectModel();
    if (!model) return null;
    try {
      const predictions = await Promise.race([
        model.detect(canvas),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 20000)),
      ]);
      if (predictions && predictions.length && predictions[0].score >= 0.5) {
        return predictions[0].class;
      }
    } catch (_) { /* no confident identification */ }
    return null;
  }

  async function capturePhoto() {
    const video = $('camera-video');
    if (!video.videoWidth) {
      $('camera-status').textContent = 'Camera is not ready yet — try again in a second.';
      return;
    }
    stopLiveScan();
    const canvas = $('camera-canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    $('camera-status').textContent = 'Reading the photo… trying enhanced versions…';
    // Try the raw photo first, then enhanced versions — they help small,
    // dim or low-contrast barcodes. Blur itself is handled by the live
    // scan catching a sharp frame.
    let barcode = null;
    const variants = [
      canvas,
      processCanvas(canvas, 'contrast'),
      processCanvas(canvas, 'upscale'),
      processCanvas(canvas, 'crop'),
      processCanvas(canvas, 'invert'),
    ];
    for (const v of variants) {
      barcode = await tryDecode(v);
      if (barcode) break;
    }
    if (barcode) {
      onBarcodeFound(barcode);
    } else {
      // No barcode — try identifying the object in the photo instead.
      // The label is only suggested; the user always confirms by
      // tapping Search (or types a different name). Say plainly when
      // the identifier itself is still downloading, so a slow mobile
      // connection doesn't look like the app is stuck.
      $('camera-status').textContent = objectModel
        ? 'No barcode found — checking what the object is…'
        : 'No barcode — downloading the object identifier (one-time, about 19MB)…';
      $('camera-status').className = 'status';
      const label = await identifyObject(canvas);
      if (label) {
        $('camera-status').textContent = 'Looks like: ' + label + (mode === 'list'
          ? ' — tap Add to list, or type a different name.'
          : ' — tap Search to check prices, or type a different name.');
        $('camera-status').className = 'status ok';
        $('camera-manual').hidden = false;
        $('camera-name').value = label;
      } else {
        $('camera-status').textContent = 'No barcode read from the photo. Type the product name — the app never guesses from a photo.';
        $('camera-status').className = 'status error';
        $('camera-manual').hidden = false;
        $('camera-name').focus();
      }
      startLiveScan();
    }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- Init ----------
  loadList();
  renderWatchlist();
  renderRecent();
  renderHistory();
  openDialog();
})();
