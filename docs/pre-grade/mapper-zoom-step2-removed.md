# /pre-grade: zoom on the flaw mapper, and step 2 removed

Branch `feat/pre-grade-mapper-zoom` (off master 8dc5b41).

## Zoom on the flaw mapper

- **Mouse wheel** zooms around the cursor. The **+ / − / Fit** buttons are at the bottom-left of the mapper,
  with a zoom readout (100 % = fit).
- **Drag** pans (mouse or one finger).
- **Pinch** zooms and a **two-finger move** pans on touch screens. `touch-action: none` on the mapper stops
  the page from scrolling or zooming instead.
- **Keyboard**, when the mapper is focused: `+` / `-` zoom, `0` fits.
- It reuses the centering tool's view math (`app/lib/centering-view.ts`: fit, zoom about a point, pan, pinch).
  The mapper's "image" is the card in card units (100 × 140). See `app/lib/mapper-zoom.ts`.
- The photo, zone diagram, corner tags and AI boxes are in one transformed layer, so they zoom and pan
  together. Pins and the pending pin keep a constant on-screen size and are positioned with
  `cardPctToScreen`, so they stay on the same card point at any zoom.
- Pin placement converts the pointer position back to card percent with `screenToCardPct` (rounded and
  clamped to 2..98, as before). A click at fit gives the same percent as the old handler.
- **Tap vs pan:** a press that moves more than 6 px, or that involves two fingers, never drops a pin.
  Pressing a pin selects it (a drag that starts on a pin does not).

## Step 2 removed

The page's step 2 was **"2. Authenticity & alteration gate"**, three checkboxes:
- "Dimensions or edge straightness look off" (trimming / N1 risk)
- "Ink pattern or stock looks wrong"
- "Surface looks altered" (N4–N9 risk)

Any ticked box used to force a no-grade (N1–N9) "DO NOT SUBMIT" verdict.

- The section UI is removed. The following steps are renumbered: 3 → 2 Corners, edges & print; 4 → 3 Centering;
  5 → 4 Interactive flaw mapper; 6 → 5 Prep-to-ship checklist.
- `evaluateCard` now always treats the gate as passed, so the engine never produces the kill switch from it.
  The `gate` field stays in the input and in the saved-card validation, so old drafts still load.
- Saved cards: `fromRow` (loading) and `toRow` (saving) force `gate` to all-false (`withPassedGate`), so old drafts
  with a failed gate load as passed and are re-saved as passed. No DB rows are rewritten until a card is saved again.
- The copied report and desk breakdown can no longer show "DO NOT SUBMIT — no-grade risk" from these checks.
- The reference guide still lists PSA's general rule that authenticity / trimming / altered surfaces are
  no-grade. That is reference text, not a user input.
