import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  fulfillmentEventLabel,
  ORDER_PROGRESS_STEPS,
  orderProgressIndex,
  orderStatusExplanation,
  orderStatusLabel,
} from "@/lib/account-display";
import { formatGHS } from "@/lib/catalog-utils";
import {
  canCustomerEditDeliveryAddress,
  GHANA_REGIONS,
  normalizeDeliveryAddress,
  orderHasCompleteDeliveryAddress,
} from "@/lib/delivery-address";
import { saveOrderDeliveryAddress } from "@/lib/order-fulfillment";
import type { AccountOrder } from "@/lib/queries/account";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export function AccountOrderCard({
  order,
  highlighted = false,
  forceOpen = false,
  defaultRecipientName,
  defaultPhone,
}: {
  order: AccountOrder;
  highlighted?: boolean;
  forceOpen?: boolean;
  defaultRecipientName?: string | null | undefined;
  defaultPhone?: string | null | undefined;
}) {
  const articleRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(Boolean(highlighted || forceOpen));
  const shippingBits = [
    order.shipping_name,
    order.shipping_address,
    order.shipping_city,
    order.shipping_region,
  ].filter(Boolean);
  const status = orderStatusLabel(order.status);
  const explanation = orderStatusExplanation(order.status);
  const progress = orderProgressIndex(order.status);
  const completeAddress = orderHasCompleteDeliveryAddress(order);
  const canEditAddress = canCustomerEditDeliveryAddress(order.status);

  useEffect(() => {
    if (highlighted || forceOpen) setOpen(true);
  }, [highlighted, forceOpen]);

  useEffect(() => {
    if (!highlighted || !articleRef.current) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    articleRef.current.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [highlighted]);

  const body = (
    <div className="space-y-4 text-sm">
      {order.institution ? <p className="text-muted-foreground">Institution: {order.institution}</p> : null}

      {order.status !== "cancelled" && order.status !== "payment_failed" ? (
        <ol className="grid gap-2 sm:grid-cols-5" aria-label="Delivery progress">
          {ORDER_PROGRESS_STEPS.map((step, index) => {
            const reached = progress >= index;
            return (
              <li
                key={step.status}
                className={cn(
                  "rounded-md border px-2 py-2 text-xs",
                  reached ? "border-primary bg-primary-soft text-primary" : "border-border text-muted-foreground",
                )}
              >
                {step.label}
              </li>
            );
          })}
        </ol>
      ) : null}

      {shippingBits.length ? (
        <p>
          <span className="font-medium">Delivery address</span>
          <span className="mt-1 block text-muted-foreground">{shippingBits.join(", ")}</span>
          {order.shipping_phone ? (
            <span className="block text-muted-foreground">{order.shipping_phone}</span>
          ) : null}
          {order.shipping_email ? (
            <span className="block text-muted-foreground">{order.shipping_email}</span>
          ) : null}
          {order.shipping_instructions ? (
            <span className="mt-1 block text-muted-foreground">{order.shipping_instructions}</span>
          ) : null}
        </p>
      ) : (
        <p className="text-muted-foreground">No delivery address has been submitted yet.</p>
      )}

      {canEditAddress ? (
        <DeliveryAddressForm
          order={order}
          completeAddress={completeAddress}
          defaultRecipientName={defaultRecipientName}
          defaultPhone={defaultPhone}
        />
      ) : null}

      {order.order_items.length > 0 ? (
        <ul className="space-y-1 text-sm text-muted-foreground">
          {order.order_items.map((item) => (
            <li key={item.id}>
              {item.quantity} × {item.product_name} · {formatGHS(Number(item.unit_price))} ·{" "}
              {formatGHS(Number(item.line_total))}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No line items on this order.</p>
      )}
      <p className="font-display text-sm font-bold text-primary">
        Order total {formatGHS(Number(order.total))}
      </p>
      {order.cancellation_reason ? (
        <p className="text-sm text-muted-foreground">Cancellation reason: {order.cancellation_reason}</p>
      ) : null}

      {order.fulfillment_events.length > 0 ? (
        <div>
          <p className="font-medium">Timeline</p>
          <ol className="mt-2 space-y-2">
            {order.fulfillment_events.map((event) => (
              <li key={event.id} className="text-muted-foreground">
                <span className="text-foreground">
                  {fulfillmentEventLabel(event.event_kind, event.to_status)}
                </span>
                <span className="block text-xs">
                  {new Date(event.created_at).toLocaleString("en-GB")}
                  {event.note ? ` · ${event.note}` : ""}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );

  return (
    <article
      ref={articleRef}
      id={`order-${order.reference}`}
      aria-current={highlighted ? "true" : undefined}
      className={cn("rounded-card p-4", highlighted ? "border-l-4 border-l-primary bg-muted/40" : "")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-bold">{order.reference}</h3>
          <p className="text-xs text-muted-foreground">
            {new Date(order.created_at).toLocaleDateString("en-GB")} · {order.order_items.length}{" "}
            {order.order_items.length === 1 ? "line item" : "line items"}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Badge variant="secondary">{status}</Badge>
          <span className="font-display text-sm font-bold text-primary">{formatGHS(Number(order.total))}</span>
        </div>
      </div>
      {highlighted ? (
        <p className="mt-2 text-xs font-medium text-foreground">Currently viewing this order</p>
      ) : null}
      {explanation && !completeAddress ? (
        <p className="mt-2 text-xs text-muted-foreground">{explanation}</p>
      ) : explanation && order.status === "payment_failed" ? (
        <p className="mt-2 text-xs text-muted-foreground">{explanation}</p>
      ) : null}
      {forceOpen ? (
        <div className="mt-3">{body}</div>
      ) : (
        <details
          className="mt-3"
          open={open}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-primary">
            Order details
          </summary>
          <div className="mt-3">{body}</div>
        </details>
      )}
    </article>
  );
}

function DeliveryAddressForm({
  order,
  completeAddress,
  defaultRecipientName,
  defaultPhone,
}: {
  order: AccountOrder;
  completeAddress: boolean;
  defaultRecipientName?: string | null | undefined;
  defaultPhone?: string | null | undefined;
}) {
  const queryClient = useQueryClient();
  const [recipientName, setRecipientName] = useState(order.shipping_name ?? defaultRecipientName ?? "");
  const [phone, setPhone] = useState(order.shipping_phone ?? defaultPhone ?? "");
  const [address, setAddress] = useState(order.shipping_address ?? "");
  const [city, setCity] = useState(order.shipping_city ?? "");
  const [region, setRegion] = useState(order.shipping_region ?? "");
  const [instructions, setInstructions] = useState(order.shipping_instructions ?? "");
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setRecipientName(order.shipping_name ?? defaultRecipientName ?? "");
    setPhone(order.shipping_phone ?? defaultPhone ?? "");
    setAddress(order.shipping_address ?? "");
    setCity(order.shipping_city ?? "");
    setRegion(order.shipping_region ?? "");
    setInstructions(order.shipping_instructions ?? "");
    setReviewing(false);
  }, [order, defaultRecipientName, defaultPhone]);

  const draft = {
    recipientName,
    phone,
    address,
    city,
    region,
    instructions,
  };

  const review = (event: FormEvent) => {
    event.preventDefault();
    const next = normalizeDeliveryAddress(draft);
    if ("error" in next) {
      setFormError(next.error);
      return;
    }
    setFormError(null);
    setReviewing(true);
  };

  const submit = async () => {
    const next = normalizeDeliveryAddress(draft);
    if ("error" in next) {
      setFormError(next.error);
      setReviewing(false);
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await saveOrderDeliveryAddress({
        data: {
          orderId: order.id,
          recipientName: next.recipientName,
          phone: next.phone,
          address: next.address,
          city: next.city,
          region: next.region,
          instructions: next.instructions ?? "",
        },
      });
      await queryClient.invalidateQueries({ queryKey: ["account-orders"] });
      toast.success("Delivery address saved");
      setReviewing(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save the delivery address";
      setFormError(message);
      toast.error("Could not save the delivery address", { description: message });
    } finally {
      setBusy(false);
    }
  };

  if (reviewing) {
    const next = normalizeDeliveryAddress(draft);
    if ("error" in next) return null;
    return (
      <div className="rounded-md border border-border p-3">
        <p className="font-medium">Review delivery address</p>
        <dl className="mt-2 space-y-1 text-muted-foreground">
          <div>Recipient: {next.recipientName}</div>
          <div>Phone: {next.phone}</div>
          <div>Address: {next.address}</div>
          <div>
            {next.city}, {next.region}
          </div>
          {next.instructions ? <div>Instructions: {next.instructions}</div> : null}
        </dl>
        {formError ? (
          <p className="mt-2 text-sm text-destructive" role="alert">
            {formError}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => setReviewing(false)}>
            Edit
          </Button>
          <Button type="button" disabled={busy} onClick={() => void submit()}>
            {busy ? "Saving…" : "Submit address"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={review} noValidate className="rounded-md border border-border p-3">
      <p className="font-medium">{completeAddress ? "Update delivery address" : "Add delivery address"}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        TLB uses this address to confirm and deliver the accepted quotation. Prices stay as quoted.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`recipient-${order.id}`}>Recipient name</Label>
          <Input
            id={`recipient-${order.id}`}
            value={recipientName}
            maxLength={200}
            autoComplete="name"
            className="mt-1.5"
            onChange={(event) => setRecipientName(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor={`phone-${order.id}`}>Phone number</Label>
          <Input
            id={`phone-${order.id}`}
            value={phone}
            maxLength={40}
            autoComplete="tel"
            className="mt-1.5"
            onChange={(event) => setPhone(event.target.value)}
          />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor={`address-${order.id}`}>Address</Label>
          <Input
            id={`address-${order.id}`}
            value={address}
            maxLength={500}
            autoComplete="street-address"
            className="mt-1.5"
            onChange={(event) => setAddress(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor={`city-${order.id}`}>City / town</Label>
          <Input
            id={`city-${order.id}`}
            value={city}
            maxLength={120}
            autoComplete="address-level2"
            className="mt-1.5"
            onChange={(event) => setCity(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor={`region-${order.id}`}>Region</Label>
          <Input
            id={`region-${order.id}`}
            value={region}
            maxLength={80}
            list={`regions-${order.id}`}
            className="mt-1.5"
            onChange={(event) => setRegion(event.target.value)}
          />
          <datalist id={`regions-${order.id}`}>
            {GHANA_REGIONS.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor={`instructions-${order.id}`}>Delivery instructions</Label>
          <Textarea
            id={`instructions-${order.id}`}
            value={instructions}
            maxLength={500}
            className="mt-1.5"
            onChange={(event) => setInstructions(event.target.value)}
          />
        </div>
      </div>
      {formError ? (
        <p className="mt-2 text-sm text-destructive" role="alert">
          {formError}
        </p>
      ) : null}
      <Button type="submit" className="mt-3">
        Review address
      </Button>
    </form>
  );
}
