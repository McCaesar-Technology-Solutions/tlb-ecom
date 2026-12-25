import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const sql = readFileSync(resolve(root, "supabase/migrations/20261225160000_tlb_cp73_order_fulfillment.sql"), "utf8");
const addressOps = readFileSync(resolve(root, "src/lib/order-fulfillment.ts"), "utf8");
const adminOps = readFileSync(resolve(root, "src/lib/admin-ops.ts"), "utf8");
const accountQueries = readFileSync(resolve(root, "src/lib/queries/account.ts"), "utf8");
const accountCard = readFileSync(resolve(root, "src/components/site/AccountOrderCard.tsx"), "utf8");
describe("CP73 fulfillment SQL contract", () => {
  test("adds delivery fields, timeline table, and least-privilege grants", () => {
    assert.match(sql, /ADD COLUMN IF NOT EXISTS shipping_region TEXT/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS shipping_instructions TEXT/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public.order_fulfillment_events/);
    assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
    assert.match(sql, /GRANT SELECT ON TABLE public.order_fulfillment_events TO authenticated/);
    assert.match(sql, /REVOKE ALL ON TABLE public.order_fulfillment_events FROM PUBLIC, anon, authenticated/);
    assert.match(sql, /own order fulfillment events select/);
    assert.match(sql, /o.user_id = auth.uid\(\)/);
    assert.doesNotMatch(sql, /GRANT ALL ON TABLE public.orders TO authenticated/);
    assert.doesNotMatch(sql, /GRANT INSERT ON TABLE public.orders/);
    assert.doesNotMatch(sql, /CREATE TABLE public.deliveries/);
    assert.doesNotMatch(sql, /customer_purchase_orders/);
  });

  test("customer address writes and staff transitions are service_role RPCs", () => {
    assert.match(sql, /CREATE OR REPLACE FUNCTION public.save_order_delivery_address/);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public.staff_transition_order_status/);
    assert.match(sql, /_order.user_id IS DISTINCT FROM p_user_id/);
    assert.match(sql, /Delivery address is required before fulfillment/);
    assert.match(sql, /Invalid order status transition/);
    assert.match(sql, /replayed', true/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public.save_order_delivery_address/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public.staff_transition_order_status/);
    assert.match(
      sql,
      /GRANT EXECUTE ON FUNCTION public\.save_order_delivery_address\(uuid, uuid, text, text, text, text, text, text\)\s+TO service_role/,
    );
    assert.doesNotMatch(
      sql,
      /GRANT EXECUTE ON FUNCTION public\.save_order_delivery_address\(uuid, uuid, text, text, text, text, text, text\)\s+TO authenticated/,
    );
  });

});

describe("CP73 application security contract", () => {
  test("address save is authenticated, owner-checked, and uses the trusted RPC", () => {
    assert.match(addressOps, /requireSupabaseAuth/);
    assert.match(addressOps, /existing.user_id !== context.userId/);
    assert.match(addressOps, /save_order_delivery_address/);
    assert.match(addressOps, /p_user_id: context.userId/);
    assert.doesNotMatch(addressOps, /unit_price|quoted_price|institutional_price/);
  });

  test("staff status changes go through the atomic transition RPC", () => {
    assert.match(adminOps, /staff_transition_order_status/);
    assert.match(adminOps, /p_staff_user_id: context.userId/);
    assert.match(adminOps, /loadStaffAccess/);
    assert.match(adminOps, /reason: z.string/);
    assert.match(adminOps, /p_reason: data.reason/);
  });

  test("missing CP73 RPCs fail closed and never use unsafe legacy writes", () => {
    const statusFn = adminOps.slice(
      adminOps.indexOf("export const updateOrderStatus"),
      adminOps.indexOf("export const cancelOrder"),
    );
    const cancelFn = adminOps.slice(
      adminOps.indexOf("export const cancelOrder"),
      adminOps.indexOf("export const updateQuoteStatus"),
    );

    assert.match(statusFn, /staff_transition_order_status/);
    assert.doesNotMatch(statusFn, /\.from\("orders"\)\s*\n\s*\.update\(/);
    assert.doesNotMatch(statusFn, /fallback/);
    assert.match(
      statusFn,
      /Order status cannot be updated until fulfillment is enabled on the database/,
    );
    assert.match(statusFn, /existing\.status === data\.status/);

    assert.match(cancelFn, /p_reason: data\.reason/);
    assert.doesNotMatch(cancelFn, /fallback/);
    assert.doesNotMatch(
      cancelFn,
      /rpc\("cancel_order_and_restore_stock", \{\s*p_order_id: data\.orderId,\s*\}\)/,
    );
    assert.match(
      cancelFn,
      /Order cancellation cannot proceed until the stock-safe cancellation function is enabled on the database/,
    );
    assert.match(cancelFn, /result\.replayed \|\| previousStatus === "cancelled"/);

    assert.match(
      addressOps,
      /Delivery address cannot be saved until fulfillment is enabled on the database/,
    );
    assert.match(addressOps, /existing.user_id !== context.userId/);
    assert.doesNotMatch(addressOps, /fallback/);
  });

  test("customer order reads stay owner-scoped and do not use catalogue prices", () => {
    const orderHandlers = accountQueries.slice(
      accountQueries.indexOf("export async function fetchAccountOrders"),
      accountQueries.indexOf("const readAccountQuotes"),
    );
    assert.match(orderHandlers, /\.eq\("user_id", userId\)/);
    assert.match(orderHandlers, /order_fulfillment_events/);
    assert.doesNotMatch(orderHandlers, /supabaseAdmin/);
    assert.doesNotMatch(accountCard, /institutional_price|from\("products"\)/);
    assert.match(accountCard, /Review address/);
    assert.match(accountCard, /Submit address/);
  });
});
