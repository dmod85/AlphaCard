# AlphaCard: Product

## What it is
AlphaCard is Dusten's personal web app for running his eBay trading-card store, **GaleForce Cards** (seller `chippr10jones`). It is a single-owner app: `middleware.ts` sends anyone without a Supabase session to `/login`, and signs out any account other than the owner's.

Stack: Next.js 16 (App Router, TypeScript, Tailwind) on Vercel, Supabase (Postgres, Auth, Storage), eBay Trading/Browse/Finances APIs, Claude (Listing Generator) and Gemini (Pre-Grade). A Node print agent on a Raspberry Pi prints packing slips and shipping labels.

## Main areas (sidebar in `app/(dashboard)/components/Navigation.tsx`)
- **eBay Sales / Purchases / Inventory / Analytics**: sales synced from eBay, card purchases, stock and charts.
- **CFO Dashboard** (`/cfo-dashboard`, "Live Supabase Spreadsheet"): tabs CFO Dashboard, Pools Master, eBay Transactions, Acquisitions, Supplies & Overhead. Click a cell to edit; Enter/Tab moves and saves.
- **Listing Generator** (`/listing-generator`): card photos to an 80-character title, description, item specifics and a comp-based price, then **Send to Bulk List**.
- **Bulk List** (`/bulk-list`): stages cards and lists them on eBay through `AddItems` (`app/api/ebay/bulk-list`).
- **Listing Details** (`/listing-details`): spreadsheet editor for live listings' item specifics; saving calls eBay `ReviseItem`. Insert Move regroups insert specifics the same way.
- **Pre-Grade** (`/pre-grade`): PSA-style pre-grade bench with photo centering, AI flaw detection and saved cards (`pre_grade_cards`). **Rotation Check** checks photo rotation.
- **Packing slips and labels**: the eBay item-shipped webhook and the Sales page generate slip PDFs (`app/lib/packing-slip.ts`). The Pi agent (`scripts/print-agent.mjs`, pm2 `print-watcher`) prints slips on the Canon and labels on the Y41BT Bluetooth label printer.

## Business rules and invariants
**Money and ledger** (`app/lib/cfo-ledger.ts`)
- Net Amount = gross sale + buyer shipping - final value fee - ad fee - shipping label - refunds, rounded to cents.
- Missing fees are flagged in notes ("Est. FVF (13.25%+$0.30)", "Ad fee pending", "Label pending"), not hidden.
- Pools are grouped by SKU; a blank SKU becomes `UNASSIGNED`. Acquisition types are Box Rip, Lot, Single, Grading. Pool types are Player Pool, Box Product, Card Lot, Personal Collection, Consignment, Unassigned.
- `JE_`/`JE-` SKUs and SKUs containing "consign" are consignment and tracked separately. Do not fold them into house pools.
- Dates display in Eastern time (`formatDateET`).

**Listing and pricing** (`skills/card-listing/SKILL.md`, `app/lib/card-listing/pricing.ts`)
- Titles are at most 80 characters, with no hype words or emojis.
- Only report what the photos show; unreadable details go to "Check before listing". Never invent print runs, grades or cert numbers, and never claim a grade for a raw card.
- Price is the median of recent sold comps (last 90 days), with outliers outside 1.5x IQR dropped when there are 4+ sales. Endings are .x9: nearest quarter minus a cent under $5, whole dollars minus a cent otherwise, never below $0.99.
- Confidence is high with 5+ exact sales, medium with 2-4, low otherwise.

**Printing** (README "Pi print agent" sections)
- Each order's slip is claimed in the database (`printed_at`) so it cannot print twice; a slip printed within the duplicate window is skipped.
- Labels dropped together are sent one at a time with a gap (`LABEL_BT_GAP_MS`). Every page of a bulk label PDF prints, and a retry resumes at the failed page.
- Long packing slips continue onto extra pages with "Page X of Y"; one-page slips stay exactly as before (golden test).
- Slips print on the Canon, labels on the Y41BT.

## Approval gates
- Merging to `master` deploys Vercel production (`vercel.json` enables deploys only for `master`). Merge only with the owner's explicit OK for that PR at that exact head commit.
- Schema, index, migration and RLS changes are high risk: they need the owner's explicit OK, and the owner applies SQL in Supabase himself.
- Anything that publishes, revises, ends or deletes live eBay listings, or changes eBay orders, needs the owner's explicit OK.
- After a Pi-side change the owner runs `cd ~/AlphaCard && git pull && pm2 restart print-watcher` himself.

## Non-goals and out of bounds
- Not a multi-user or public product.
- Agents do not run commands on the Pi, read secrets or tokens, or change Vercel settings.
- No automatic publishing or live edits of eBay listings, and no buyer contact or eBay cases.
- The Python hunters described in the old README sections were removed (`supabase/migrations/20261020_drop_hunters.sql`); there is no `python/` folder.
