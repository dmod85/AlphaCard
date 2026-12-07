// Shared store name and QR target for packing slips.
//
// Website slips already get these from STORE_NAME / STORE_URL (Vercel). The Pi
// print path had neither, so it printed "Packing Slip" and no QR. These defaults
// match the public eBay store. Env still overrides either field. The QR target
// was decoded from the 8:00 PM ET website reprint of order 25-15502-39647.

export const DEFAULT_STORE_NAME = 'GaleForce Cards';
export const DEFAULT_STORE_URL = 'https://www.ebay.com/str/galeforcecards';

export type StoreBranding = {
  storeName?: string | null;
  storeUrl?: string | null;
};

export function resolveStoreBranding(store: StoreBranding = {}): { storeName: string; storeUrl: string } {
  return {
    storeName: store.storeName?.trim() || DEFAULT_STORE_NAME,
    storeUrl: store.storeUrl?.trim() || DEFAULT_STORE_URL,
  };
}
