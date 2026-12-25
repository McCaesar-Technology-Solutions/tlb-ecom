import assert from "node:assert/strict";
import { test } from "node:test";
import { projectPublicProduct } from "./catalogue-projection.ts";

test("public catalogue DTO serializes only allowed product and category fields", () => {
  const fixture = {
    id: "db-id", slug: "glass-flask", name: "Glass flask", description: "Heat resistant",
    category_id: "c1", unit_label: "each", sku: "FL-1", image_url: null,
    stock_quantity: 9, low_stock_threshold: 5,
    price: 150, institutional_price: 120, cost_price: 80,
    categories: { id: "c1", slug: "glassware", name: "Glassware", description: null, internal_margin: 7 },
  };
  const result = projectPublicProduct(fixture, (slug) => `/images/${slug}.jpg`);
  assert.deepEqual(result, {
    id: "glass-flask", slug: "glass-flask", productId: "db-id", name: "Glass flask",
    description: "Heat resistant", categoryId: "c1", categorySlug: "glassware", categoryName: "Glassware",
    unit: "each", sku: "FL-1", image: "/images/glassware.jpg", hasProductImage: false,
    stock_quantity: 9, low_stock_threshold: 5,
  });
  assert.doesNotMatch(JSON.stringify(result), /price|internal_margin|150|120|80/);
});

test("catalogue DTO preserves product photo and handles absent category", () => {
  const result = projectPublicProduct({
    id: "db-id", slug: "flask", name: "Flask", description: null,
    category_id: null, unit_label: null, sku: null, image_url: "https://example.test/flask.jpg",
    stock_quantity: 0, low_stock_threshold: 5, categories: null,
  }, () => "/fallback.jpg");
  assert.equal(result.categorySlug, "");
  assert.equal(result.image, "https://example.test/flask.jpg");
  assert.equal(result.hasProductImage, true);
  assert.equal(result.stock_quantity, 0);
});
