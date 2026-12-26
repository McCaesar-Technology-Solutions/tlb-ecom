import type { Enums, Tables } from "@/integrations/supabase/types";

export type AccountQuoteItem = Pick<Tables<"quote_items">, "id" | "product_name" | "quantity" | "quoted_price">;

export type AccountQuote = Pick<
  Tables<"quotes">,
  | "id"
  | "reference"
  | "created_at"
  | "status"
  | "notes"
  | "contact_name"
  | "contact_email"
  | "contact_phone"
  | "institution"
> & {
  quote_items: AccountQuoteItem[];
  linked_order_reference?: string | null;
};

type QuoteReadRow = AccountQuote & {
  user_id: string;
  pricing_released: boolean;
};

export function customerCanSeeQuotePricing(status: Enums<"quote_status">, released: boolean): boolean {
  return released === true && (status === "quoted" || status === "accepted" || status === "declined");
}

/** Explicit customer DTO. Draft staff prices stay hidden until release. */
export function projectCustomerQuote(row: QuoteReadRow, authenticatedUserId: string): AccountQuote {
  if (!authenticatedUserId || row.user_id !== authenticatedUserId) throw new Error("Unauthorized");
  const pricingReleased = customerCanSeeQuotePricing(row.status, row.pricing_released);
  return {
    id: row.id,
    reference: row.reference,
    created_at: row.created_at,
    status: row.status,
    notes: row.notes,
    contact_name: row.contact_name,
    contact_email: row.contact_email,
    contact_phone: row.contact_phone,
    institution: row.institution,
    quote_items: row.quote_items.map((item) => ({
      id: item.id,
      product_name: item.product_name,
      quantity: item.quantity,
      quoted_price: pricingReleased ? item.quoted_price : null,
    })),
    linked_order_reference: row.linked_order_reference ?? null,
  };
}
