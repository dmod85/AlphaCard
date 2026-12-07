# /pre-grade: mapper photo background, "Every flaw counted", and good-vs-bad example modals

Branch `feat/pre-grade-mapper-photo` (off master 874d0b0). Browser-only changes; no schema, env, Pi or eBay changes.

## 1. Card photo as the flaw mapper background

- When a front and/or back photo is loaded in the centering tool, that photo is used as the background
  of the mapper for the matching side.
- The photo is cropped to the outer guides (the card edge). The crop is positioned with percentage CSS
  (`app/lib/mapper-photo.ts` → `imagePlacementStyle`), so the card edge meets the mapper's card outline
  and the normalized pin/AI-box coordinates (0–100 % of the card) line up with the photo.
- If the card in the photo isn't exactly 2.5/3.5, the photo is stretched slightly to fill the outline.
- Flaw pins and AI flaw boxes are drawn on top of the photo (AI boxes: dashed when confidence < 0.4).
- Under the mapper: a "Card photo background" checkbox and an opacity slider (20–100 %, default 70 %).
- No photo for the active side → the original zone diagram is shown.
- Photos are never sent to or saved in Supabase. A reopened saved draft shows the diagram until a photo
  is uploaded again.

## 2. Every flaw counted

Audit of what the engine (`app/lib/pre-grade.ts`) did before:

| Flaw source | Counted in grade before? | Own line in desk breakdown / report before? |
|---|---|---|
| Mapper pins / flaw list (manual) | Yes, one `Pin #N` factor each | Yes |
| AI-found flaws kept as pins | Yes, one `Pin #N` factor each | Yes (not marked as AI) |
| Per-corner audit (8 corners) | Yes, but combined into ONE `Base Corners` factor | No individual lines |
| Per-edge audit (4 edges, not per side) | Yes, but combined into ONE `Base Edges` factor | No individual lines |
| Print quality | Yes, one `Print Quality` factor | Yes |

What changed:

- New `app/lib/pre-grade-flaw-items.ts` builds one line per flaw: each imperfect corner, each non-pass
  edge, a print problem, and each pin (manual or AI). Each line shows side, zone, severity, cap, grace
  use and an AI tag.
- Corner and edge lines show the combined category cap the engine actually applies (e.g. two whites →
  corners cap 7), plus "(alone: PSA n)" when that single corner/edge would have a different cap or
  grace on its own.
- The list appears under "Grader's desk breakdown" as "Every flaw counted (N)" and in the copied report.
- The grade math is unchanged (stricter corner caps, print weights and the grace window are as merged).
  Known behaviour, not changed: the moderate-stacking −0.55 is applied once when 2+ factors are at the
  lowest tier, so a 3rd or 4th identical flaw doesn't lower the score further. Edges are stored once per
  edge for the whole card, not per side.

## 3. Good-vs-bad example modals

- An (i) button sits next to each grading section: corners, edges and print (section 2 header, was 3),
  centering (section 3 header, was 4) and surface flaws ("Log surface / structural flaw").
- Each opens a modal titled "<topic>: PSA 10 vs not a 10" with side-by-side examples:
  - Corners: razor sharp (10) → 1 micro-touch (cap 9) → 1 white touch (cap 8) → 2+ white touches (cap 7)
    → frayed / ding (cap 6).
  - Edges: clean cut (10) → rough cut minor (10, grace) → chip / nick (cap 8) → 2+ chipped edges (cap 7).
  - Print quality: pass (10) → minor softness (10, grace) → out of register / dull (cap 8).
  - Centering (front): 50/50 (10) → 55/45 (10, borderline grace) → 60/40 (9) → 65/35 (8) → 70/30 (7).
  - Surface: clean (10) → faint back hairline (10, grace) → front hairline in raking light (9) →
    visible scratch (8) → deep scratch (≤5) → small crease (6; medium or larger 5).
- Captions and badges are computed by running the engine on a card whose only problem is that example
  (`app/lib/pre-grade-examples.ts`), and tests check that every caption's "PSA n" matches the engine.
- The drawings are SVG illustrations written in code (magnified corner, edge, surface, centering
  diagram with left/right border measurements). No PSA or other photos are used.
- If the user has loaded a photo, each example also shows a "Your card" crop of the matching zone
  (top-right corner, right edge, centre surface, or whole card for centering), with a front/back switch
  when both are loaded. Browser-only.
- Accessibility: `role="dialog"`, `aria-modal`, labelled by the title, focus moves to Close on open,
  Tab is trapped in the modal, Esc closes it, and focus returns to the (i) button. On phones the modal
  is a full-width bottom sheet and the topic tabs scroll horizontally.
