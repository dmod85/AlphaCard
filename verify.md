# Verifying AlphaCard

Run this before marking a pull request ready. Never mutate production data, live eBay listings or eBay orders while verifying, and never run commands on the Pi.

## 1. Read the context
Read `docs/PRODUCT.md`, `docs/DESIGN.md` and `docs/SECURITY.md` and list the flows and invariants your change touches.

## 2. Automated checks
```bash
npm install            # if node_modules is missing
npm test               # tsx --test over app/lib and scripts tests
npx tsc --noEmit       # typecheck
npm run lint           # next lint
npm run build          # production build
```
Targeted runs: `npx tsx --test app/lib/cfo-schema.test.ts` or `node --test scripts/label-multipage.test.mjs` (label tests need `gs`).
The suite has long-standing failures unrelated to most changes. Record the failing test names on `origin/master` first and compare; a new failure is a regression.
Print-agent recovery can be simulated without Supabase or a printer: `node scripts/print-agent-outage-sim.mjs`.

## 3. Critical flows (end to end, against a local dev server: `npm run dev`)
Use local or non-production data only. If you cannot sign in locally, say so and rely on unit tests plus screenshots from a safe environment.
- **CFO Dashboard / Live Supabase Spreadsheet**: all five tabs load; cell edit, Enter/Tab navigation and save states; Net Amount equals gross + buyer shipping - FVF - ad fee - label - refunds; consignment (`JE_`) pools stay separate; empty and error states.
- **Listing Details editor**: search and filters, inline specifics edits, unsaved/saved/error markers. Do not press save against live eBay unless the owner approved it; otherwise verify with `app/lib/editor-specifics.test.ts` and related tests.
- **Listing Generator / Bulk List**: generation and comp pricing (median, .x9 endings). Do not submit Bulk List to eBay.
- **Pre-Grade bench**: photo upload, guides and centering, Process (Gemini), flaw list, saving and reopening a card. Needs `GEMINI_API_KEY` locally; if missing, report it as a gap.
- **Packing slip PDF**: generate a slip with `scripts/print-one-order.mjs` or tests (`app/lib/packing-slip-pages.test.ts`); check a long order spans pages with "Page X of Y" and a short slip is unchanged.
- **Print agent / labels**: run the `scripts/*.test.mjs` print tests (duplicate skip logs, multipage labels, retry resume, BT pacing, recovery).

## 4. Screenshots
For UI changes, attach before/after screenshots of each changed screen: desktop (1680px or wider) and below the 1680px drawer breakpoint; add a mobile width when the layout changes. Include loading, empty or error states if touched.

## 5. Report
In the PR description and handoff list: commands run and results (pass/fail counts vs baseline), flows exercised, screenshots, and every untested gap stated plainly. Typical gaps to name when they apply:
- Real prints on the Canon or Y41BT hardware (only the owner can check on the Pi).
- Live eBay mutations (publish, revise, end) and eBay order changes.
- Production Supabase data or SQL migrations, which the owner applies himself.
Never mark an untested flow as verified.
