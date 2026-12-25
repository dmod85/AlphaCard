# AlphaCard: Design

## Look
- Dark theme throughout: `<html class="dark">`, body background `#030712`, text `#f9fafb` (`app/styles/globals.css`).
- Palette in `tailwind.config.js`: `alpha.green #00FF87` (brand accent), `red`, `gold`, `cyan`, `purple`, `card #111827`, `border #1F2937`. Surfaces use Tailwind grays (`bg-gray-950`, `bg-gray-900`, borders `border-gray-800`).
- Fonts: Space Grotesk for text, JetBrains Mono for monospace. Numbers in tables use `tabular-nums` and are right-aligned.
- Logo: "Alpha" in green, "Card" in white, with the small uppercase tagline "Card Management".
- Status colors: amber = unsaved edit, green = saved, red = error (Listing Details legend; CFO cells flash saving/saved/error).

## Layout and navigation
- Left sidebar (`w-56`) with emoji-icon links; the active route is `bg-gray-800 text-white`.
- Below the `nav` breakpoint (1680px, `tailwind.config.js`) the sidebar becomes an off-canvas drawer opened by a top bar hamburger, with a dim overlay. Above it the sidebar is always visible.
- The dashboard shell is `h-screen overflow-hidden`; pages scroll inside `main`.
- Wide tables scroll horizontally inside `overflow-x-auto` wrappers rather than shrinking columns.

## Tables and spreadsheets
- CFO Dashboard and Listing Details are dense, spreadsheet-style grids: small text (`text-xs`), click a cell to edit, Enter/Tab/Shift+Tab move between cells and save.
- CFO Dashboard uses a tab bar (CFO Dashboard, Pools Master, eBay Transactions, Acquisitions, Supplies & Overhead) with a subtitle explaining the editing model.
- Keep editing affordances visible: the active cell gets a green ring; changed cells are marked until saved.

## States
- Loading: centered muted text, e.g. "Loading CFO Dashboard from Supabase...".
- Error: red message (`text-red-400`) with a retry button where reloading makes sense.
- Empty: a plain sentence saying what is missing, e.g. "No transactions match the current filters." and "No supplies logged yet. Add sleeves, toploaders, bubble mailers, or store fees above."
- Per-row or per-cell states (loading/error/pending) are shown inline, not as page-wide failures.

## Accessibility
- Icon-only buttons carry `aria-label` ("Open menu", "Close menu"); decorative overlays use `aria-hidden`.
- Keyboard editing must keep working: Tab, Shift+Tab, Enter and Shift+Enter in grids.
- Keep text readable on the dark background (muted grays are for secondary text only) and do not rely on color alone for save/error state.

## UI pull requests
- Include before/after screenshots of each changed screen.
- When layout changes, include desktop (at or above 1680px, sidebar visible) and a narrower width below 1680px (drawer navigation), plus mobile width for pages used on a phone.
- Show relevant loading, empty and error states if the change touches them.
