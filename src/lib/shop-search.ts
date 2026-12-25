const SHOP_SORTS = ["name-desc", "newest"] as const;

export type ShopSort = (typeof SHOP_SORTS)[number];

/** Name order is the default and is stored as an absent sort param. */
export function normalizeShopSort(value: unknown): ShopSort | undefined {
  if (value === "name-desc" || value === "newest") return value;
  return undefined;
}
