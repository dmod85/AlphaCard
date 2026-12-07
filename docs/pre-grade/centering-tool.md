# /pre-grade centering tool ("Measure from photos")

Front/back centering measured from a scan or photo, inside section 3 (was 4) of /pre-grade.

- Upload (or drop) a front and a back image. Images are read through an object URL and a canvas
  in the browser tab and are never stored. URLs are revoked on replace/remove/unmount. The only upload
  is when you press **Process** (see `ai-process.md`): a resized copy goes to Gemini for that one request.
- Eight draggable guides: card edge (cyan) and print border (pink) on left, right, top and bottom.
- Auto-placement by edge detection (`app/lib/centering-detect.ts`), snapping to detected lines
  while dragging (7 screen px; hold Alt or turn off "Snap to edges" to drag freely).
- Live L/R and T/B ratios with border widths in px; tab labels show both faces at a glance.
- Auto-fills `frontLR/frontTB` or `backLR/backTB` (larger side, clamped to the form's 50-85 front /
  50-95 back). It writes only after a confident detection or after you move a guide, and only through
  the same `setCentering` path as typing. The centering fields stay fully editable and are never
  locked. "Auto-fill form" can be turned off; "Apply to front/back" writes on demand.
- No video scanning or camera/tilt checks (none existed on /pre-grade before this change either).

## From the reference (pre-grade-cards.web.app: centering.js, centerview.js, zoomview.js)

- The edge profile: brightness step across a short window, divided by local brightness, taken as the
  30th percentile over ~96 lines along the side so a line has to run along most of the side.
- Peak picking with non-max suppression and parabolic sub-pixel refinement.
- Snap-to-nearest-candidate while dragging; view math (fit, zoom about a point, pan, pinch, clamped panning).

## Improved / added here

- Works on an ordinary photo with background: finds the card's outer edge first, then re-samples
  along the middle of the detected card for the print border. The reference expects an already
  squared-up crop.
- Polarity independent (light or dark backgrounds), explicit "Cropped to card edge" mode, and a
  hint when a photo looks cropped tight (the tool never guesses that on its own, because a tight crop
  and a borderless card look the same).
- Loupe that follows the selected guide, keyboard control (arrows nudge 1 px, Shift 10 px; 1-8 or [ ]
  pick a guide; +/- zoom; 0 fit; S snap), on-screen nudge buttons and guide chips for touch,
  pinch-zoom and touch dragging, front/back tabs, live per-side ratios, auto-fill to the form.
- Guide ordering is enforced (edge < print border, left < right), so guides cannot cross.

## Known limitations

- Assumes a straight-on, roughly square-to-the-frame image; no perspective/rotation correction.
  A tilted card measures the average border along the middle 70% of each side.
- Detection runs at 1000 px on the long side; guides are refined by hand at full resolution.
- Full-art/borderless cards have no print border to find: guides fall back to a 4% inset and the
  tool says which sides need checking. Busy art touching the border can pull the print-border guide.
