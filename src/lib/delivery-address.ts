import { z } from "zod";

export const GHANA_REGIONS = [
  "Ahafo",
  "Ashanti",
  "Bono",
  "Bono East",
  "Central",
  "Eastern",
  "Greater Accra",
  "North East",
  "Northern",
  "Oti",
  "Savannah",
  "Upper East",
  "Upper West",
  "Volta",
  "Western",
  "Western North",
] as const;

export type DeliveryAddressInput = {
  recipientName: string;
  phone: string;
  address: string;
  city: string;
  region: string;
  instructions?: string;
};

export type DeliveryAddress = {
  recipientName: string;
  phone: string;
  address: string;
  city: string;
  region: string;
  instructions: string | null;
};

const phonePattern = /^[+0-9][0-9\s()-]{6,39}$/;

export const deliveryAddressSchema = z.object({
  recipientName: z.string().trim().min(1, "Enter the recipient name").max(200),
  phone: z
    .string()
    .trim()
    .min(7, "Enter a phone number")
    .max(40)
    .regex(phonePattern, "Enter a valid phone number"),
  address: z.string().trim().min(5, "Enter the delivery address").max(500),
  city: z.string().trim().min(1, "Enter the city or town").max(120),
  region: z.string().trim().min(1, "Enter the region").max(80),
  instructions: z.string().trim().max(500).optional().or(z.literal("")),
});

export function normalizeDeliveryAddress(
  input: DeliveryAddressInput,
): DeliveryAddress | { error: string } {
  const parsed = deliveryAddressSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the delivery address" };
  }
  const instructions = parsed.data.instructions?.trim() ?? "";
  return {
    recipientName: parsed.data.recipientName,
    phone: parsed.data.phone,
    address: parsed.data.address,
    city: parsed.data.city,
    region: parsed.data.region,
    instructions: instructions.length ? instructions : null,
  };
}

export function orderHasCompleteDeliveryAddress(order: {
  shipping_name?: string | null;
  shipping_phone?: string | null;
  shipping_address?: string | null;
  shipping_city?: string | null;
  shipping_region?: string | null;
}): boolean {
  return Boolean(
    order.shipping_name?.trim() &&
      order.shipping_phone?.trim() &&
      order.shipping_address?.trim() &&
      order.shipping_city?.trim() &&
      order.shipping_region?.trim(),
  );
}

export function canCustomerEditDeliveryAddress(status: string): boolean {
  return status === "pending" || status === "paid";
}
