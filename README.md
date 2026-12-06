# Smart Shopper — standalone version

The Smart Shopper grocery price app, rebuilt to run on its own — no Muse,
no hosted services. A Node.js server serves the app and fetches live prices
from the supermarkets' own public pages at search time.

## What it does

- **Live price search** — search any grocery product and the server checks
  current prices at **Woolworths, Coles, ALDI and IGA** at search time.
  Every price names its source. Prices are never invented: if a store has
  no live price for a product, that store shows **"No current price found"**.
  One exception — the cut-off snapshot below: a price for the exact same
  item checked at or after the last Finalize is reused immediately and
  labelled with when it was checked, instead of searching again.
- **Promo % off badges** — "% OFF · was $X, now $Y". Promo % is the most
  important thing.
- **"Buy it at …" verdict** — cheapest store first, with a like-for-like
  size guard: a different pack size (e.g. 2L vs 4L) is flagged
  "different size" and never ranked cheapest.
- **Cheaper alternative brands** — especially ALDI own-brands (Almat instead
  of Dynamo, Power Force instead of Fairy, Bramwells instead of Mayver's)
  and IGA brands (Black & Gold, Community Co).
- **Shopping list split by shop** — ALDI, Woolworths, Coles, IGA, with
  per-shop subtotals and the saving vs buying everything at one store.
  Tapping any price in a search result adds it under that shop at that
  price. Each item can be moved to another shop, showing the other shops'
  prices.
- **Scan all week, Finalize before you shop** — scanning a barcode (or
  confirming a photographed product) adds it to the list fast, with no
  price check — it sits under "To finalise" with no price yet. When
  it's time to go shopping, **Finalize the list** re-checks items live
  at all four stores, 4 at a time, moves each to its cheapest shop,
  refreshes its price, and rebuilds the list grouped by shop. Items no
  store can price stay on the list marked "No current price found" —
  nothing is ever dropped. Finalize never re-checks a price already
  checked today — those items keep their stored price and are reported
  as already priced today. A shop you picked by hand (Move to) is kept:
  Finalize prices the item at that shop instead of moving it. Finalize
  can be pressed again any time to refresh.
- **Cut-off snapshot pricing** — the cut-off is the last time Finalize
  ran. When a new item is entered (typed search, barcode scan, or photo
  confirm) and the app already holds a price for that exact item checked
  at or after the cut-off, the stored price is used immediately — all
  four stores' prices as last recorded, so the cheapest-shop verdict
  still comes from real stored data — with its checked date shown
  ("Price from 6 Dec, 9:41am — re-checked at Finalize"). With no price
  at or after the cut-off, exactly one live check runs and its result is
  stored. If that live check fails, the item stays unpriced under
  "To finalise" with an honest message — never an invented price.
- **Watchlist, recent searches, price history** — every check is labelled
  with the time it was fetched.
- **"Shopping List Generator" dialog** — opens centred in the middle of the
  screen with a bright green outline, asking "Add to weekly shopping list"
  or "Compare prices". It also has an **Existing list** button (week's item
  count and total) and an **Email PDF checklist** button.
- **Duplicate warning** — adding an item already on the list (or a very
  similar one) pops a red "Already on your list" warning naming the item
  and its shop, with an "Add it anyway" option.
- **Camera search** — front camera by default, with a switch to the back
  camera. It reads barcodes first, using the phone's built-in barcode
  detector (Chrome on Android), which reads real photos — curved
  bottles, sideways barcodes, glare — with the ZXing reader as fallback
  where the built-in detector isn't available. While the camera is open
  it scans live, trying a frame every moment, so it catches a sharp frame
  while you hold the product steady. "Take photo" also retries the shot
  through enhanced versions (contrast boost, enlargement, centre crop,
  inverted) for small or dim barcodes. If no barcode can be read, it
  identifies the object in the photo instead — TensorFlow.js + COCO-SSD,
  running entirely on your device (the model is bundled with the app, so
  no photo ever leaves the device and nothing is fetched from a cloud
  service). If it recognises the object confidently (e.g. "apple"), it
  shows "Looks like: apple" and fills in the product name for you to
  confirm — it never searches automatically. If it can't identify the
  object either, it asks you to type the product name. It never guesses
  a product from a photo.
- **Light theme** — light background, dark text, big clear text, green
  accent, big rounded tiles.

## Permissions &amp; privacy — the full list

This is everything the app asks for, and why. Nothing else, ever.

| Permission / data | Asked for? | Why / notes |
| --- | --- | --- |
| **Camera** | **Yes — only when you tap the 📷 button** | To photograph a product, barcode or shelf price tag so the app can search its price. The camera never turns on at load or in the background. The photo stays on your device and is never uploaded or sent anywhere — the barcode is read on your device, and if there is no barcode the object is identified on your device too (TensorFlow.js + COCO-SSD, bundled with the app). Only the barcode number (or the name you type — including a name the identifier suggests) is used for the search. |
| **Microphone** | **No — never** | Camera runs video-only (`audio: false`). |
| **Location** | **No — never** | No geolocation at all. Prices are checked store-wide, not by where you are. |
| **Contacts** | **No — never** | |
| **Notifications** | **No — never** | |
| **Any other device permission** | **No — never** | No motion sensors, no Bluetooth, no files, nothing. |
| **Analytics / tracking scripts / ads** | **None** | No analytics, no trackers, no ads, no third-party scripts. The page loads only files served from your own server (the barcode reader, TensorFlow.js, the COCO-SSD model and the object model files are all bundled locally). |
| **What leaves your device** | Only two things | (1) The product search itself — your search words go to the four stores' own public pages so they can return their current prices. (2) The PDF checklist email — only to your own Gmail, only when you tap the Email PDF button. Nothing else is ever sent anywhere. |
| **Your list &amp; history** | Stays on your server | Saved in `data/data.json` on your own server/device. No account, no sign-up, nothing shared with anyone. |

The same summary is shown in the app itself, at the bottom of the main page, and the camera dialog explains why the camera is needed before it ever turns on.

## Run it locally

```bash
npm install
npm start
```

Then open <http://localhost:3000>. Your list, watchlist, recent searches
and price history are saved in `data/data.json` and survive a restart.
No account, no API keys, no Muse needed.

## Email (optional)

The "Email PDF checklist" button builds an A4 PDF of the week's list —
grouped by shop, tick box beside every item, prices, specials marked,
subtotals and total — and emails it with the list in the email body too.

It needs SMTP credentials, from environment variables only (never in code):

```bash
cp .env.example .env
```

Then fill in `.env`:

| Variable | What it is |
| --- | --- |
| `SMTP_HOST` | Your mail server, e.g. `smtp.gmail.com` |
| `SMTP_PORT` | Usually `587` |
| `SMTP_SECURE` | `false` for port 587, `true` for 465 |
| `SMTP_USER` | SMTP username (for Gmail, your address) |
| `SMTP_PASS` | SMTP password — for Gmail, use an **app password**, not your normal password |
| `EMAIL_TO` | Where the checklist goes |
| `EMAIL_FROM` | Who it comes from (defaults to `SMTP_USER`) |
| `PORT` | Port to run on (default `3000`) |
| `DATA_DIR` | Where the data file lives (default `./data`) |

If SMTP isn't configured, the button says so plainly and offers the PDF
as a download instead — nothing is ever sent without configuration.

## Deploy it (free host — Render)

1. Push this folder to a Git repo (GitHub, GitLab…).
2. On [Render](https://render.com), create a **Web Service** from that repo.
   - Build command: `npm install`
   - Start command: `npm start`
   - The free tier sleeps after inactivity — the first load after a sleep
     takes ~30 seconds to wake.
3. Add the `SMTP_*` / `EMAIL_*` variables from `.env.example` under
   **Environment** in the Render dashboard (only if you want email).
4. Render sets `PORT` for you; the server already honours it.
5. **Storage note:** the free tier has an ephemeral filesystem — the
   `data/data.json` list file is lost when the service restarts or
   redeploys. For a list that survives, add a Render **persistent disk**
   (paid) and set `DATA_DIR` to the disk mount path, or accept that the
   list resets on redeploy.

## How live prices are fetched (honest notes)

Supermarkets publish no public price API, so the server fetches the same
public pages a shopper would open, at search time, and reads the prices
the store itself shows:

| Store | How it's fetched |
| --- | --- |
| **Woolworths** | Session cookies from the homepage, then the store's own search API (`/apis/ui/Search/products`). |
| **Coles** | The store's search page HTML; product prices are read from the page data Coles itself embeds. |
| **ALDI** | Best-effort only. ALDI publishes **no searchable online price list** (its own site says it only displays current prices for reduced items), so the app checks ALDI's current specials pages and only reports a price when one is actually found next to a matching product. Otherwise: "No current price found". |
| **IGA** | Best-effort only. IGA prices **vary by store** and IGA Shop Online needs a store selected before it shows any prices, so the app checks IGA's published weekly specials and only reports a price when one is actually found. Otherwise: "No current price found". |

- Every search hits the stores live — there is no price cache, so a price
  shown was fetched moments ago.
- Price history keeps past checks, each labelled with the time fetched —
  history is a record, never presented as a current price.
- If a store changes its pages and a fetcher breaks, that store shows an
  error / "No current price found" rather than a made-up number. The
  fetchers live in `lib/fetchers/` — one file per store — so a broken one
  is easy to fix without touching the rest.

## Project layout

```
server.js            Express server + API routes
lib/
  store.js           JSON file storage (list, watchlist, recent, history)
  prices.js          Search orchestrator: parallel live fetches, size guard, verdict
  sizes.js           Pack-size parsing ("12 x 1kg", "2L"…) for like-for-like checks
  similar.js         Duplicate detection (same / own-brand / different-size item)
  alternatives.js    Own-brand alternative suggestions
  pdf.js             A4 PDF checklist builder (PDFKit)
  mailer.js          SMTP email sender (env vars only)
  fetchers/
    http.js          Shared fetch helper (timeouts, browser user-agent)
    woolworths.js    Woolworths live search
    coles.js         Coles live search
    aldi.js          ALDI specials check (best-effort)
    iga.js           IGA specials check (best-effort)
public/
  index.html         App shell + Shopping List Generator dialog
  styles.css         Light theme
  app.js             Frontend: search, list, dialog, camera, email
```

## API (for tinkerers)

- `GET /api/search?q=milk` — price check, returns tickets per store,
  verdict, alternatives, `fetchedAt`. If a price for the exact item was
  checked at or after the last Finalize, the stored snapshot is returned
  instead of a live search, flagged `fromSnapshot: true` with
  `checkedAt`; otherwise one live check runs and its result is stored.
- `GET /api/list` — the list, grouped by shop with subtotals and saving.
- `POST /api/list/add` — add an item (`{name, shop, price, ...}`);
  returns `409` with the existing item on a duplicate.
- `POST /api/list/scan-add` — fast scan-add (`{barcode}` or `{name}`):
  resolves a barcode to a product name with one quick lookup and adds
  the item unpriced (pending); the price and shop come from Finalize.
  If the cut-off snapshot already holds a price for that exact item,
  it is added already priced instead, flagged `fromSnapshot: true`
  with `checkedAt`. Refuses a mis-read barcode (`400`) and a barcode
  no store can match (`404`); duplicates return `409` like
  `/api/list/add`.
- `POST /api/list/finalize/start` — start a Finalize job: re-checks
  list items live at all four stores, 4 at a time, and rebuilds the
  list by cheapest shop. Items priced today are kept, not re-checked
  (reported as `fresh` in the summary); a hand-picked shop is kept.
  Completing a run updates the snapshot cut-off (`lastFinalizeAt`).
  Returns `{jobId, total}`.
- `GET /api/list/finalize/status?id=...` — poll a Finalize job:
  `{status, total, done, current, summary, lastFinalizeAt}`.
- `POST /api/list/move` — move an item to another shop. A hand move is
  remembered, so Finalize keeps that shop instead of moving the item
  to the cheapest.
- `POST /api/list/remove` — remove an item.
- `GET /api/watchlist`, `POST /api/watchlist/add`, `POST /api/watchlist/remove`
- `GET /api/recent`, `GET /api/history`
- `GET /api/email/status` — whether SMTP is configured.
- `GET /api/email-checklist/pdf` — download the checklist PDF.
- `POST /api/email-checklist` — email the checklist PDF.
- `GET /api/health`
