import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertValidQuoteTransition } from "@/lib/commerce-status";

const quoteInputSchema = z.object({
  userId: z.string().uuid(),
  submissionNonce: z.string().uuid(),
  institution: z.string().trim().max(200).nullable(),
  contact: z.object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(200),
    phone: z.string().trim().min(1).max(50),
  }),
  notes: z.string().trim().max(2000).optional(),
  items: z
    .array(
      z.object({
        product_id: z.string().uuid(),
        quantity: z.number().int().positive(),
      }),
    )
    .min(1),
});

function mapQuoteError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("unauthorized")) return "Unauthorized";
  if (lower.includes("no items") || lower.includes("empty quote")) return "Empty quote";
  if (lower.includes("not found") || lower.includes("not available") || lower.includes("invalid product")) {
    return "Invalid product";
  }
  if (lower.includes("invalid quantity") || lower.includes("quantity")) return "Invalid quantity";
  return "Quote creation failed";
}

export const createQuote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => quoteInputSchema.parse(data))
  .handler(async ({ data, context }) => {
    if (data.userId !== context.userId) {
      throw new Error("Unauthorized");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: result, error } = await supabaseAdmin.rpc("create_quote_with_items", {
      p_user_id: context.userId,
      p_institution: data.institution ?? "",
      p_contact_name: data.contact.name,
      p_contact_email: data.contact.email,
      p_contact_phone: data.contact.phone,
      p_notes: data.notes ?? "",
      p_items: data.items,
      p_submission_nonce: data.submissionNonce,
    });

    if (error) {
      console.error("[createQuote]", error.message);
      throw new Error(mapQuoteError(error.message));
    }

    const payload = result as { quote_id?: string; reference?: string } | null;
    if (!payload?.quote_id || !payload.reference) {
      throw new Error("Quote creation failed");
    }

    const quoteId = String(payload.quote_id);
    const { data: quote } = await supabaseAdmin
      .from("quotes")
      .select("id, reference, contact_email, user_id")
      .eq("id", quoteId)
      .maybeSingle();

    if (quote?.user_id && quote.user_id !== context.userId) {
      throw new Error("Unauthorized");
    }

    const created = {
      quoteId,
      reference: quote?.reference ?? String(payload.reference),
    };

    const { enqueueQuoteCreatedFromRecord, notifyAfterCommerceCommit } = await import(
      "@/server/mail/commerce"
    );
    const { createQuoteSubmittedNotification, runAfterCommerceCommit } = await import(
      "@/server/notifications/commerce"
    );

    return notifyAfterCommerceCommit(created, () =>
      runAfterCommerceCommit([
        {
          channel: "transactional-email",
          run: () =>
            enqueueQuoteCreatedFromRecord({
              id: quoteId,
              reference: created.reference,
              contactEmail: quote?.contact_email ?? null,
            }),
        },
        {
          channel: "customer-notifications",
          run: () =>
            createQuoteSubmittedNotification({
              id: quoteId,
              userId: quote?.user_id ?? context.userId,
              reference: created.reference,
            }),
        },
      ]),
    );
  });

const acceptQuoteSchema = z.object({
  quoteId: z.string().uuid(),
});

export const acceptQuote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => acceptQuoteSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing, error: loadError } = await supabaseAdmin
      .from("quotes")
      .select("id, reference, status, user_id, pricing_released")
      .eq("id", data.quoteId)
      .maybeSingle();

    if (loadError) {
      console.error("[acceptQuote]", loadError.message);
      throw new Error("Could not accept quotation");
    }
    if (!existing) {
      throw new Error("Quote not found");
    }
    if (existing.user_id !== context.userId) {
      throw new Error("Unauthorized");
    }
    if (!existing.pricing_released) {
      throw new Error("This quotation has not been issued");
    }

    if (existing.status !== "accepted") {
      assertValidQuoteTransition(existing.status, "accepted");
    }

    const { data: payload, error } = await supabaseAdmin.rpc("accept_quote", {
      p_quote_id: data.quoteId,
    });

    if (error) {
      console.error("[acceptQuote]", error.message);
      const lower = error.message.toLowerCase();
      if (lower.includes("cannot be accepted")) throw new Error("This quotation cannot be accepted yet");
      if (lower.includes("not found")) throw new Error("Quote not found");
      if (lower.includes("has not been issued")) throw new Error("This quotation has not been issued");
      throw new Error("Could not accept quotation");
    }

    const result = payload as {
      quote_id?: string;
      reference?: string;
      status?: string;
      replayed?: boolean;
    } | null;

    if (!result?.quote_id || result.status !== "accepted") {
      throw new Error("Could not accept quotation");
    }

    return {
      quoteId: String(result.quote_id),
      reference: String(result.reference ?? existing.reference),
      status: "accepted" as const,
      replayed: Boolean(result.replayed),
    };
  });

const confirmQuoteOrderSchema = z.object({
  quoteId: z.string().uuid(),
  submissionNonce: z.string().uuid(),
  shipping: z.object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(200),
    phone: z.string().trim().min(7).max(40),
    address: z.string().trim().min(5).max(500),
    city: z.string().trim().min(1).max(120),
    region: z.string().trim().min(1).max(80),
    instructions: z.string().trim().max(500).optional(),
  }),
});

function mapConfirmQuoteOrderError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("unauthorized")) return "Unauthorized";
  if (lower.includes("not found")) return "Quote not found";
  if (lower.includes("has not been accepted")) return "Accept this quotation before confirming an order";
  if (lower.includes("has not been issued")) return "This quotation has not been issued";
  if (lower.includes("prices are incomplete")) return "Quoted prices are incomplete";
  if (lower.includes("insufficient stock")) return "Insufficient stock for one or more products";
  if (lower.includes("not available")) return "A product on this quotation is no longer available";
  if (lower.includes("invalid recipient")) return "Enter the recipient name";
  if (lower.includes("invalid email")) return "Enter a valid email";
  if (lower.includes("invalid phone")) return "Enter a valid phone number";
  if (lower.includes("invalid delivery address")) return "Enter the delivery address";
  if (lower.includes("invalid city")) return "Enter the city or town";
  if (lower.includes("invalid region")) return "Enter the region";
  if (lower.includes("deadlock") || lower.includes("serialization") || lower.includes("confirmation is busy")) {
    return "Order confirmation is busy. Retry to open the existing order.";
  }
  return "Could not confirm this order";
}

export const confirmAcceptedQuoteOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => confirmQuoteOrderSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing, error: loadError } = await supabaseAdmin
      .from("quotes")
      .select("id, reference, status, user_id, pricing_released, contact_email")
      .eq("id", data.quoteId)
      .maybeSingle();

    if (loadError) {
      console.error("[confirmAcceptedQuoteOrder]", loadError.message);
      throw new Error("Could not confirm this order");
    }
    if (!existing) {
      throw new Error("Quote not found");
    }
    if (existing.user_id !== context.userId) {
      throw new Error("Unauthorized");
    }

    const { data: payload, error } = await supabaseAdmin.rpc("confirm_accepted_quote_order", {
      p_user_id: context.userId,
      p_quote_id: data.quoteId,
      p_shipping_name: data.shipping.name,
      p_shipping_email: data.shipping.email,
      p_shipping_phone: data.shipping.phone,
      p_shipping_address: data.shipping.address,
      p_shipping_city: data.shipping.city,
      p_shipping_region: data.shipping.region,
      p_shipping_instructions: data.shipping.instructions ?? "",
      p_submission_nonce: data.submissionNonce,
    });

    if (error) {
      console.error("[confirmAcceptedQuoteOrder]", error.message);
      const { data: linked } = await supabaseAdmin
        .from("orders")
        .select("id, reference")
        .eq("source_quote_id", data.quoteId)
        .eq("user_id", context.userId)
        .maybeSingle();
      if (linked?.id && linked.reference) {
        return {
          orderId: String(linked.id),
          orderReference: String(linked.reference),
          quoteId: existing.id,
          quoteReference: existing.reference,
          replayed: true,
        };
      }
      throw new Error(mapConfirmQuoteOrderError(error.message));
    }

    const result = payload as {
      order_id?: string;
      order_reference?: string;
      quote_id?: string;
      replayed?: boolean;
    } | null;

    if (!result?.order_id || !result.order_reference) {
      throw new Error("Could not confirm this order");
    }

    const orderId = String(result.order_id);
    const orderReference = String(result.order_reference);
    const replayed = Boolean(result.replayed);

    const response = {
      orderId,
      orderReference,
      quoteId: String(result.quote_id ?? existing.id),
      quoteReference: existing.reference,
      replayed,
    };

    if (replayed) {
      return response;
    }

    const { data: orderRow } = await supabaseAdmin
      .from("orders")
      .select("id, reference, shipping_email, user_id")
      .eq("id", orderId)
      .eq("user_id", context.userId)
      .maybeSingle();

    const { enqueueOrderCreatedFromRecord, notifyAfterCommerceCommit } = await import(
      "@/server/mail/commerce"
    );
    const { createOrderCreatedNotification, runAfterCommerceCommit } = await import(
      "@/server/notifications/commerce"
    );

    return notifyAfterCommerceCommit(response, () =>
      runAfterCommerceCommit([
        {
          channel: "transactional-email",
          run: () =>
            enqueueOrderCreatedFromRecord({
              id: orderId,
              reference: orderReference,
              shippingEmail: orderRow?.shipping_email ?? existing.contact_email,
            }),
        },
        {
          channel: "customer-notifications",
          run: () =>
            createOrderCreatedNotification({
              id: orderId,
              userId: orderRow?.user_id ?? context.userId,
              reference: orderReference,
            }),
        },
      ]),
    );
  });
