import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("public catalogue projection and mapped route DTO exclude all pricing", () => {
  const queries = source("src/lib/queries/products.ts");
  assert.doesNotMatch(queries, /\bprice\b|institutional_price|\.select\("\*"\)|categories!inner\(\*\)|categories\(\*\)/);
  assert.match(queries, /const PRODUCT_COLUMNS = "id, slug, name, description, category_id, unit_label, sku, image_url, stock_quantity, low_stock_threshold"/);
  assert.match(queries, /\.eq\("is_active", true\)/);
  assert.match(queries, /\.is\("deleted_at", null\)/);
  assert.match(queries, /productSearchOrFilter/);
  assert.match(queries, /\.gt\("stock_quantity", 0\)/);
  assert.match(queries, /categories!inner\(/);
  assert.match(source("src/routes/product.$id.tsx"), /fetchProductBySlug\(params.id\)/);
});

test("customer pages cannot format product list prices or sort by price", () => {
  for (const path of [
    "src/components/site/ProductCard.tsx",
    "src/routes/product.$id.tsx",
    "src/routes/shop.tsx",
    "src/routes/cart.tsx",
    "src/routes/quote.index.tsx",
    "src/routes/checkout.index.tsx",
    "src/routes/_authenticated/experiments.tsx",
    "src/components/site/Header.tsx",
  ]) {
    assert.doesNotMatch(source(path), /formatGHS|\.price\b|institutional_price|price-asc|price-desc/, path);
  }
});

test("staff catalogue prices stay on authenticated service-role reads", () => {
  const products = source("src/lib/catalog-ops.ts");
  assert.match(products, /listAdminProducts = createServerFn/);
  assert.match(products, /await loadStaffAccess\(context.userId\)/);
  assert.match(products, /institutional_price/);
  assert.match(products, /supabaseAdmin/);
});

test("staff quotation reads stay on authenticated service-role endpoints", () => {
  const admin = source("src/lib/queries/admin.ts");
  assert.match(admin, /readStaffQuotes = createServerFn/);
  assert.match(admin, /await loadStaffAccess\(context\.userId\)/);
  const quoteReads = admin.slice(admin.indexOf("const readStaffQuotes"), admin.indexOf("export function useAdminOrders"));
  assert.doesNotMatch(quoteReads, /supabase\.from\("quotes"\)|supabase\.from\("quote_items"\)/);
  assert.match(quoteReads, /supabaseAdmin/);
});

test("fulfillment mail templates stay price-free and cron path is unchanged", () => {
  assert.equal(source("vercel.json").includes("/api/cron/transactional-email"), true);
  const templates = source("src/server/mail/templates.ts");
  const commerce = source("src/server/mail/commerce.ts");
  assert.match(templates, /order-confirmed/);
  assert.match(templates, /order-delivered/);
  assert.match(commerce, /order-confirmed/);
  assert.match(commerce, /order-delivered/);
  assert.doesNotMatch(templates, /\bprice\b|institutional_price|quoted_price/);
  assert.doesNotMatch(commerce, /\bprice\b|institutional_price|quoted_price/);
});
