import type { ToolViewProps } from "@zawmoelwin/mcp-view/react";

/** Registered by filename: mcp-views.json names this "OrderDetailToolView". */
export default function OrderDetailToolView({ toolName, result }: ToolViewProps) {
  const order = result as {
    id: number;
    status: string;
    customer: string;
    total: number;
    currency: string;
    carrier: string;
    lines: { sku: string; qty: number; price: number }[];
  };
  const refund = "refund_id" in order ? (result as { amount: number; reason: string }) : null;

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
            {order.total.toFixed(2)} {order.currency}
          </dd>
        </div>
        <div>
          <dt>Carrier</dt>
          <dd>{order.carrier}</dd>
        </div>
      </dl>
      <ul className="lines">
        {order.lines.map((l) => (
          <li key={l.sku}>
            {l.qty} × {l.sku} <em>{l.price.toFixed(2)}</em>
          </li>
        ))}
      </ul>
      {refund && (
        <p className="ok">
          Refunded {refund.amount} — {refund.reason}
        </p>
      )}
      <footer className="muted">via {toolName}</footer>
    </article>
  );
}
