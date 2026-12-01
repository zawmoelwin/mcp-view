import type { ToolViewProps } from "@zawmoelwin/mcp-view/react";

type Order = {
  id: number;
  status: string;
  customer: string;
  total: number;
  currency: string;
  carrier: string;
  lines: { sku: string; qty: number; price: number }[];
};
/** What create_order_refund returns: a receipt, not the order. */
type Refund = { refund_id: string; order_id: number; amount?: number; reason?: string };

const money = (value: unknown) => (typeof value === "number" ? value.toFixed(2) : String(value ?? "—"));

/** Registered by filename: mcp-views.json names this "OrderDetailToolView" (for orders and refunds). */
export default function OrderDetailToolView({ toolName, result }: ToolViewProps) {
  if (result && typeof result === "object" && "refund_id" in result) {
    const refund = result as Refund;
    return (
      <article className="card order">
        <header>
          <b>Refund {refund.refund_id}</b>
          <span className="badge refunded">refunded</span>
        </header>
        <dl>
          <div>
            <dt>Order</dt>
            <dd>{refund.order_id}</dd>
          </div>
          <div>
            <dt>Amount</dt>
            <dd>{money(refund.amount)}</dd>
          </div>
          <div>
            <dt>Reason</dt>
            <dd>{refund.reason ?? "—"}</dd>
          </div>
        </dl>
        <p className="ok">Refunded {money(refund.amount)} on order {refund.order_id}.</p>
        <footer className="muted">via {toolName}</footer>
      </article>
    );
  }

  const order = result as Order;
  return (
    <article className="card order">
      <header>
        <b>Order {order.id}</b>
        <span className={`badge ${order.status}`}>{order.status}</span>
      </header>
      <dl>
        <div>
          <dt>Customer</dt>
          <dd>{order.customer}</dd>
        </div>
        <div>
          <dt>Total</dt>
          <dd>
            {money(order.total)} {order.currency}
          </dd>
        </div>
        <div>
          <dt>Carrier</dt>
          <dd>{order.carrier}</dd>
        </div>
      </dl>
      <ul className="lines">
        {(order.lines ?? []).map((l) => (
          <li key={l.sku}>
            {l.qty} × {l.sku} <em>{money(l.price)}</em>
          </li>
        ))}
      </ul>
      <footer className="muted">via {toolName}</footer>
    </article>
  );
}
