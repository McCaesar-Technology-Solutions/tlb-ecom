import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const orderInputSchema = z.object({
  userId: z.string().uuid(),
  submissionNonce: z.string().uuid(),
  institution: z.string().trim().max(200).nullable(),
  shipping: z.object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(200),
    phone: z.string().trim().min(1).max(50),
    address: z.string().trim().min(1).max(500),
    city: z.string().trim().min(1).max(120),
    notes: z.string().trim().max(2000).optional(),
  }),
  items: z
    .array(
      z.object({
        product_id: z.string().uuid(),
        quantity: z.number().int().positive(),
      }),
    )
    .min(1),
});

export const createOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => orderInputSchema.parse(data))
  .handler(async ({ data, context }) => {
    if (data.userId !== context.userId) {
      throw new Error("Unauthorized: user does not match the signed-in account");
    }

    throw new Error(
      "Direct checkout is disabled. Accept an issued quotation, then confirm the order from your account.",
    );
  });
