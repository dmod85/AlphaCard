import { canonicalizeTitleAcronyms } from '@/app/lib/listing-title';

// Builds the listing title strictly from eBay item specifics:
//   [Set] - [Player/Athlete] [Card Number] - [Parallel/Variety] [Team]
// The Set field is used as-is for Year/Brand/Set (eBay's Set value already
// carries all three, e.g. "2024 Topps Chrome"). Parallel/Variety is omitted
// when it's just "Base". Team is only appended if it fits under MAX_LENGTH.
// Shared by the Listing Details page and /api/ebay/active-listings so both
// build identical titles.
export const TITLE_MAX_LENGTH = 80;

// Live eBay listings carry this as the "Insert Set" item specific; older
// listings here were filled in under "Insert". Use Insert Set when it has a
// value and fall back to Insert when it's blank or "N/A". If both are filled
// and differ, Insert Set wins.
export function resolveInsert(insertSet: string | undefined, insert: string | undefined): string {
  const filled = (v: string | undefined) => {
    const s = (v ?? '').trim();
    return s && s.toLowerCase() !== 'n/a' ? s : '';
  };
  return filled(insertSet) || filled(insert);
}

export function buildTitleFromSpecifics(fields: {
  set: string;
  player: string;
  cardNumber: string;
  parallel: string;
  insert: string;
  insertSet?: string;
  team: string;
  printRun?: string;
}): string {
  const na = (v: string) => v.trim().toLowerCase() === 'n/a' ? '' : v.trim();
  const notBase = (v: string) => v.replace(/[[\]]/g, '').trim().toLowerCase() === 'base' ? '' : v;

  const set = na(fields.set);
  const player = na(fields.player);

  const cardNumberRaw = na(fields.cardNumber);
  const cardNumber = cardNumberRaw
    ? (cardNumberRaw.startsWith('#') ? cardNumberRaw.toUpperCase() : `#${cardNumberRaw.toUpperCase()}`)
    : '';

  const parallel = notBase(na(fields.parallel));
  const insert = notBase(na(resolveInsert(fields.insertSet, fields.insert)));

  const team = na(fields.team);
  const printRunRaw = na(fields.printRun || '');
  const printRun = printRunRaw ? `/${printRunRaw}` : '';

  const parts: string[] = [];
  if (set) parts.push(set);

  if (player) {
    if (set) parts.push('-');
    parts.push(player);
  }

  if (cardNumber) parts.push(cardNumber);

  if (parallel || insert) {
    if (set || player) parts.push('-');
    if (parallel) parts.push(parallel);
    if (insert) parts.push(insert);
  }

  let title = parts.join(' ').replace(/\s{2,}/g, ' ').trim();

  // Print run takes priority over team: only add each if there's room within the title limit
  if (printRun) {
    const withPrintRun = `${title} ${printRun}`.replace(/\s{2,}/g, ' ').trim();
    if (withPrintRun.length <= TITLE_MAX_LENGTH) {
      title = withPrintRun;
    }
  }

  if (team) {
    const withTeam = `${title} ${team}`.replace(/\s{2,}/g, ' ').trim();
    if (withTeam.length <= TITLE_MAX_LENGTH) {
      title = withTeam;
    }
  }

  // Truncate to eBay's 80-character hard limit without splitting words
  if (title.length > TITLE_MAX_LENGTH) {
    const cut = title.lastIndexOf(' ', TITLE_MAX_LENGTH);
    title = title.substring(0, cut > TITLE_MAX_LENGTH - 15 ? cut : TITLE_MAX_LENGTH).trim();
  }

  // eBay's Set catalog uses "Fifa"; titles always keep FIFA (all caps)
  return canonicalizeTitleAcronyms(title);
}
