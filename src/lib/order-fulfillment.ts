import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { deliveryAddressSchema } from "@/lib/delivery-address";

const saveAddressSchema = deliveryAddressSchema.extend({
  orderId: z.string().uuid(),
});

function mapAddressError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("unauthorized")) return "Unauthorized";
  if (lower.includes("not found")) return "Order not found";
  if (lower.includes("cannot be changed")) return "This delivery address can no longer be changed";
  if (lower.includes("invalid recipient")) return "Enter the recipient name";
  if (lower.includes("invalid phone")) return "Enter a valid phone number";
  if (lower.includes("invalid delivery address")) return "Enter the delivery address";
  if (lower.includes("invalid city")) return "Enter the city or town";
  if (lower.includes("invalid region")) return "Enter the region";
  if (lower.includes("invalid delivery instructions")) return "Shorten the delivery instructions";
  if (
    lower.includes("save_order_delivery_address") ||
    lower.includes("schema cache") ||
    lower.includes("could not find the function")
  ) {
    return "Delivery address cannot be saved until fulfillment is enabled on the database";
  }
  return "Could not save the delivery address";
}

export const saveOrderDeliveryAddress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => saveAddressSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing, error: loadError } = await supabaseAdmin
      .from("orders")
      .select("id, user_id, reference, status, total, subtotal")
      .eq("id", data.orderId)
      .maybeSingle();

    if (loadError) {
      console.error("[saveOrderDeliveryAddress]", loadError.message);
      throw new Error("Could not save the delivery address");
    }
    if (!existing) {
      throw new Error("Order not found");
    }
    if (existing.user_id !== context.userId) {
      throw new Error("Unauthorized");
    }

    const { data: payload, error } = await supabaseAdmin.rpc("save_order_delivery_address", {
      p_order_id: data.orderId,
      p_user_id: context.userId,
      p_recipient_name: data.recipientName,
      p_phone: data.phone,
      p_address: data.address,
      p_city: data.city,
      p_region: data.region,
      p_instructions: data.instructions ?? "",
    });

    if (error) {
      console.error("[saveOrderDeliveryAddress]", error.message);
      throw new Error(mapAddressError(error.message));
    }

    const result = payload as { order_id?: string; reference?: string; status?: string } | null;
    if (!result?.order_id || !result.reference) {
      throw new Error("Could not save the delivery address");
    }

    return {
      orderId: String(result.order_id),
      reference: String(result.reference),
      status: String(result.status ?? existing.status),
    };
  });
