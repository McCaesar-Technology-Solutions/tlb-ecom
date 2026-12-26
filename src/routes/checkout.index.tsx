import { createFileRoute, Link } from "@tanstack/react-router";
import { privatePageHead } from "@/lib/seo";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/checkout/")({
  head: () =>
    privatePageHead(
      "Checkout — TLB Enterprise",
      "Orders are confirmed from an accepted quotation. Direct checkout is not available.",
    ),
  component: Checkout,
});

function Checkout() {
  return (
    <div className="container-page py-16">
      <h1 className="text-3xl font-bold tracking-tight">Checkout</h1>
      <p className="mt-3 max-w-2xl text-sm text-muted-foreground">
        Direct checkout is closed. Request a quotation, accept the issued prices, then confirm the order
        from your account. Acceptance alone does not create an order.
      </p>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button asChild className="min-h-11">
          <Link to="/quote">Request a quote</Link>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <Link to="/account" search={{ tab: "quotes" }}>
            View quotations
          </Link>
        </Button>
        <Button asChild variant="ghost" className="min-h-11">
          <Link to="/cart">Return to cart</Link>
        </Button>
      </div>
    </div>
  );
}
