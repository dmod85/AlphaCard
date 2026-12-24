# AlphaCard — Sourcing & Resale Engine

> Automated identification, valuation, and listing of sports cards with a focus on misidentified parallels and undervalued "stale" listings.

> **Agent docs:** read [`docs/PRODUCT.md`](docs/PRODUCT.md) (purpose, business rules, approval gates), [`docs/DESIGN.md`](docs/DESIGN.md) (UI conventions), [`docs/SECURITY.md`](docs/SECURITY.md) (secrets, access, deploy boundaries) and [`verify.md`](verify.md) (how to verify a change) before changing this repo.

## Architecture

```
┌─────────────────────────────────────────────────┐
│                  NEXT.JS DASHBOARD               │
│         (Vercel / localhost:3000)                 │
│  ┌──────────┐ ┌──────────┐ ┌──────────────────┐ │
│  │ Lead Feed│ │ Inventory│ │ Analytics/Charts │ │
│  └────┬─────┘ └────┬─────┘ └────────┬─────────┘ │
│       └─────────────┼────────────────┘           │
│                     │ API Routes                 │
└─────────────────────┼───────────────────────────┘
                      │
              ┌───────▼────────┐
              │   SUPABASE     │
              │  ┌───────────┐ │
              │  │ raw_leads │ │
              │  │ sold_comps│ │
              │  │ inventory │ │
              │  │ watchlist │ │
              │  └───────────┘ │
              └───────▲────────┘
                      │
         ┌────────────┼────────────────┐
         │      PYTHON HUNTERS          │
         │  ┌──────────────────────┐   │
         │  │ 🔤 Typo Hunter       │   │
         │  │ 🌈 Holo-Heuristic    │   │
         │  │ 🎯 Stale Sniper      │   │
         │  │ 📊 Comp Engine       │   │
         │  │ 💰 Profit Calculator │   │
         │  └──────────┬───────────┘   │
         │             │               │
         │     ┌───────▼──────┐        │
         │     │  eBay API    │        │
         │     │ (Browse/Find)│        │
         │     └──────────────┘        │
         │             │               │
         │     ┌───────▼──────┐        │
         │     │ Notifications│        │
         │     │ Discord/Push │        │
         │     └──────────────┘        │
         └─────────────────────────────┘
```

## Quick Start

### 1. Clone & Install

```bash
git clone <your-repo>
cd alphacard

# Frontend
npm install

# Python
cd python
python -m venv .venv
source .venv/bin/activate  # or .venv\Scripts\activate on Windows
pip install -r requirements.txt
```

### 2. Configure Environment

```bash
cp .env.example .env
# Fill in your Supabase, eBay, and notification credentials
```

### 3. Set Up Supabase

1. Create a new project at [supabase.com](https://supabase.com)
2. Go to SQL Editor
3. Run the migration: `supabase/migrations/001_initial_schema.sql`
4. Copy your project URL and keys to `.env`

### 4. Set Up eBay Developer Account

1. Register at [developer.ebay.com](https://developer.ebay.com)
2. Create a production keyset
3. Generate an OAuth token using the client credentials flow
4. Add keys to `.env`

### 5. Run

```bash
# Start the dashboard
npm run dev
# → http://localhost:3000

# Run hunters (one-time)
cd python
python -m scripts.run_hunters --once

# Run hunters on schedule (every 15 min)
python -m scripts.run_hunters --schedule --interval 15

# Run a specific hunter
python -m scripts.run_hunters --hunter typo
python -m scripts.run_hunters --hunter holo
python -m scripts.run_hunters --hunter stale
```

## The Three Hunters

### 🔤 Typo Hunter
Finds listings with misspelled player names that standard searches miss.
- Generates typo variants: transpositions, drops, phonetic swaps, spacing
- Uses stored common misspellings from the watchlist
- Fuzzy matches results back to verify relevance

### 🌈 Holo-Heuristic Engine
Identifies parallel cards mislisted as base cards.
- **Text analysis**: Checks item specifics for parallel keywords missing from the title
- **Image analysis**: Pixel-variance detection for "shininess" — color saturation, hot spots, border analysis, histogram peaks

### 🎯 Stale Sniper
Flags underpriced listings from motivated sellers.
- Targets listings active >14 days priced below 90% of median comp
- Prioritizes Best Offer listings (calculates optimal offer price)
- Scores seller sophistication (lower feedback = better deals)

## Profitability Engine

Every lead is automatically analyzed:

| Metric | How It's Calculated |
|--------|-------------------|
| eBay Fees | 13.25% FVF + $0.30 processing |
| Shipping | Auto-assigned: ESE (<$20), BMWT ($20-50), Tracked ($50+) |
| Death Zone | ⚠️ $20-$25 cards flagged — BMWT shipping eats profit |
| Grading ROI | If PSA 10 multiplier yields >$50 profit, card is flagged |
| Net Profit | Sale price - buy price - fees - shipping |

## Notifications

- **Discord**: All new leads with embedded cards showing price, comp, profit, and direct eBay link
- **Pushover**: High-priority phone push for BIN deals with >$10 profit

## Deploy to Vercel

```bash
npm i -g vercel
vercel --prod
```

Set environment variables in Vercel dashboard:
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_KEY`

## Project Structure

```
alphacard/
├── app/                    # Next.js App Router
│   ├── api/               # API routes
│   │   ├── leads/         # Lead CRUD + stats
│   │   └── inventory/     # Inventory management
│   ├── (dashboard)/       # Dashboard page
│   │   └── page.tsx       # Main dashboard component
│   ├── lib/               # Supabase client
│   ├── types/             # TypeScript types
│   ├── styles/            # Global CSS
│   └── layout.tsx         # Root layout
├── python/
│   ├── hunters/
│   │   ├── comp_engine.py      # Median pricing + outlier removal
│   │   ├── typo_hunter.py      # Misspelling searcher
│   │   ├── holo_engine.py      # Image analysis + metadata
│   │   ├── stale_sniper.py     # Aged listing finder
│   │   └── profitability.py    # Full P&L calculator
│   ├── utils/
│   │   ├── ebay_client.py      # eBay API with OAuth + backoff
│   │   ├── supabase_client.py  # DB operations
│   │   └── notifications.py    # Discord + Pushover
│   └── scripts/
│       └── run_hunters.py      # CLI orchestrator + scheduler
├── supabase/
│   └── migrations/
│       └── 001_initial_schema.sql  # Full DB schema with triggers
├── .env.example
├── package.json
├── tailwind.config.js
├── tsconfig.json
└── README.md
```

## Key Design Decisions

1. **Supabase triggers handle business logic** — death zone detection, shipping tier assignment, profit calculation, and grading checks all happen at the database level via triggers, keeping the Python code focused on hunting.

2. **IQR outlier removal** — The comp engine uses interquartile range filtering to strip shill bids and pricing errors, producing reliable median valuations.

3. **Exponential backoff** — All eBay API calls use retry logic with exponential backoff to stay within rate limits.

4. **Confidence scoring** — Every lead gets a composite confidence score (0-100) based on comp count, price variance, and detection method quality.

## Cost

| Service | Tier | Cost |
|---------|------|------|
| Supabase | Free | $0 |
| eBay API | Developer | $0 |
| Vercel | Hobby | $0 |
| Python | Local execution | $0 |
| Discord | Free webhook | $0 |
| Pushover | One-time | $5 |

## License

Private. Not for distribution.

## ✨ Listing Generator

`/listing-generator` turns card photos into eBay-ready listings.

1. Drop photos (paired front + back in file-name order; toggle off for one photo per card). Add notes like "Gold /50" or "PSA 10" if you want.
2. **Generate** sends the photos to Claude, which identifies the card and returns an 80-char SEO title (plus 2 alternates), a description, eBay item specifics, keywords and a comp search query. Anything it couldn't read shows under "Check before listing".
3. Comps load automatically: recent **sold** sales found by Claude's web search (130point, eBay sold, PriceCharting…), **active** eBay listings (Browse API), and **your own past sales** from `ebay_sales`. The suggested price is the median of recent exact sold comps (Quick = 25th percentile, High = 75th).
4. **Send to Bulk List** moves the cards (title, description, specifics, all photos, price) into the Bulk List staging table to list on eBay.

Setup: add `ANTHROPIC_API_KEY` to `.env.local` and to the Vercel project's env vars, then `npm install`. Optional `CARD_LISTING_MODEL` overrides the model (default `claude-opus-5-5`; `claude-haiku-5-5` is far cheaper for simple base cards).

The same rules are available as a Claude skill in `.claude/skills/card-listing/SKILL.md`, so you can also drop card photos into Claude chat and get the same output.

## Pi print agent: Bluetooth label pacing

The print agent (`scripts/print-agent.mjs`, pm2 `print-watcher`) sends shipping labels to the Y41BT Bluetooth label printer through `scripts/bt-send.py`. Labels dropped together are sent one at a time, and each send waits for the printer to finish before the next one starts:

- `LABEL_BT_GAP_MS` (default `8000`, `0` disables): after each successful Bluetooth send, the agent keeps the printer lock for this many milliseconds before the next label can be sent. Without this gap, 3 labels dropped together were all logged as "sent via BT" but the printer only printed 2 (2026-12-09). Invalid or negative values fall back to `8000`.
- `LABEL_BT_DRAIN_MS` (default `2500`, `0` disables): inside `bt-send.py`, after the data is sent, the socket is half-closed for writing (`shutdown(SHUT_WR)`) and held open this long before it is closed, so queued bytes are not cut off. `2500` matches the 2.5 s post-send flush Dusten had on the Pi.

`bt-send.py` also retries the Bluetooth connection up to 4 times (15 s connect timeout each, sleeping 3 s, 6 s, then 9 s between attempts) when connecting fails, for example with Errno 112 Host is down or Errno 110 Timeout. It sends the label in 4 KB chunks, and closes the socket only once. These Python connect retries (about 18 s of sleeps, plus up to 4 x 15 s of connect timeouts) run first. Only if all 4 fail does `bt-send.py` exit 1 and the print agent's own backoff (45 s, 90 s, ...) take over.

Set these in the Pi's `.env.local` if the defaults need tuning, then `pm2 restart print-watcher`.

## Pi print agent: recovering after a network drop

If the Pi loses Wi-Fi, the print agent now recovers by itself; `pm2 restart print-watcher` is no longer needed (2026-12-14: after a Wi-Fi drop the queue poll kept logging `TypeError: fetch failed` and realtime stayed on a 300 s `TIMED_OUT` retry until a manual restart).

- Realtime rejoin waits 30 s, then 60 s (never longer). Each rejoin closes the dead channel and its socket first; from the second attempt on the whole Supabase client is replaced. One channel at a time, and printing still claims each order in the database (`printed_at`), so a rebuilt client cannot print a slip twice.
- The queue poll counts consecutive failures. Every 2nd failure rebuilds the Supabase client and rejoins realtime. The log shows `queue poll: ... (failing Nx, Ns)`, then `queue poll recovered after N failed poll(s)`.
- Safety net: if the poll fails continuously for `PRINT_POLL_EXIT_AFTER_MS` (default `600000` = 10 min, minimum 2 min, `0` turns it off) the agent exits with code 1 and pm2 restarts it (pm2's default `autorestart` covers any non-zero exit; there is no ecosystem file in this repo). It waits for a print in progress before exiting.
- Check it locally without Supabase or a printer: `node scripts/print-agent-outage-sim.mjs` (outage then recovery) and `node scripts/print-agent-outage-sim.mjs --exit-scenario` (never recovers, expects exit 1). Unit tests: `node --test scripts/print-agent-recovery.test.mjs`.

## Pi print agent: bulk label PDFs (several labels in one PDF)

A bulk shipping-label PDF has one label per page (for example a 3-page Pitney Bowes PDF, "1 of 3" to "3 of 3"). The Linux/Bluetooth path used to render only page 1 (`gs -dFirstPage=1 -dLastPage=1`), so only the first label printed. Now `scripts/label-print.mjs` counts the pages and renders and sends each page as its own label, in page order, through the same one-at-a-time Bluetooth lock and `LABEL_BT_GAP_MS` gap. A single-page PDF behaves exactly as before (one page count call, page 1 only).

If a page fails (for example a Bluetooth glitch on page 2 of 3), the job is not reported as printed: the error names the page, and the existing label retry tries again. Pages that were already sent are remembered in memory (by file path, size and mtime), so the retry continues with the failed page and does not print the earlier pages twice. If the retries run out, one Discord alert goes out and the file is marked seen, so the rest of the pages are not printed automatically; re-drop the PDF to print it again (then every page prints). Restarting the agent forgets which pages were sent, so a retry after a restart starts again at page 1.

Test: `node --test scripts/label-multipage.test.mjs` (needs `gs`; it uses a fake `bt-send.py`, no printer).

## Pi print agent: what the label scan logs

The label scan runs every 5 s on the Pi. Where it looks: `labels/inbox` in the repo (or `LABEL_INBOX`) takes any PDF; the watch folder (`~/Downloads`, or `LABEL_WATCH_DIR`) takes only `.pdf` files with "ebay" or "label" in the name. A file must be the same size for two scans in a row before it prints. Syncing a Google Drive folder into one of those folders is set up outside this repo (nothing here talks to Drive).

Every reason the scan skips a file now leaves one line in the pm2 log (once per file, not every 5 s): the folders it watches (at each start), a PDF ignored because of its name, a new file waiting to finish copying, an empty file, and a copy skipped because the same PDF was already printed from another file. No line for a dropped file means the file never reached a watched folder. Check with `pm2 logs print-watcher --lines 200 --nostream | grep '\[label\]'` and `ls -la` on the folders.

## Long packing slips (more than one page)

The slip is drawn on a 5 x 8.5 in page (`app/lib/packing-slip.ts`, `drawSlip`). When the items and totals do not fit above `SLIP_BOTTOM`, the slip continues on extra pages: store name, "ORDER # ... - continued" (or "COMBINED SHIPMENT (n orders) - continued"), the ITEM header, then the next items; the totals follow the last item (on their own page if they do not fit). Every page gets "Page X of Y" at the bottom. Each slip page is placed on its own Letter sheet, so `lp` and Sumatra print them all (neither is given a page range). A slip that fits on one page is drawn exactly as before (a golden test pins its draw calls) and has no page counter. Item titles may now wrap to 4 lines instead of 2. The agent's `slip pdf ...` log line adds `pages=N` when a slip has more than one page.

This generator also runs on Vercel (webhook and Sales-page slips), so a merge to master deploys it there; the Pi uses it through `print-one-order.mjs` and prints the stored PDF for the rest.
