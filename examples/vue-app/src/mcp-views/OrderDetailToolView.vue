<script setup lang="ts">
import type { ToolViewProps } from "@zawmoelwin/mcp-view/vue";

// Registered by filename: mcp-views.json names this "OrderDetailToolView".
const { toolName, result } = defineProps<ToolViewProps>();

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
</script>

<template>
  <article class="card order">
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
        <dd>{{ order.total.toFixed(2) }} {{ order.currency }}</dd>
      </div>
      <div>
        <dt>Carrier</dt>
        <dd>{{ order.carrier }}</dd>
      </div>
    </dl>
    <ul class="lines">
      <li v-for="line in order.lines" :key="line.sku">
        {{ line.qty }} × {{ line.sku }} <em>{{ line.price.toFixed(2) }}</em>
      </li>
    </ul>
    <p v-if="refund" class="ok">Refunded {{ refund.amount }} — {{ refund.reason }}</p>
    <footer class="muted">via {{ toolName }}</footer>
  </article>
</template>
