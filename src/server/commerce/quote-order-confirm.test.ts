import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const sql = readFileSync(
  resolve(root, "supabase/migrations/20261226120000_tlb_cp81_customer_confirm_quote_order.sql"),
  "utf8",
);
const concurrencySql = readFileSync(
  resolve(root, "supabase/migrations/20261226140000_tlb_cp81_confirm_concurrency.sql"),
  "utf8",
);
const quotesOps = readFileSync(resolve(root, "src/lib/quotes.ts"), "utf8");
const ordersOps = readFileSync(resolve(root, "src/lib/orders.ts"), "utf8");
const reviewUi = readFileSync(
  resolve(root, "src/routes/_authenticated/account.quotes.$quoteId.order.tsx"),
  "utf8",
);
const checkoutUi = readFileSync(resolve(root, "src/routes/checkout.index.tsx"), "utf8");

describe("CP81 quote-to-order SQL contract", () => {
  test("acceptance stays status-only and confirmation is a separate service-role RPC", () => {
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.accept_quote\(p_quote_id UUID\)/);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.confirm_accepted_quote_order/);
    assert.equal(sql.includes("INSERT INTO public.orders") && sql.indexOf("INSERT INTO public.orders") > sql.indexOf("confirm_accepted_quote_order"), true);
    const acceptFn = sql.slice(
      sql.indexOf("CREATE OR REPLACE FUNCTION public.accept_quote"),
      sql.indexOf("CREATE OR REPLACE FUNCTION public.create_order_with_items"),
    );
    assert.equal(acceptFn.includes("INSERT INTO public.orders"), false);
    assert.equal(acceptFn.includes("decrement_stock"), false);
    assert.match(sql, /Direct checkout is disabled/);
    assert.match(sql, /orders_source_quote_id_key/);
    assert.match(sql, /FOR UPDATE/);
    assert.match(sql, /decrement_stock/);
    assert.match(sql, /prevent_accepted_quote_item_change/);
    assert.match(sql, /address_submitted/);
    assert.match(
      sql,
      /GRANT EXECUTE ON FUNCTION public\.confirm_accepted_quote_order\([\s\S]*?\) TO service_role/,
    );
    assert.doesNotMatch(
      sql,
      /GRANT EXECUTE ON FUNCTION public\.confirm_accepted_quote_order\([\s\S]*?\) TO authenticated/,
    );
  });

  test("Stage C locks the quotation before claiming a submission nonce", () => {
    const lockAt = concurrencySql.indexOf("FOR UPDATE");
    const insertAt = concurrencySql.indexOf("INSERT INTO public.commerce_submissions");
    assert.equal(lockAt > 0 && insertAt > lockAt, true);
    assert.match(concurrencySql, /pg_advisory_xact_lock/);
    assert.match(concurrencySql, /deadlock_detected/);
    assert.match(concurrencySql, /Order confirmation is busy/);
    assert.match(concurrencySql, /prevent_accepted_quote_mutation/);
    assert.match(
      concurrencySql,
      /GRANT EXECUTE ON FUNCTION public\.confirm_accepted_quote_order\([\s\S]*?\) TO service_role/,
    );
    assert.doesNotMatch(
      concurrencySql,
      /GRANT EXECUTE ON FUNCTION public\.confirm_accepted_quote_order\([\s\S]*?\) TO authenticated/,
    );
  });
});

describe("CP81 application contract", () => {
  test("customer confirmation is authenticated, owner-scoped, and does not trust browser prices", () => {
    assert.match(quotesOps, /export const confirmAcceptedQuoteOrder/);
    assert.match(quotesOps, /requireSupabaseAuth/);
    assert.match(quotesOps, /existing\.user_id !== context\.userId/);
    assert.match(quotesOps, /p_user_id: context\.userId/);
    assert.match(quotesOps, /confirm_accepted_quote_order/);
    assert.match(quotesOps, /source_quote_id/);
    assert.match(quotesOps, /Order confirmation is busy/);
    assert.doesNotMatch(quotesOps, /quoted_price/);
    assert.doesNotMatch(quotesOps, /unit_price/);
    assert.match(ordersOps, /Direct checkout is disabled/);
    assert.equal(ordersOps.includes("create_order_with_items"), false);
  });

  test("review UI confirms explicitly and checkout no longer places orders", () => {
    assert.match(reviewUi, /Confirm order/);
    assert.match(reviewUi, /confirmAcceptedQuoteOrder/);
    assert.match(reviewUi, /Fulfillment is pending TLB confirmation/);
    assert.match(checkoutUi, /Direct checkout is closed/);
    assert.equal(checkoutUi.includes("createOrder"), false);
    assert.equal(checkoutUi.includes("Place order"), false);
  });
});
