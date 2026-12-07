// Shared store name and QR target for packing slips.
//
// Plain JavaScript so the Pi print script (print-one-order.mjs), which starts
// under plain node before the tsx loader, can import it. The TypeScript
// wrappers re-export these values. Env still overrides either field.

export const DEFAULT_STORE_NAME = 'GaleForce Cards';
export const DEFAULT_STORE_URL = 'https://www.ebay.com/str/galeforcecards';

export function resolveStoreBranding(store = {}) {
  return {
    storeName: store.storeName?.trim() || DEFAULT_STORE_NAME,
    storeUrl: store.storeUrl?.trim() || DEFAULT_STORE_URL,
  };
}
