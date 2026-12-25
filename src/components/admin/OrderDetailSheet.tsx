import { useEffect, useState } from "react";
import { formatGHS } from "@/lib/catalog-utils";
import {
  allowedOrderTransitions,
  isOrderCancellable,
  isTerminalOrderStatus,
  staffOrderStatusLabel,
  type OrderStatus,
} from "@/lib/commerce-status";
import { orderHasCompleteDeliveryAddress } from "@/lib/delivery-address";
import { orderDetailModel } from "@/lib/admin-detail";
import type { AdminOrder } from "@/lib/queries/admin";
import { DetailFacts, DetailSection, StaffDetailSheet } from "@/components/admin/StaffDetailSheet";
import { StatusBadge, orderStatusTone } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Constants } from "@/integrations/supabase/types";

const ORDER_STATUSES = Constants.public.Enums.order_status;

export function formatStaffTimestamp(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function OrderStatusControl({
  reference,
  status,
  busy,
  onStatus,
  className,
  ariaLabel,
}: {
  reference: string;
  status: OrderStatus;
  busy: boolean;
  onStatus: (status: OrderStatus) => void;
  className?: string;
  ariaLabel?: string;
}) {
  const nextStatuses = allowedOrderTransitions(status);
  if (isTerminalOrderStatus(status)) {
    return <StatusBadge tone={orderStatusTone(status)}>{staffOrderStatusLabel(status)}</StatusBadge>;
  }
  return (
    <Select
      value={status}
      onValueChange={(value) => onStatus(value as OrderStatus)}
      disabled={busy || nextStatuses.length === 0}
    >
      <SelectTrigger
        className={className ?? "h-11 min-h-11 w-full rounded-[8px] text-xs sm:w-44"}
        aria-label={ariaLabel ?? `Order status for ${reference}`}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={status}>{staffOrderStatusLabel(status)}</SelectItem>
        {nextStatuses.map((next) => (
          <SelectItem key={next} value={next}>
            {staffOrderStatusLabel(next)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function OrderDetailSheet({
  order,
  busy,
  onOpenChange,
  onStatus,
  onCancel,
  returnFocusTo,
}: {
  order: AdminOrder | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onStatus: (status: (typeof ORDER_STATUSES)[number]) => void;
  onCancel: (reason: string) => void;
  returnFocusTo?: (() => HTMLElement | null) | undefined;
}) {
  const model = order ? orderDetailModel(order) : null;
  const cancellable = order ? isOrderCancellable(order.status) : false;
  const [cancelReason, setCancelReason] = useState("");
  const addressReady = order ? orderHasCompleteDeliveryAddress(order) : false;

  useEffect(() => {
    setCancelReason("");
  }, [order?.id]);

  return (
    <StaffDetailSheet
      open={order != null}
      onOpenChange={onOpenChange}
      returnFocusTo={returnFocusTo}
      eyebrow="Order"
      title={model?.reference ?? "Order"}
      description={
        model
          ? `Created ${formatStaffTimestamp(model.createdAt)}. Last updated ${formatStaffTimestamp(model.updatedAt)}.`
          : "Order details"
      }
      meta={
        model ? (
          <StatusBadge tone={orderStatusTone(model.status)}>{staffOrderStatusLabel(model.status)}</StatusBadge>
        ) : null
      }
      footer={
        model && order ? (
          <div className="flex flex-col gap-3">
            {!addressReady && order.status === "pending" ? (
              <p className="text-sm text-[#55515f]">
                A complete delivery address is required before this order can be confirmed or prepared.
              </p>
            ) : null}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <OrderStatusControl
                reference={model.reference}
                status={order.status}
                busy={busy}
                onStatus={onStatus}
              />
            </div>
            {cancellable ? (
              <div className="space-y-2">
                <Label htmlFor={`cancel-reason-${order.id}`}>Cancellation reason</Label>
                <Textarea
                  id={`cancel-reason-${order.id}`}
                  value={cancelReason}
                  maxLength={500}
                  onChange={(event) => setCancelReason(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 min-h-11 rounded-[8px]"
                  disabled={busy || cancelReason.trim().length < 3}
                  onClick={() => onCancel(cancelReason.trim())}
                >
                  Cancel order
                </Button>
              </div>
            ) : null}
          </div>
        ) : null
      }
    >
      {model ? (
        <>
          <DetailSection title="Customer">
            <DetailFacts rows={model.customer} empty="No contact details were stored with this order." />
          </DetailSection>
          <DetailSection title="Delivery">
            <DetailFacts rows={model.delivery} empty="No delivery details were stored with this order." />
          </DetailSection>
          <DetailSection title="Items">
            {model.items.length === 0 ? (
              <p className="text-sm text-[#55515f]">No products were stored on this order.</p>
            ) : (
              <ul className="divide-y divide-[#e4e1ea] border-y border-[#e4e1ea]">
                {model.items.map((item) => (
                  <li key={item.id} className="py-3">
                    <p className="text-sm font-semibold break-words text-[#18161d]">{item.productName}</p>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                      <div>
                        <dt className="text-xs text-[#55515f]">Quantity</dt>
                        <dd className="mt-0.5 text-sm font-medium tabular-nums">{item.quantity}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-[#55515f]">Unit price</dt>
                        <dd className="mt-0.5 text-sm font-medium tabular-nums">{formatGHS(item.unitPrice)}</dd>
                      </div>
                      <div className="col-span-2 sm:col-span-1">
                        <dt className="text-xs text-[#55515f]">Line total</dt>
                        <dd className="mt-0.5 text-sm font-medium tabular-nums">{formatGHS(item.lineTotal)}</dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
            )}
          </DetailSection>
          {model.cancellationReason ? (
            <DetailSection title="Cancellation">
              <DetailFacts
                empty="No cancellation details were stored."
                rows={[
                  { label: "Reason", value: model.cancellationReason },
                  ...(model.cancelledAt
                    ? [{ label: "Cancelled at", value: formatStaffTimestamp(model.cancelledAt) }]
                    : []),
                ]}
              />
            </DetailSection>
          ) : null}
          {model.timeline.length > 0 ? (
            <DetailSection title="Timeline">
              <ol className="space-y-2">
                {model.timeline.map((event) => (
                  <li key={event.id} className="text-sm text-[#55515f]">
                    <span className="font-medium text-[#18161d]">{event.label}</span>
                    <span className="mt-0.5 block text-xs">
                      {formatStaffTimestamp(event.at)}
                      {event.note ? ` · ${event.note}` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            </DetailSection>
          ) : null}
          <DetailSection title="Summary">
            <dl className="space-y-2 border-y border-[#e4e1ea] py-3">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-sm text-[#55515f]">Subtotal</dt>
                <dd className="text-sm font-medium tabular-nums">{formatGHS(model.subtotal)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-sm font-semibold text-[#18161d]">Total</dt>
                <dd className="text-base font-semibold text-[#523784] tabular-nums">{formatGHS(model.total)}</dd>
              </div>
              {model.paymentReference ? (
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-sm text-[#55515f]">Payment reference</dt>
                  <dd className="min-w-0 text-right text-sm break-words">{model.paymentReference}</dd>
                </div>
              ) : null}
            </dl>
          </DetailSection>
        </>
      ) : null}
    </StaffDetailSheet>
  );
}
