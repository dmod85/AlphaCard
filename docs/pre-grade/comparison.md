# Pre-Grade page: what was kept, added and dropped

Dusten's brief: *"Research these two files and pick the best features from both but use the precalculator file as the base with the other file's additions added in if they make sense. Create a new page on AlphaCard that integrates the best of this."*

- **Base:** `precalculator-base.html`, the "PSA Modern Sports Card Pre-Grading Calculator" (Tailwind CDN single file, about 1,800 lines).
- **Additions:** `checklist-additions.html`, the "PSA Modern Card Pre-Grading Checklist" (own CSS, about 2,200 lines).
- **Result:** a client-side page at **`/pre-grade`**, linked from the main nav as "Pre-Grade" (between *Rotation Check* and *Listing Details*). The grading maths is a typed module, `app/lib/pre-grade.ts`, with a separate batch helper, `app/lib/pre-grade-batch.ts`.

## How the two files differ

| | Precalculator (base) | Checklist (additions) |
|---|---|---|
| Workflow | One workspace: every input visible at once, live result panel | 7-step wizard (prev/next), live "HUD" |
| Flaws | **Pin-on-card mapper**: front/back diagram, 12 zones, 16 flaw types × visibility × size, telegraph and edge-split flags, per-flaw score | Per-category radio rows (scratches, dimples, gloss; front and back), no position |
| Corners / edges | One dropdown each | **8 corners** (tap to cycle) and **4 edges** (pass/minor/fail) |
| Centering | Sliders, front cutoffs from PSA 4 to 9, back 8 to 9, borderline-gem grace | Sliders plus number boxes, coarser caps (front >70 is 6, back >90 is 6) |
| Result | 6-bucket grade probability (10/9/8/7/6/≤5), most-likely grade, weakest link, stacking notes | Single ceiling plus a fixed 3-bucket odds table |
| Extras | 4 presets, slab preview, N1 tear alert, desk breakdown, copy report, EV module | Authenticity kill-switch, stock tips, 7-item prep checklist, break-even gem rate, **batch queue** (localStorage and CSV), reference guide modal, SKU field |

## KEPT from the base (all of it is the structure and the engine)

- **Single-page layout** (inputs on the left, sticky live projection on the right), and the **order of the engine**: centering, corners, edges, then flaws, then weakest link, grace stacking and the probability model.
- **Interactive flaw mapper:** front/back card diagram with click-to-pin, auto-detected zone, 16 flaw types, visibility, size, "telegraphs" and "reaches the edge" flags, the logged-flaw list and pin highlighting. Ported **number-for-number**: the per-flaw scores, caps, grace eligibility, size and stock modifiers.
- **Centering cutoffs** (front 55/60/65/70/75/80, back 75/90) and the 54–55 / 72–75 borderline "grace point".
- **Grace-point stacking** (two borderline items lock the ceiling at PSA 9), **moderate-flaw stacking**, and the **6-bucket probability distribution** (10/9/8/7/6/≤5).
- **Slab-style projection**, N1/edge-tear alert, primary limiting factor, probability bars, "grader's desk" breakdown, copyable report.
- **Quick scenarios** (clean gem, back hairline, back dimple, front colour-loss dimple, reset).
- **EV module** (submit vs sell raw), including the base's verdict thresholds (net ≥ +$15 is Strong Submit, ≥ −$5 is marginal, otherwise Sell Raw) and its value estimates for PSA 7/6/≤5 (72% / 52% / 35% of the PSA 8 comp).
- **4 stock types** (chromium, glossy, matte, thick) and their modifiers.

Parity proof: the original script was run in Node against 30 scenarios and the outputs saved as golden values. 29 scenarios feed `pre-grade.test.ts`, which asserts the port matches on ceiling, most-likely grade, all six probabilities, stacking notes, every desk-breakdown row, EV gross, net and verdict. The 30th hit a bug in the original (see "Bug fixed").

## ADDED from the checklist (and why)

| Added | Why it makes sense |
|---|---|
| **Authenticity / alteration gate** (3 checks: trimming/dimensions, ink pattern/stock, altered surface) | The base never asks the first question a grader asks. Any tick forces a "NO-GRADE / do not submit" verdict, zero odds and a $0 graded value. A big money-saver that the base missed. |
| **8-corner tap-to-cycle audit** (sharp / micro / white / ding) | More accurate than one dropdown for "which corners and how many". The eight corners fold into calibrated categories. After Dusten's 11:25 AM ET decision, the caps follow the checklist's stricter rules (see Decisions). |
| **4-edge audit** (pass / rough cut / chip) | Same reasoning. One bad edge versus two maps onto the base's light vs heavy chipping, and rough cuts map onto the base's grace-point edge. |
| **Print registration / focus check** (pass / minor = grace point / fail = cap 8) | Factory print quality is a real eye-appeal factor that none of the base's flaw types model. Inferred numbers: minor scores 9.2 with a 40% gem chance, fail scores 7.6 with an 8 cap. Both are flagged in the handoff. |
| **Number boxes beside the centering sliders** | Precise entry on phones, where dragging a slider to exactly 57 is fiddly. Range clamps match the base's (front 50–85, back 50–95). |
| **Per-stock tip** under the stock picker | Cheap, useful in-context guidance. The checklist's wording is used for chromium/glossy/matte. The "thick" tip is new, since the checklist had no separate thick stock. |
| **SKU / lot ID** field | Needed to tell cards apart in a batch. |
| **PSA 10 grace-point meter** (0/1, 1/1, stacked) | Shows the 'one trivial flaw' rule directly, driven by the base's own grace count. |
| **Break-even PSA 10 rate** in the EV module, shown next to your live PSA 10 odds | Answers "how often must this be a 10 for grading to pay?" using the checklist's formula. |
| **Prep-to-ship checklist** (microfiber wipe, sleeve, card saver, pull tab, portal match) | Useful pre-submission hygiene, kept as a simple tick list. |
| **Batch queue**: save card, summary stats, delete, clear-with-confirm, **CSV export** | The base evaluates one card at a time. A submission is a batch, so this is the highest-value addition. It is local only: `localStorage` key `alphacard_pregrade_batch_v1`, validated on load, no server or database. The CSV neutralises cells starting with `= + - @` so a card name can't run as a spreadsheet formula. |
| **Reference guide modal** (centering table, structural ceilings) | Quick cheat sheet. The table is rewritten to match this engine's actual cutoffs (a unit test pins the boundaries). |
| **Sticky mobile summary bar** | Not from either file. The long single-page form needed a live result on phones. |

## DROPPED (and why)

| Dropped | Reason |
|---|---|
| **7-step wizard** (stepper, previous/next) | It would hide the live card map and force a linear flow. The base's single workspace shows everything at once, and the page keeps the checklist's *order of inspection* via numbered sections 1–6. |
| **Checklist per-category surface radios** (scratch, dimple, gloss; front and back), and its eye-appeal rows for balance, specks and gloss | Fully covered, and more precisely, by the pin-based flaw mapper (type × zone × visibility × size, per side). Keeping both would double-count the same flaw. "Border balance" duplicates the centering sliders. |
| **Checklist grading engine and odds** (fixed 75/22/3 and 35/55/10 tables, coarse centering caps of 6 for front >70 and back >90) | The base's continuous 6-bucket model and finer centering cutoffs are the more detailed model. Mixing two calibrations would give contradictory ceilings. |
| **Foil / acetate stock option** | The base has no calibration for it. Dusten confirmed at 11:25 AM ET: no foil/acetate stock. |
| **Manual 3-slider odds override** (10/9/≤8) | The base's EV uses the full 6-bucket live odds. A 3-bucket override would contradict that model and the page's own dashboard. |
| **"Card logged to batch" prep tick** | Redundant: the batch queue shows that. |
| **Checklist visual shell** (own CSS variables, Google fonts, Tailwind CDN script, toast and modal markup) | The page uses AlphaCard's existing dark Tailwind theme, layout and nav, with no external scripts or fonts. |
| **Base's Tailwind CDN `<script>` and inline `onclick` handlers** | Replaced by typed React components and a pure engine module. |

## Bug fixed in the port

In the base, a front centering worse than 80/20 (PSA 4 cap) reached the probability model with a ceiling below every bucket. All weights were zero, so the result was **NaN probabilities, a phantom "4" bucket and a "most likely PSA 10"**. The port puts 100% in the "≤5" bucket for that case (covered by a test). Everything else matches the original exactly.

## Other behaviour notes

- **No-grade kill-switch** sets all grade odds to zero, shows NO-GRADE and "Do Not Submit", treats gross EV as $0 (net is minus fee and raw value), and is saved to the batch as "Sell Raw / NO-GRADE".
- The **batch verdict** maps the base's EV verdicts: Strong Submit is "Submit", Coin Flip/Marginal is "Borderline", Sell Raw or Do Not Submit is "Sell Raw".
- **Saving to the batch** resets the card but keeps the grading fee, because comps and raw value are per card.
- **Nothing is sent anywhere**: no API calls, no database, no env vars, no external services.

## Decisions (Dusten, 11:25 AM ET, 7 Dec 2026)

Answered when PR #26 was approved:

1. **Corner strictness — use the checklist's stricter caps.** 1 white touch caps the grade at PSA 8 (was 9 under the base). 2 white touches cap it at PSA 7. A ding still caps at PSA 6. 1 micro-touch is still PSA 9, and 2+ micro-touches (or 1 white plus any micros) are still PSA 8.
   - **3+ white touches stay at the same PSA 7 cap as 2.** This matches the checklist (`count of whites >= 2` → cap 7); it does not drop further unless a corner is dinged.
   - **3+ micro-touches stay at the same PSA 8 cap as 2**, also matching the checklist (`count of micros >= 2`).
   - Scores used: 1 white touch is 8.0 (cap 8); 2+ whites are 6.8 (cap 7). The other corner scores are unchanged.
   - The reference guide on the page was updated to match.
2. **No foil / acetate stock.**
3. **Keep the batch queue browser-only.** No account-level table or migration.
4. **Print-quality numbers** were not answered, so they stay as built (minor = grace point with a 40% gem chance; fail = cap 8).

## Open questions

The four questions above are settled. Nothing else is pending.
