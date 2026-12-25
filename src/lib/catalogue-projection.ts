import type { Tables } from "../integrations/supabase/types.ts";

export type CatalogProduct = {
  /** Catalogue URL and cart/quote list key (`products.slug`). */
  id: string;
  slug: string;
  /** Live `products.id` (text). Used for order/quote RPCs. */
  productId: string;
  name: string;
  description: string;
  categoryId: string | null;
  categorySlug: string;
  categoryName: string;
  unit: string;
  sku: string | null;
  image: string;
  /** True when `products.image_url` is set; otherwise `image` is a category illustration. */
  hasProductImage: boolean;
  stock_quantity: number;
  low_stock_threshold: number;
};

export type CategoryRow = Pick<Tables<"categories">, "id" | "slug" | "name" | "description">;
type ProductRow = Pick<Tables<"products">,
  "id" | "slug" | "name" | "description" | "category_id" | "unit_label" | "sku" |
  "image_url" | "stock_quantity" | "low_stock_threshold">;
type ProductWithCategory = ProductRow & {
  categories: CategoryRow | CategoryRow[] | null;
};

function categoryFromJoin(row: ProductWithCategory): CategoryRow | null {
  const cat = row.categories;
  if (!cat) return null;
  return Array.isArray(cat) ? (cat[0] ?? null) : cat;
}

export function projectPublicProduct(row: ProductWithCategory, categoryImage: (slug: string) => string): CatalogProduct {
  const category = categoryFromJoin(row);
  const categorySlug = category?.slug ?? "";
  return {
    id: row.slug,
    slug: row.slug,
    productId: row.id,
    name: row.name,
    description: row.description ?? "",
    categoryId: row.category_id,
    categorySlug,
    categoryName: category?.name ?? "",
    unit: row.unit_label ?? "",
    sku: row.sku,
    image: row.image_url || categoryImage(categorySlug),
    hasProductImage: Boolean(row.image_url?.trim()),
    stock_quantity: Number(row.stock_quantity ?? 0),
    low_stock_threshold: Number(row.low_stock_threshold ?? 5),
  };
}
