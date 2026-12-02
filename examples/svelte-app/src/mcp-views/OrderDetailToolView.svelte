<!-- Registered by file name: mcp-views.json names this "OrderDetailToolView" (orders and refunds). -->
<script lang="ts">
  import type { ToolViewProps } from "../mcp/registry";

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

  let { toolName, result }: ToolViewProps = $props();
  const money = (value: unknown) => (typeof value === "number" ? value.toFixed(2) : String(value ?? "—"));
  const refund = $derived(result && typeof result === "object" && "refund_id" in result ? (result as Refund) : null);
  const order = $derived(result as Order);
</script>

{#if refund}
  <article class="card order">
    <header><b>Refund {refund.refund_id}</b> <span class="badge refunded">refunded</span></header>
    <dl>
      <div><dt>Order</dt><dd>{refund.order_id}</dd></div>
      <div><dt>Amount</dt><dd>{money(refund.amount)}</dd></div>
      <div><dt>Reason</dt><dd>{refund.reason ?? "—"}</dd></div>
    </dl>
    <p class="ok">Refunded {money(refund.amount)} on order {refund.order_id}.</p>
    <footer class="muted">via {toolName}</footer>
  </article>
{:else}
  <article class="card order">
    <header><b>Order {order.id}</b> <span class="badge {order.status}">{order.status}</span></header>
    <dl>
      <div><dt>Customer</dt><dd>{order.customer}</dd></div>
      <div><dt>Total</dt><dd>{money(order.total)} {order.currency}</dd></div>
      <div><dt>Carrier</dt><dd>{order.carrier}</dd></div>
    </dl>
    <ul class="lines">
      {#each order.lines ?? [] as line (line.sku)}
        <li>{line.qty} × {line.sku} <em>{money(line.price)}</em></li>
      {/each}
    </ul>
    <footer class="muted">via {toolName}</footer>
  </article>
{/if}
