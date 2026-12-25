import { useQuery } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabase } from "@/integrations/supabase/client";
import { loadStaffAccess } from "@/lib/staff";
import type { Tables } from "@/integrations/supabase/types";

export type AdminOrderItem = Pick<
  Tables<"order_items">,
  "id" | "product_id" | "product_name" | "unit_price" | "quantity" | "line_total"
>;

export type AdminOrderEvent = {
  id: string;
  event_kind: string;
  from_status: Tables<"orders">["status"] | null;
  to_status: Tables<"orders">["status"] | null;
  actor_kind: string;
  note: string | null;
  created_at: string;
};

export type AdminOrder = Tables<"orders"> & {
  order_items: AdminOrderItem[];
  fulfillment_events: AdminOrderEvent[];
};

export type AdminQuoteItem = Pick<
  Tables<"quote_items">,
  "id" | "product_id" | "product_name" | "quantity" | "quoted_price"
>;

export type AdminQuote = Tables<"quotes"> & {
  quote_items: AdminQuoteItem[];
};

function loadError(fallback: string, error: { message: string } | null): Error | null {
  return error ? new Error(fallback) : null;
}

export async function fetchAdminOrders(): Promise<AdminOrder[]> {
  const { data: orders, error } = await supabase
    .from("orders")
    .select("*")
    .order("created_at", { ascending: false });
  const err = loadError("Could not load orders", error);
  if (err) throw err;
  if (!orders?.length) return [];

  const { data: items, error: itemError } = await supabase
    .from("order_items")
    .select("id, order_id, product_id, product_name, unit_price, quantity, line_total")
    .in(
      "order_id",
      orders.map((order) => order.id),
    );
  const itemErr = loadError("Could not load orders", itemError);
  if (itemErr) throw itemErr;

  const itemsByOrder = new Map<string, AdminOrderItem[]>();
  for (const item of items ?? []) {
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push({
      id: item.id,
      product_id: item.product_id,
      product_name: item.product_name,
      unit_price: item.unit_price,
      quantity: item.quantity,
      line_total: item.line_total,
    });
    itemsByOrder.set(item.order_id, list);
  }

  const { data: events, error: eventError } = await supabase
    .from("order_fulfillment_events")
    .select("id, order_id, event_kind, from_status, to_status, actor_kind, note, created_at")
    .in(
      "order_id",
      orders.map((order) => order.id),
    )
    .order("created_at", { ascending: true });
  const eventErr = loadError("Could not load orders", eventError);
  if (eventErr) throw eventErr;

  const eventsByOrder = new Map<string, AdminOrderEvent[]>();
  for (const event of events ?? []) {
    const list = eventsByOrder.get(event.order_id) ?? [];
    list.push({
      id: event.id,
      event_kind: event.event_kind,
      from_status: event.from_status,
      to_status: event.to_status,
      actor_kind: event.actor_kind,
      note: event.note,
      created_at: event.created_at,
    });
    eventsByOrder.set(event.order_id, list);
  }

  return orders.map((order) => ({
    ...order,
    order_items: itemsByOrder.get(order.id) ?? [],
    fulfillment_events: eventsByOrder.get(order.id) ?? [],
  }));
}

const STAFF_QUOTE_COLUMNS =
  "id, user_id, reference, created_at, updated_at, status, notes, contact_name, contact_email, contact_phone, institution, pricing_released" as const;

const STAFF_QUOTE_ITEM_COLUMNS = "id, quote_id, product_id, product_name, quantity, quoted_price" as const;

// Browser JWTs no longer have SELECT on quotation tables. Staff reads go
// through this authenticated endpoint after a server-side role check.
const readStaffQuotes = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ expectedUserId: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }): Promise<AdminQuote[]> => {
    if (data.expectedUserId !== context.userId) throw new Error("Unauthorized");
    await loadStaffAccess(context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: quotes, error } = await supabaseAdmin
      .from("quotes")
      .select(STAFF_QUOTE_COLUMNS)
      .order("created_at", { ascending: false });
    if (error) throw new Error("Could not load quotes");
    if (!quotes?.length) return [];

    const { data: items, error: itemError } = await supabaseAdmin
      .from("quote_items")
      .select(STAFF_QUOTE_ITEM_COLUMNS)
      .in(
        "quote_id",
        quotes.map((quote) => quote.id),
      );
    if (itemError) throw new Error("Could not load quotes");

    const itemsByQuote = new Map<string, AdminQuoteItem[]>();
    for (const item of items ?? []) {
      const list = itemsByQuote.get(item.quote_id) ?? [];
      list.push({
        id: item.id,
        product_id: item.product_id,
        product_name: item.product_name,
        quantity: item.quantity,
        quoted_price: item.quoted_price,
      });
      itemsByQuote.set(item.quote_id, list);
    }

    return quotes.map((quote) => ({
      ...quote,
      quote_items: itemsByQuote.get(quote.id) ?? [],
    }));
  });

export async function fetchAdminQuotes(userId: string): Promise<AdminQuote[]> {
  return readStaffQuotes({ data: { expectedUserId: userId } });
}

export function useAdminOrders(userId: string | undefined) {
  return useQuery({
    queryKey: ["admin-orders", userId],
    enabled: Boolean(userId),
    queryFn: fetchAdminOrders,
  });
}

export function useAdminQuotes(userId: string | undefined) {
  return useQuery({
    queryKey: ["admin-quotes", userId],
    enabled: Boolean(userId),
    queryFn: () => fetchAdminQuotes(userId!),
  });
}

export type AdminProfile = Pick<
  Tables<"profiles">,
  "id" | "full_name" | "phone" | "account_type" | "institution_name" | "institution_type" | "approval_status" | "created_at"
>;

export async function fetchAdminProfiles(): Promise<AdminProfile[]> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, phone, account_type, institution_name, institution_type, approval_status, created_at")
    .order("created_at", { ascending: false });
  const err = loadError("Could not load accounts", error);
  if (err) throw err;
  return data ?? [];
}

export function useAdminProfiles(userId: string | undefined) {
  return useQuery({
    queryKey: ["admin-profiles", userId],
    enabled: Boolean(userId),
    queryFn: fetchAdminProfiles,
  });
}
