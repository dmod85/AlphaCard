# /pre-grade: AI Process and saved cards

## Process (AI flaw + card-detail detection)

1. Add a front and/or back photo in **Measure from photos** and set the guides. The cyan outer guides mark the card edge.
2. Press **Process**. Each loaded face is cropped to its outer guides, resized to 1600 px on the long side and JPEG-compressed in the browser. It is then POSTed to `/api/pre-grade/process`. That route is behind the dashboard login middleware.
3. The route calls **Google Gemini** (`@google/genai`, model `GEMINI_MODEL`, default `gemini-3.6-flash`). It uses structured JSON output (`responseJsonSchema`) and high media resolution.
4. The reply is validated and cleaned by `parseAiResponse` (`app/lib/pre-grade-ai.ts`): bad flaws are dropped, boxes clamped, and the flaw count capped at 40. The page then fills the form:
   - **Card details**: player/subject, year, brand, set, card #, parallel, serial #, sport, rookie and insert. These are new client-side fields in section 1. The card name is built from them.
   - **Corners**: corner whitening maps by severity (minor → micro-touch, moderate → white touch, major → frayed/ding). A ding near a corner → frayed/ding. The stricter caps already merged apply (1 white = 8, 2 = 7).
   - **Edges**: edge chipping (moderate or worse = chip/nick, otherwise rough cut) and edge whitening (only major = chip). A ding near an edge counts as chip/nick. Each maps to the nearest edge.
   - **Surface**: scratches, print lines, dents, creases, stains and other defects become flaw-list entries. Each gets a type, visibility (from severity), size (from the box in mm), zone and pin position.
   - Findings below 40% confidence are drawn as dashed boxes on the photo but not put on the form.
5. AI boxes are drawn on the centering photo. **Show AI flaws** toggles them, and × deletes a marker. Deleting removes its effect on the form, and removing an AI flaw from the flaw list removes its marker.

**Manual edits always win.** Any detail, card name, corner or edge you change by hand is never overwritten by Process or Re-process. Nothing is locked. Re-process replaces the previous AI flaws but keeps flaws you added yourself.

**Failures:**
- No key (503 `no_api_key`), timeout (50 s on the server, 70 s in the browser), rate limit, bad key or bad model, refusal, and unreadable or cut-off JSON each show a clear message under the button.
- The manual form keeps working.

**Photos:**
- They are sent only when you press Process, and only for that request.
- They are never stored: no DB column, no Storage bucket, nothing in localStorage.
- They are never logged. The server logs counts and codes, and scrubs base64-looking runs from error messages.

**Env:**
- `GEMINI_API_KEY` (required): the same key as pre-grade-bench, whose Firebase secret is also `GEMINI_API_KEY`.
- `GEMINI_MODEL` (optional).

Both are documented in `.env.example`.

**Cost (estimate):** about 3–4k input tokens (2 images at high resolution plus the prompt) and 1–5k output tokens including thinking. That works out to roughly $0.01–0.02 per Process click at current gemini-3.6-flash pricing ($0.75 / $3.75 per 1M tokens through 2026-12-31), and about double from 2027-01-01.

## Saved cards (Supabase `pre_grade_cards`)

**Save draft** and **Save** store the following in `pre_grade_cards` via `/api/pre-grade/cards`:
- the form inputs, card details and centering
- the guide positions
- the flaws and AI findings
- a grade estimate recomputed on the server

That route uses the service-role client, behind the login middleware, the same as the other app tables. **Saved cards** lists them, with Open/edit (refills the form) and Delete (two taps). Saving an opened card updates it.

When you open a saved card, everything saved counts as reviewed: a later Re-process only fills fields that are still empty or default. Photos are not saved, so re-add them to see the boxes again.

The migration is `supabase/migrations/20261207_pre_grade_cards.sql`, with its rollback in `supabase/rollbacks/`. **It is not applied by this PR.** Until it is applied, the list shows "Saved cards are not set up yet".

## Known limitations

- AI findings are suggestions, and photo quality limits them: glare, low resolution, and sleeves or toploaders all reduce accuracy. Faint surface flaws seen only under raking light are unlikely to be found.
- Boxes are relative to the card crop, so they line up only when the same photo and guides are used. A saved draft keeps its AI boxes but not the photo.
- Edges are not stored per side in the engine, so front and back edge findings share one top/bottom/left/right value.
- Stains and "other" findings map to "Surface Scuff" because the engine has no stain type.
