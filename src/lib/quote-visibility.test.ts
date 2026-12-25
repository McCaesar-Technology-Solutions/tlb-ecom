import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { customerCanSeeQuotePricing, projectCustomerQuote } from "./quote-visibility.ts";
import type { Enums } from "../integrations/supabase/types.ts";

const owner = "customer-a";
const fixture = (status: Enums<"quote_status">, pricing_released: boolean) => ({
  id: "q1",
  user_id: owner,
  reference: "QT-20261224-ABCDEF",
  created_at: "2026-12-24",
  status,
  notes: null,
  contact_name: "Test customer",
  contact_email: null,
  contact_phone: null,
  institution: null,
  pricing_released,
  staff_internal: "never serialize",
  quote_items: [
    {
      id: "item",
      product_name: "Flask",
      quantity: 2,
      quoted_price: 125.5,
      internal_cost: 60,
    },
  ],
});

describe("customer quotation response boundary", () => {
  for (const status of ["submitted", "reviewed", "declined"] as const) {
    test(`${status} without release never serializes a draft price`, () => {
      const result = projectCustomerQuote(fixture(status, false), owner);
      assert.equal(result.quote_items[0]?.quoted_price, null);
      assert.doesNotMatch(JSON.stringify(result), /125\.5|internal_cost|staff_internal|user_id|pricing_released/);
    });
  }

  for (const status of ["quoted", "accepted", "declined"] as const) {
    test(`${status} after release preserves owner pricing only`, () => {
      const row = fixture(status, true);
      const result = projectCustomerQuote(row, owner);
      assert.equal(result.quote_items[0]?.quoted_price, 125.5);
      assert.doesNotMatch(JSON.stringify(result), /internal_cost|staff_internal|user_id|pricing_released/);
      assert.throws(() => projectCustomerQuote(row, "customer-b"), /Unauthorized/);
      assert.throws(() => projectCustomerQuote(row, ""), /Unauthorized/);
    });
  }

  test("fails closed on inconsistent status or missing release evidence", () => {
    for (const status of ["submitted", "reviewed"] as const) {
      assert.equal(customerCanSeeQuotePricing(status, true), false);
    }
    for (const status of ["quoted", "accepted", "declined"] as const) {
      assert.equal(customerCanSeeQuotePricing(status, false), false);
    }
  });
});
