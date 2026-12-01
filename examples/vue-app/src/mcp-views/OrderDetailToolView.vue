<script setup lang="ts">
import { computed } from "vue";
import type { ToolViewProps } from "@zawmoelwin/mcp-view/vue";

// Registered by filename: mcp-views.json names this "OrderDetailToolView" (for orders and refunds).
const props = defineProps<ToolViewProps>();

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

const refund = computed(() =>
  props.result && typeof props.result === "object" && "refund_id" in props.result ? (props.result as Refund) : null);
const order = computed(() => props.result as Order);
const money = (value: unknown) => (typeof value === "number" ? value.toFixed(2) : String(value ?? "—"));
</script>

<template>
  <article v-if="refund" class="card order">
    <header>
      <b>Refund {{ refund.refund_id }}</b>
      <span class="badge refunded">refunded</span>
    </header>
    <dl>
      <div>
        <dt>Order</dt>
        <dd>{{ refund.order_id }}</dd>
      </div>
      <div>
        <dt>Amount</dt>
        <dd>{{ money(refund.amount) }}</dd>
      </div>
      <div>
        <dt>Reason</dt>
        <dd>{{ refund.reason ?? "—" }}</dd>
      </div>
    </dl>
    <p class="ok">Refunded {{ money(refund.amount) }} on order {{ refund.order_id }}.</p>
    <footer class="muted">via {{ toolName }}</footer>
  </article>
  <article v-else class="card order">
    <header>
      <b>Order {{ order.id }}</b>
      <span class="badge" :class="order.status">{{ order.status }}</span>
    </header>
    <dl>
      <div>
        <dt>Customer</dt>
        <dd>{{ order.customer }}</dd>
      </div>
      <div>
        <dt>Total</dt>
        <dd>{{ money(order.total) }} {{ order.currency }}</dd>
      </div>
      <div>
        <dt>Carrier</dt>
        <dd>{{ order.carrier }}</dd>
      </div>
    </dl>
    <ul class="lines">
      <li v-for="line in order.lines ?? []" :key="line.sku">
        {{ line.qty }} × {{ line.sku }} <em>{{ money(line.price) }}</em>
      </li>
    </ul>
    <footer class="muted">via {{ toolName }}</footer>
  </article>
</template>
