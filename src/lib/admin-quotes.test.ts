import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const adminQueries = readFileSync(resolve(here, "queries/admin.ts"), "utf8");
const adminOps = readFileSync(resolve(here, "admin-ops.ts"), "utf8");
const quotesRoute = readFileSync(resolve(here, "../routes/_authenticated/admin/quotes.tsx"), "utf8");

describe("staff quotation desk reads", () => {
  test("staff quote listing uses authenticated staff-checked server reads", () => {
    const quoteReads = adminQueries.slice(
      adminQueries.indexOf("const readStaffQuotes"),
      adminQueries.indexOf("export function useAdminOrders"),
    );
    assert.match(quoteReads, /middleware\(\[requireSupabaseAuth\]\)/);
    assert.match(quoteReads, /data\.expectedUserId !== context\.userId/);
    assert.match(quoteReads, /await loadStaffAccess\(context\.userId\)/);
    assert.match(quoteReads, /await import\("@\/integrations\/supabase\/client\.server"\)/);
    assert.match(quoteReads, /STAFF_QUOTE_COLUMNS/);
    assert.match(quoteReads, /quoted_price/);
    assert.doesNotMatch(quoteReads, /supabase\.from\("quotes"\)|supabase\.from\("quote_items"\)|select\("\*"\)/);
    assert.match(adminQueries, /export async function fetchAdminQuotes\(userId: string\)/);
    assert.match(adminQueries, /readStaffQuotes\(\{ data: \{ expectedUserId: userId \} \}\)/);
    assert.equal(adminQueries.includes("SUPABASE_SERVICE_ROLE_KEY"), false);
    assert.doesNotMatch(adminQueries, /import \{ supabaseAdmin \} from/);
  });

  test("staff quote writes remain role-checked server operations", () => {
    assert.match(adminOps, /export const updateQuoteStatus/);
    assert.match(adminOps, /export const updateQuoteItemPrice/);
    assert.match(adminOps, /await loadStaffAccess\(context\.userId\)/);
    assert.match(quotesRoute, /useAdminQuotes\(user\?\.id\)/);
    assert.equal(quotesRoute.includes('from("quotes")'), false);
  });
});
