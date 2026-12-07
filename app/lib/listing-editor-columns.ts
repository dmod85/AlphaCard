export const LISTING_EDITOR_PRIORITY_COLS = [
  'Sport',
  'Player/Athlete',
  'Team',
  'Manufacturer',
  'Set',
  'Parallel/Variety',
  'Insert Set',
  'Insert',
  'Card Number',
  'League',
  'Season',
  'Year Manufactured',
] as const;

export type ListingEditorPriorityCol = (typeof LISTING_EDITOR_PRIORITY_COLS)[number];
