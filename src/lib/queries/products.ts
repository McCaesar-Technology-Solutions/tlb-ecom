import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { productImage } from "@/lib/catalog-utils";
import { productSearchOrFilter } from "@/lib/product-search";
import { projectPublicProduct, type CatalogProduct, type CategoryRow } from "@/lib/catalogue-projection";
export type { CatalogProduct } from "@/lib/catalogue-projection";

export type CatalogCategory = {
  id: string;
  slug: string;
  name: string;
  description: string;
  image: string;
};

function loadError(fallback: string, error: { message: string } | null): Error | null {
  return error ? new Error(fallback) : null;
}

function mapCategory(row: CategoryRow): CatalogCategory {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description ?? "",
    image: productImage(row.slug),
  };
}

const mapProduct = (row: Parameters<typeof projectPublicProduct>[0]) => projectPublicProduct(row, productImage);

// Match the database column allowlist. Never select a complete product row.
const PRODUCT_COLUMNS = "id, slug, name, description, category_id, unit_label, sku, image_url, stock_quantity, low_stock_threshold" as const;
const CATEGORY_COLUMNS = "id, slug, name, description" as const;
const PRODUCT_SELECT = `${PRODUCT_COLUMNS}, categories(${CATEGORY_COLUMNS})` as const;
const PRODUCT_INNER_SELECT = `${PRODUCT_COLUMNS}, categories!inner(${CATEGORY_COLUMNS})` as const;

async function fetchCategories(): Promise<CatalogCategory[]> {
  const { data, error } = await supabase.from("categories").select(CATEGORY_COLUMNS).order("name");
  const err = loadError("Could not load categories", error);
  if (err) throw err;
  return (data ?? []).map(mapCategory);
}

export async function fetchProductBySlug(slug: string): Promise<CatalogProduct | null> {
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_SELECT)
    .eq("is_active", true)
    .is("deleted_at", null)
    .eq("slug", slug)
    .maybeSingle();
  const err = loadError("Could not load product", error);
  if (err) throw err;
  return data ? mapProduct(data) : null;
}

async function fetchProducts(opts: {
  search?: string | undefined;
  categorySlug?: string | undefined;
  sort?: string | undefined;
  inStock?: boolean | undefined;
}): Promise<CatalogProduct[]> {
  const useInnerJoin = Boolean(opts.categorySlug && opts.categorySlug !== "all");
  let query = supabase
    .from("products")
    .select(useInnerJoin ? PRODUCT_INNER_SELECT : PRODUCT_SELECT)
    .eq("is_active", true)
    .is("deleted_at", null);

  if (useInnerJoin) {
    query = query.eq("categories.slug", opts.categorySlug!);
  }

  const searchFilter = productSearchOrFilter(opts.search ?? "");
  if (searchFilter) {
    query = query.or(searchFilter);
  }

  if (opts.inStock) {
    query = query.gt("stock_quantity", 0);
  }

  if (opts.sort === "name-desc") query = query.order("name", { ascending: false });
  else if (opts.sort === "newest") query = query.order("created_at", { ascending: false });
  else query = query.order("name", { ascending: true });

  const { data, error } = await query;
  const err = loadError("Could not load products", error);
  if (err) throw err;
  return (data ?? []).map(mapProduct);
}

async function fetchNewestInCatalogue(limit: number): Promise<CatalogProduct[]> {
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_SELECT)
    .eq("is_active", true)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(limit);
  const err = loadError("Could not load products", error);
  if (err) throw err;
  return (data ?? []).map(mapProduct);
}

async function fetchRelatedProducts(
  categoryId: string,
  excludeProductId: string,
  limit: number,
): Promise<CatalogProduct[]> {
  const { data, error } = await supabase
    .from("products")
    .select(PRODUCT_SELECT)
    .eq("is_active", true)
    .is("deleted_at", null)
    .eq("category_id", categoryId)
    .neq("id", excludeProductId)
    .limit(limit);
  const err = loadError("Could not load products", error);
  if (err) throw err;
  return (data ?? []).map(mapProduct);
}

export function useCategories() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["categories"],
    queryFn: fetchCategories,
  });
  return { data, isLoading, error };
}

export function useProducts(opts: {
  search?: string | undefined;
  categorySlug?: string | undefined;
  sort?: string | undefined;
  inStock?: boolean | undefined;
  enabled?: boolean | undefined;
} = {}) {
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["products", opts.search, opts.categorySlug, opts.sort, opts.inStock],
    queryFn: () => fetchProducts(opts),
    enabled: opts.enabled !== false,
  });
  return { data, isLoading, error, refetch };
}

export function useProduct(slug: string) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["product", slug],
    queryFn: () => fetchProductBySlug(slug),
    enabled: Boolean(slug),
  });
  return { data, isLoading, error };
}

export function useNewestInCatalogue(limit = 8) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["newest-in-catalogue", limit],
    queryFn: () => fetchNewestInCatalogue(limit),
  });
  return { data, isLoading, error };
}

export function useRelatedProducts(categoryId: string, excludeProductId: string, limit = 4) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["related-products", categoryId, excludeProductId, limit],
    queryFn: () => fetchRelatedProducts(categoryId, excludeProductId, limit),
    enabled: Boolean(categoryId) && Boolean(excludeProductId),
  });
  return { data, isLoading, error };
}
