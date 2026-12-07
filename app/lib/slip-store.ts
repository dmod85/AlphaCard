export {
  DEFAULT_STORE_NAME,
  DEFAULT_STORE_URL,
  resolveStoreBranding,
} from './slip-store-defaults.mjs';

export type StoreBranding = {
  storeName?: string | null;
  storeUrl?: string | null;
};
