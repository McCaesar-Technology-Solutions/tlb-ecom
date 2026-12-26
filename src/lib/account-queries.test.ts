import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const accountQueries = readFileSync(resolve(here, "queries/account.ts"), "utf8");

describe("customer account commerce query scoping", () => {
  test("order list and owned-by-reference fetches constrain user_id", () => {
    assert.match(accountQueries, /export async function fetchAccountOrders\(userId: string\)/);
    assert.match(accountQueries, /\.eq\("user_id", userId\)/);
    assert.match(accountQueries, /export async function fetchOwnedOrderByReference\(/);
    const orderOwned = accountQueries.slice(
      accountQueries.indexOf("export async function fetchOwnedOrderByReference"),
      accountQueries.indexOf("const readAccountQuotes"),
    );
    assert.match(orderOwned, /\.eq\("reference", reference\)/);
    assert.match(orderOwned, /\.eq\("user_id", userId\)/);
    assert.match(accountQueries, /order_fulfillment_events/);
    assert.match(accountQueries, /shipping_region/);
    assert.doesNotMatch(orderOwned, /supabaseAdmin/);
  });

  test("quote list and reference handlers use trusted identity and masked response projection", () => {
    const quoteHandlers = accountQueries.slice(
      accountQueries.indexOf("const readAccountQuotes"),
      accountQueries.indexOf("export function useAccountProfile"),
    );
    assert.equal((quoteHandlers.match(/middleware\(\[requireSupabaseAuth\]\)/g) ?? []).length, 3);
    assert.equal((quoteHandlers.match(/data\.expectedUserId !== context\.userId/g) ?? []).length, 3);
    assert.ok((quoteHandlers.match(/\.eq\("user_id", context\.userId\)/g) ?? []).length >= 3);
    assert.match(quoteHandlers, /\.eq\("reference", data\.reference\)/);
    assert.match(quoteHandlers, /projectCustomerQuote\(/);
    assert.match(quoteHandlers, /supabaseAdmin/);
    assert.doesNotMatch(quoteHandlers, /supabase\.from|select\("\*"\)/);
    assert.match(accountQueries, /export async function fetchAccountQuotes\(userId: string\)/);
    assert.match(accountQueries, /readAccountQuotes\(\{ data: \{ expectedUserId: userId \} \}\)/);
    assert.match(accountQueries, /readOwnedQuote\(\{ data: \{ reference, expectedUserId: userId \} \}\)/);
    assert.match(accountQueries, /readOwnedQuoteById\(\{ data: \{ quoteId, expectedUserId: userId \} \}\)/);
  });

  test("confirmation CTAs use account history search", () => {
    const checkout = readFileSync(resolve(here, "../routes/checkout.confirmed.tsx"), "utf8");
    const quote = readFileSync(resolve(here, "../routes/quote.confirmed.tsx"), "utf8");
    assert.match(checkout, /accountHistorySearch\("order", query\.data\.reference\)/);
    assert.match(quote, /accountHistorySearch\("quote", query\.data\.reference\)/);
    assert.match(checkout, /fetchOwnedOrderByReference\(ref!, user!\.id\)/);
    assert.match(quote, /fetchOwnedQuoteByReference\(ref!, user!\.id\)/);
  });

  test("privileged quote reads only import the server client dynamically in handlers", () => {
    assert.equal(accountQueries.includes("SUPABASE_SERVICE_ROLE_KEY"), false);
    assert.equal((accountQueries.match(/await import\("@\/integrations\/supabase\/client\.server"\)/g) ?? []).length, 3);
    assert.doesNotMatch(accountQueries, /import \{ supabaseAdmin \} from/);
    const orderReads = accountQueries.slice(
      accountQueries.indexOf("export async function fetchAccountOrders"),
      accountQueries.indexOf("const readAccountQuotes"),
    );
    assert.equal(orderReads.includes("supabaseAdmin"), false);
    assert.equal(orderReads.includes("client.server"), false);
  });
});
