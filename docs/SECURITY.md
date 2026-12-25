# AlphaCard: Security

## Threat model
Single-owner personal app holding eBay credentials, sales and cost data, and buyer shipping details on packing slips. The main risks are leaked credentials, an exposed service-role key, unintended writes to live eBay listings or the ledger, and duplicate or lost prints.

**Access control**
- `middleware.ts` requires a Supabase session and allows only the owner's account; others are signed out and redirected to `/login?error=unauthorized`.
- Two paths bypass the session check and authenticate themselves: `/api/ebay/webhooks/*` (eBay `X-EBAY-SIGNATURE` verified in `app/lib/ebay-webhook-verify.ts`; bad signatures get 412) and `/api/index` (cron, `Authorization: Bearer $CRON_SECRET`, 401 on mismatch). Do not add new bypasses without review.
- RLS is enabled on core tables with "Service role full access" policies (e.g. `001_initial_schema.sql`, `20260721_purchases_sales.sql`).

**Secrets**
- `supabaseAdmin` (`app/lib/supabase-admin.ts`) uses `SUPABASE_SERVICE_KEY` and imports `server-only`. It is used only in `app/api/**` routes. Never import it into client components or expose the key through `NEXT_PUBLIC_*`.
- The browser client uses only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- eBay user tokens live in the `ebay_tokens` table (`app/lib/ebay-auth.ts`) and env fallbacks (`EBAY_OAUTH_TOKEN`, `EBAY_REFRESH_TOKEN`). AI keys: `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`. Alerts: `DISCORD_WEBHOOK_URL`.
- Never read, print, log or commit secret values or `.env` files. `.env` and `.env.local` are gitignored. Refer to secrets by variable name only.

**Environments**
- Production is the Vercel deployment of `master`. Preview deployments are not enabled by `vercel.json`, and Supabase env vars must not be added to Preview.
- Local and test runs must not write to production data.

**Data integrity**
- Ledger math lives in `app/lib/cfo-ledger.ts`; changes to Net Amount, fees, pools or consignment handling are money changes and need tests with exact values.
- Live eBay writes: Bulk List (`AddItems`), Listing Details save and Insert Move (`ReviseItem`). Treat them as owner-approved actions only.
- Print agent claims orders via `printed_at` to avoid double printing.

**Pi print agent**
- Runs on the owner's Raspberry Pi. Agents do not run commands there; give the owner exact commands instead.

## What does not need over-engineering
- No roles, teams or multi-tenant permissions: there is one user.
- Read-only views, copy, styling and docs changes are low risk; normal tests and review are enough.
- Do not add new auth layers, audit systems or dependencies unless asked.

## Approval boundaries
- Merging to `master` deploys Vercel production. Merge only with the owner's explicit OK naming the PR and head commit.
- Schema, index, migration and RLS changes are high risk: require explicit owner approval and are applied manually by the owner in Supabase. Use expand/contract for schema changes.
- Database writes outside the app's normal UI, and any live eBay listing or order change, need the owner's explicit OK.
- Never put passwords or tokens in chat, PRs, logs or docs.
