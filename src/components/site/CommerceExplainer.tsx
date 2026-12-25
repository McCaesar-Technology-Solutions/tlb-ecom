export function CommerceExplainer({ className }: { className?: string }) {
  return (
    <p className={className}>
      <span className="font-semibold text-foreground">Order</span>
      {" — place an order from your cart. "}
      <span className="font-semibold text-foreground">Quote</span>
      {" — request pricing for items or quantities that need a quotation."}
    </p>
  );
}
