import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import { quoteLineEstimate, quoteQuotedTotal } from "@/lib/account-display";
import { formatGHS } from "@/lib/catalog-utils";
import { GHANA_REGIONS } from "@/lib/delivery-address";
import { fetchOwnedQuoteById, useAccountProfile } from "@/lib/queries/account";
import { confirmAcceptedQuoteOrder } from "@/lib/quotes";
import { clearSubmissionNonce, getOrCreateSubmissionNonce } from "@/lib/commerce-nonce";
import { privatePageHead } from "@/lib/seo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export const Route = createFileRoute("/_authenticated/account/quotes/$quoteId/order")({
  head: () =>
    privatePageHead(
      "Confirm order — TLB Enterprise",
      "Review an accepted quotation and confirm the laboratory supply order.",
    ),
  component: ConfirmQuoteOrderPage,
});

function ConfirmQuoteOrderPage() {
  const { quoteId } = Route.useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const profile = useAccountProfile(user?.id);
  const quoteQuery = useQuery({
    queryKey: ["account-quote", user?.id, quoteId],
    enabled: Boolean(user?.id),
    queryFn: () => fetchOwnedQuoteById(quoteId, user!.id),
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ orderReference: string } | null>(null);

  const quote = quoteQuery.data;
  const quotedTotal = quote ? quoteQuotedTotal(quote.quote_items) : null;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!quote || busy) return;
    setBusy(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    try {
      const result = await confirmAcceptedQuoteOrder({
        data: {
          quoteId: quote.id,
          submissionNonce: getOrCreateSubmissionNonce("quote_order"),
          shipping: {
            name: String(form.get("name") ?? ""),
            email: String(form.get("email") ?? ""),
            phone: String(form.get("phone") ?? ""),
            address: String(form.get("address") ?? ""),
            city: String(form.get("city") ?? ""),
            region: String(form.get("region") ?? ""),
            instructions: String(form.get("instructions") ?? ""),
          },
        },
      });
      clearSubmissionNonce("quote_order");
      setCreated({ orderReference: result.orderReference });
      toast.success(`Order ${result.orderReference} created`, {
        description: "Fulfillment is pending TLB confirmation.",
      });
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "Could not confirm this order";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  if (quoteQuery.isLoading) {
    return (
      <div className="container-page py-10">
        <p className="text-sm text-muted-foreground">Loading accepted quotation…</p>
      </div>
    );
  }

  if (quoteQuery.isError || !quote) {
    return (
      <div className="container-page py-10">
        <h1 className="text-3xl font-bold tracking-tight">Quotation not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This quotation is not available on your account.
        </p>
        <Button asChild className="mt-6 min-h-11">
          <Link to="/account" search={{ tab: "quotes" }}>
            Back to quotations
          </Link>
        </Button>
      </div>
    );
  }

  if (created || quote.linked_order_reference) {
    const orderReference = created?.orderReference ?? quote.linked_order_reference!;
    return (
      <div className="container-page py-10">
        <h1 className="text-3xl font-bold tracking-tight">Order {orderReference}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This order is linked to quotation {quote.reference}. Fulfillment is pending TLB confirmation.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Button asChild className="min-h-11">
            <Link to="/account" search={{ tab: "orders", ref: orderReference }}>
              Track order
            </Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link to="/account" search={{ tab: "quotes", ref: quote.reference }}>
              View quotation
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  if (quote.status !== "accepted") {
    return (
      <div className="container-page py-10">
        <h1 className="text-3xl font-bold tracking-tight">Accept the quotation first</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Quotation {quote.reference} must be accepted before you can confirm an order.
        </p>
        <Button asChild className="mt-6 min-h-11">
          <Link to="/account" search={{ tab: "quotes", ref: quote.reference }}>
            Review quotation
          </Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="container-page min-w-0 py-10">
      <p className="text-sm text-muted-foreground">
        <Link to="/account" search={{ tab: "quotes", ref: quote.reference }} className="text-primary hover:underline">
          Quotations
        </Link>
        <span aria-hidden="true"> / </span>
        Confirm order
      </p>
      <h1 className="mt-3 text-3xl font-bold tracking-tight">Review and confirm order</h1>
      <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
        You are confirming the accepted quotation {quote.reference}. Prices and quantities come from the
        issued quotation. This does not take payment. Fulfillment starts after TLB confirms the order.
      </p>

      <section className="mt-8 rounded-card border p-4">
        <h2 className="font-display text-base font-bold">Accepted quotation {quote.reference}</h2>
        <ul className="mt-4 space-y-2 text-sm">
          {quote.quote_items.map((item) => {
            const line = quoteLineEstimate(item.quantity, item.quoted_price);
            return (
              <li key={item.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {item.quantity} × {item.product_name}
                </span>
                <span className="text-muted-foreground">
                  {item.quoted_price == null
                    ? "Price not available"
                    : `${formatGHS(Number(item.quoted_price))} unit`}
                  {line != null ? ` · ${formatGHS(line)}` : ""}
                </span>
              </li>
            );
          })}
        </ul>
        {quotedTotal != null ? (
          <p className="mt-4 font-display text-sm font-bold text-primary">
            Quoted total {formatGHS(quotedTotal)}
          </p>
        ) : (
          <p className="mt-4 text-sm text-destructive">Quoted pricing is incomplete on this quotation.</p>
        )}
      </section>

      <form className="mt-8 max-w-xl space-y-4" onSubmit={(event) => void submit(event)}>
        <h2 className="font-display text-base font-bold">Delivery details</h2>
        <p className="text-sm text-muted-foreground">
          Region is required so TLB can confirm and prepare the order. Delivery charges are arranged
          separately.
        </p>
        <div className="space-y-2">
          <Label htmlFor="confirm-name">Recipient name</Label>
          <Input
            id="confirm-name"
            name="name"
            required
            defaultValue={quote.contact_name ?? profile.data?.full_name ?? ""}
            className="min-h-11"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm-email">Email</Label>
          <Input
            id="confirm-email"
            name="email"
            type="email"
            required
            defaultValue={quote.contact_email ?? user?.email ?? ""}
            className="min-h-11"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm-phone">Phone</Label>
          <Input
            id="confirm-phone"
            name="phone"
            required
            defaultValue={quote.contact_phone ?? profile.data?.phone ?? ""}
            className="min-h-11"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm-address">Delivery address</Label>
          <Textarea id="confirm-address" name="address" required minLength={5} className="min-h-24" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm-city">City / town</Label>
          <Input id="confirm-city" name="city" required className="min-h-11" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm-region">Region</Label>
          <select
            id="confirm-region"
            name="region"
            required
            className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm"
            defaultValue=""
          >
            <option value="" disabled>
              Select region
            </option>
            {GHANA_REGIONS.map((region) => (
              <option key={region} value={region}>
                {region}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm-instructions">Delivery instructions (optional)</Label>
          <Textarea id="confirm-instructions" name="instructions" className="min-h-20" />
        </div>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error} The accepted quotation is unchanged. You can retry or contact TLB.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-h-11" disabled={busy || quotedTotal == null}>
            {busy ? "Confirming order…" : "Confirm order"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => navigate({ to: "/account", search: { tab: "quotes", ref: quote.reference } })}
          >
            Back to quotation
          </Button>
          <Button asChild variant="ghost" className="min-h-11">
            <Link to="/contact">Contact TLB</Link>
          </Button>
        </div>
      </form>
    </div>
  );
}
