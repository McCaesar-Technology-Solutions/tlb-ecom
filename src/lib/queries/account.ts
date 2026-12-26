import { useQuery } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabase } from "@/integrations/supabase/client";
import { projectCustomerQuote, type AccountQuote, type AccountQuoteItem } from "@/lib/quote-visibility";
import type { Enums, Tables } from "@/integrations/supabase/types";

export type { AccountQuote, AccountQuoteItem };

const PROFILE_COLUMNS =
  "id, full_name, phone, account_type, institution_name, institution_type, approval_status" as const;

const ORDER_COLUMNS =
  "id, reference, created_at, updated_at, status, total, shipping_name, shipping_city, shipping_address, shipping_region, shipping_instructions, shipping_phone, shipping_email, institution, source_quote_id, delivery_address_submitted_at, cancellation_reason, cancelled_at" as const;

const ORDER_EVENT_COLUMNS =
  "id, order_id, event_kind, from_status, to_status, actor_kind, note, created_at" as const;

const ORDER_ITEM_COLUMNS = "id, order_id, product_name, unit_price, quantity, line_total" as const;

const QUOTE_COLUMNS =
  "id, user_id, reference, created_at, status, notes, contact_name, contact_email, contact_phone, institution, pricing_released" as const;

const QUOTE_ITEM_COLUMNS = "id, quote_id, product_name, quantity, quoted_price" as const;

const accountIdentity = z.object({ expectedUserId: z.string().uuid() });
const ownedReference = accountIdentity.extend({ reference: z.string().trim().min(1).max(80) });
const ownedQuoteId = accountIdentity.extend({ quoteId: z.string().uuid() });

export type AccountProfile = Pick<
  Tables<"profiles">,
  | "id"
  | "full_name"
  | "phone"
  | "account_type"
  | "institution_name"
  | "institution_type"
  | "approval_status"
>;

export type AccountProfileUpdate = {
  full_name: string | null;
  phone: string | null;
  institution_name: string | null;
  institution_type: string | null;
};

export type AccountOrderItem = Pick<
  Tables<"order_items">,
  "id" | "product_name" | "unit_price" | "quantity" | "line_total"
>;

export type AccountOrderEvent = {
  id: string;
  event_kind: string;
  from_status: Enums<"order_status"> | null;
  to_status: Enums<"order_status"> | null;
  actor_kind: string;
  note: string | null;
  created_at: string;
};

export type AccountOrder = {
  id: string;
  reference: string;
  created_at: string;
  updated_at: string;
  status: Enums<"order_status">;
  total: number;
  shipping_name: string | null;
  shipping_city: string | null;
  shipping_address: string | null;
  shipping_region: string | null;
  shipping_instructions: string | null;
  shipping_phone: string | null;
  shipping_email: string | null;
  institution: string | null;
  source_quote_id: string | null;
  delivery_address_submitted_at: string | null;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  order_items: AccountOrderItem[];
  fulfillment_events: AccountOrderEvent[];
};

function loadError(fallback: string, error: { message: string } | null): Error | null {
  return error ? new Error(fallback) : null;
}

function emptyToNull(value: string) {
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

export async function fetchAccountProfile(userId: string): Promise<AccountProfile | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("id", userId)
    .maybeSingle();
  const err = loadError("Could not load your account details", error);
  if (err) throw err;
  return data;
}

export async function updateAccountProfile(userId: string, fields: AccountProfileUpdate): Promise<AccountProfile> {
  const { data, error } = await supabase
    .from("profiles")
    .update({
      full_name: fields.full_name,
      phone: fields.phone,
      institution_name: fields.institution_name,
      institution_type: fields.institution_type,
    })
    .eq("id", userId)
    .select(PROFILE_COLUMNS)
    .maybeSingle();
  if (error) {
    console.error("[updateAccountProfile]", error.message);
    throw new Error("Could not save your profile");
  }
  if (!data) throw new Error("Could not save your profile");
  return data;
}

export function normalizeProfileUpdate(input: {
  full_name: string;
  phone: string;
  institution_name: string;
  institution_type: string;
}): AccountProfileUpdate | { error: string } {
  const full_name = emptyToNull(input.full_name);
  if (!full_name || full_name.length > 120) {
    return { error: "Enter a name of up to 120 characters." };
  }
  const phone = emptyToNull(input.phone);
  if (phone && phone.length > 40) {
    return { error: "Enter a shorter phone number." };
  }
  const institution_name = emptyToNull(input.institution_name);
  if (institution_name && institution_name.length > 160) {
    return { error: "Enter a shorter institution name." };
  }
  const institution_type = emptyToNull(input.institution_type);
  if (institution_type && institution_type.length > 80) {
    return { error: "Enter a shorter institution type." };
  }
  return { full_name, phone, institution_name, institution_type };
}

export async function fetchAccountOrders(userId: string): Promise<AccountOrder[]> {
  const { data: orders, error } = await supabase
    .from("orders")
    .select(ORDER_COLUMNS)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  const err = loadError("Could not load orders", error);
  if (err) throw err;
  if (!orders?.length) return [];

  const { data: items, error: itemError } = await supabase
    .from("order_items")
    .select(ORDER_ITEM_COLUMNS)
    .in(
      "order_id",
      orders.map((order) => order.id),
    );
  const itemErr = loadError("Could not load orders", itemError);
  if (itemErr) throw itemErr;

  const itemsByOrder = new Map<string, AccountOrderItem[]>();
  for (const item of items ?? []) {
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push({
      id: item.id,
      product_name: item.product_name,
      unit_price: item.unit_price,
      quantity: item.quantity,
      line_total: item.line_total,
    });
    itemsByOrder.set(item.order_id, list);
  }

  const { data: events, error: eventError } = await supabase
    .from("order_fulfillment_events")
    .select(ORDER_EVENT_COLUMNS)
    .in(
      "order_id",
      orders.map((order) => order.id),
    )
    .order("created_at", { ascending: true });
  const eventErr = loadError("Could not load orders", eventError);
  if (eventErr) throw eventErr;

  const eventsByOrder = new Map<string, AccountOrderEvent[]>();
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
    total: Number(order.total),
    order_items: itemsByOrder.get(order.id) ?? [],
    fulfillment_events: eventsByOrder.get(order.id) ?? [],
  }));
}

export async function fetchOwnedOrderByReference(
  reference: string,
  userId: string,
): Promise<AccountOrder | null> {
  const { data: order, error } = await supabase
    .from("orders")
    .select(ORDER_COLUMNS)
    .eq("reference", reference)
    .eq("user_id", userId)
    .maybeSingle();
  const err = loadError("Could not load this order", error);
  if (err) throw err;
  if (!order) return null;

  const { data: items, error: itemError } = await supabase
    .from("order_items")
    .select(ORDER_ITEM_COLUMNS)
    .eq("order_id", order.id);
  const itemErr = loadError("Could not load this order", itemError);
  if (itemErr) throw itemErr;

  const { data: events, error: eventError } = await supabase
    .from("order_fulfillment_events")
    .select(ORDER_EVENT_COLUMNS)
    .eq("order_id", order.id)
    .order("created_at", { ascending: true });
  const eventErr = loadError("Could not load this order", eventError);
  if (eventErr) throw eventErr;

  return {
    ...order,
    total: Number(order.total),
    order_items: (items ?? []).map((item) => ({
      id: item.id,
      product_name: item.product_name,
      unit_price: item.unit_price,
      quantity: item.quantity,
      line_total: item.line_total,
    })),
    fulfillment_events: (events ?? []).map((event) => ({
      id: event.id,
      event_kind: event.event_kind,
      from_status: event.from_status,
      to_status: event.to_status,
      actor_kind: event.actor_kind,
      note: event.note,
      created_at: event.created_at,
    })),
  };
}

// Client-supplied identity is only a cache/session consistency assertion;
// the query and the response projection always use authenticated context.userId.
const readAccountQuotes = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => accountIdentity.parse(data))
  .handler(async ({ data, context }): Promise<AccountQuote[]> => {
    if (data.expectedUserId !== context.userId) throw new Error("Unauthorized");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: quotes, error } = await supabaseAdmin
      .from("quotes")
      .select(QUOTE_COLUMNS)
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false });
    if (error) throw new Error("Could not load quote requests");
    if (!quotes?.length) return [];

    const { data: items, error: itemError } = await supabaseAdmin
      .from("quote_items")
      .select(QUOTE_ITEM_COLUMNS)
      .in(
        "quote_id",
        quotes.map((quote) => quote.id),
      );
    if (itemError) throw new Error("Could not load quote requests");

    const itemsByQuote = new Map<string, AccountQuoteItem[]>();
    for (const item of items ?? []) {
      const list = itemsByQuote.get(item.quote_id) ?? [];
      list.push({
        id: item.id,
        product_name: item.product_name,
        quantity: item.quantity,
        quoted_price: item.quoted_price,
      });
      itemsByQuote.set(item.quote_id, list);
    }

    const acceptedIds = quotes.filter((quote) => quote.status === "accepted").map((quote) => quote.id);
    const orderRefByQuote = new Map<string, string>();
    if (acceptedIds.length) {
      const { data: linkedOrders, error: linkedError } = await supabaseAdmin
        .from("orders")
        .select("reference, source_quote_id")
        .eq("user_id", context.userId)
        .in("source_quote_id", acceptedIds);
      if (linkedError) throw new Error("Could not load quote requests");
      for (const order of linkedOrders ?? []) {
        if (order.source_quote_id) orderRefByQuote.set(order.source_quote_id, order.reference);
      }
    }

    return quotes.map((quote) =>
      projectCustomerQuote(
        {
          ...quote,
          quote_items: itemsByQuote.get(quote.id) ?? [],
          linked_order_reference: orderRefByQuote.get(quote.id) ?? null,
        },
        context.userId,
      ),
    );
  });

const readOwnedQuote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => ownedReference.parse(data))
  .handler(async ({ data, context }): Promise<AccountQuote | null> => {
    if (data.expectedUserId !== context.userId) throw new Error("Unauthorized");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: quote, error } = await supabaseAdmin
      .from("quotes")
      .select(QUOTE_COLUMNS)
      .eq("user_id", context.userId)
      .eq("reference", data.reference)
      .maybeSingle();
    if (error) throw new Error("Could not load this quote request");
    if (!quote) return null;

    const { data: items, error: itemError } = await supabaseAdmin
      .from("quote_items")
      .select(QUOTE_ITEM_COLUMNS)
      .eq("quote_id", quote.id);
    if (itemError) throw new Error("Could not load this quote request");

    let linkedOrderReference: string | null = null;
    if (quote.status === "accepted") {
      const { data: linkedOrder } = await supabaseAdmin
        .from("orders")
        .select("reference")
        .eq("user_id", context.userId)
        .eq("source_quote_id", quote.id)
        .maybeSingle();
      linkedOrderReference = linkedOrder?.reference ?? null;
    }

    return projectCustomerQuote(
      {
        ...quote,
        quote_items: (items ?? []).map((item) => ({
          id: item.id,
          product_name: item.product_name,
          quantity: item.quantity,
          quoted_price: item.quoted_price,
        })),
        linked_order_reference: linkedOrderReference,
      },
      context.userId,
    );
  });

export async function fetchAccountQuotes(userId: string): Promise<AccountQuote[]> {
  return readAccountQuotes({ data: { expectedUserId: userId } });
}

export async function fetchOwnedQuoteByReference(
  reference: string,
  userId: string,
): Promise<AccountQuote | null> {
  return readOwnedQuote({ data: { reference, expectedUserId: userId } });
}

const readOwnedQuoteById = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => ownedQuoteId.parse(data))
  .handler(async ({ data, context }): Promise<AccountQuote | null> => {
    if (data.expectedUserId !== context.userId) throw new Error("Unauthorized");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: quote, error } = await supabaseAdmin
      .from("quotes")
      .select(QUOTE_COLUMNS)
      .eq("user_id", context.userId)
      .eq("id", data.quoteId)
      .maybeSingle();
    if (error) throw new Error("Could not load this quote request");
    if (!quote) return null;

    const { data: items, error: itemError } = await supabaseAdmin
      .from("quote_items")
      .select(QUOTE_ITEM_COLUMNS)
      .eq("quote_id", quote.id);
    if (itemError) throw new Error("Could not load this quote request");

    let linkedOrderReference: string | null = null;
    if (quote.status === "accepted") {
      const { data: linkedOrder } = await supabaseAdmin
        .from("orders")
        .select("reference")
        .eq("user_id", context.userId)
        .eq("source_quote_id", quote.id)
        .maybeSingle();
      linkedOrderReference = linkedOrder?.reference ?? null;
    }

    return projectCustomerQuote(
      {
        ...quote,
        quote_items: (items ?? []).map((item) => ({
          id: item.id,
          product_name: item.product_name,
          quantity: item.quantity,
          quoted_price: item.quoted_price,
        })),
        linked_order_reference: linkedOrderReference,
      },
      context.userId,
    );
  });

export async function fetchOwnedQuoteById(
  quoteId: string,
  userId: string,
): Promise<AccountQuote | null> {
  return readOwnedQuoteById({ data: { quoteId, expectedUserId: userId } });
}

export function useAccountProfile(userId: string | undefined) {
  return useQuery({
    queryKey: ["profile", userId],
    enabled: Boolean(userId),
    queryFn: () => fetchAccountProfile(userId!),
  });
}

export function useAccountOrders(userId: string | undefined) {
  return useQuery({
    queryKey: ["account-orders", userId],
    enabled: Boolean(userId),
    queryFn: () => fetchAccountOrders(userId!),
  });
}

export function useAccountQuotes(userId: string | undefined) {
  return useQuery({
    queryKey: ["account-quotes", userId],
    enabled: Boolean(userId),
    queryFn: () => fetchAccountQuotes(userId!),
  });
}
