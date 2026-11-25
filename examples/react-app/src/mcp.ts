/**
 * Core wiring for the harness — byte-identical in the React and Vue apps.
 *
 * The core has no HTTP client and no React/Vue: it takes the three JSON files and
 * a transport the host injects. Here the transport is a fake in-memory backend so
 * the demo measures the library's DX, not network plumbing.
 */
import { configureMcpCore } from "@zawmoelwin/mcp-view/core";
import type { ToolRequest, Transport } from "@zawmoelwin/mcp-view/core";

// ── fake backend ───────────────────────────────────────────────────────────

type Order = {
  id: number;
  status: "open" | "shipped" | "refunded";
  customer: string;
  total: number;
  currency: string;
  warehouse_id: number;
  ship_to: string;
  carrier: string;
  lines: { sku: string; qty: number; price: number }[];
};

const ORDERS: Order[] = [
  {
    id: 123,
    status: "shipped",
    customer: "Ada Ling",
    total: 84.5,
    currency: "EUR",
    warehouse_id: 7,
    ship_to: "Berlin",
    carrier: "DHL",
    lines: [
      { sku: "widget-1", qty: 2, price: 19.9 },
      { sku: "gizmo-9", qty: 1, price: 44.7 },
    ],
  },
  {
    id: 124,
    status: "open",
    customer: "Noor Haddad",
    total: 1210,
    currency: "EUR",
    warehouse_id: 7,
    ship_to: "Tunis",
    carrier: "none",
    lines: [{ sku: "widget-1", qty: 60, price: 19.9 }],
  },
  {
    id: 125,
    status: "shipped",
    customer: "Ada Ling",
    total: 19.9,
    currency: "EUR",
    warehouse_id: 3,
    ship_to: "Berlin",
    carrier: "UPS",
    lines: [{ sku: "widget-1", qty: 1, price: 19.9 }],
  },
];

const REASONS = [
  { code: "damaged", label: "Damaged on arrival" },
  { code: "wrong_item", label: "Wrong item shipped" },
  { code: "late", label: "Delivered late" },
  { code: "customer", label: "Customer changed mind" },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every request the library built, so the chat can show what the framework produced. */
export type CallRecord = Pick<ToolRequest, "tool" | "method" | "path" | "query" | "body"> & {
  idempotencyKey?: string;
};
export const callLog: CallRecord[] = [];

const transport: Transport = async (req, { signal }) => {
  callLog.push({
    tool: req.tool,
    method: req.method,
    path: req.path,
    query: req.query,
    body: req.body,
    idempotencyKey: req.idempotencyKey,
  });
  await sleep(280);
  if (signal?.aborted) throw new Error("aborted");

  const id = Number(req.input.order_id);
  if (req.method === "GET" && /^\/api\/v1\/orders\/\d+$/.test(req.path)) {
    const order = ORDERS.find((o) => o.id === id);
    if (!order) throw new Error(`404 order ${id}`);
    return order;
  }
  if (req.path === "/api/v1/orders") {
    const q = String(req.query?.q ?? "").toLowerCase();
    return ORDERS.filter(
      (o) => !q || o.customer.toLowerCase().includes(q) || o.lines.some((l) => l.sku.includes(q)),
    );
  }
  if (req.path === "/api/v1/refund-reasons") return { items: REASONS };
  if (req.path === "/api/v1/orders/rate-quote") {
    return {
      rates: [
        { carrier: "DHL Express", price: 9.4, eta_days: 1 },
        { carrier: "UPS Standard", price: 6.1, eta_days: 3 },
        { carrier: "PostNL", price: 4.3, eta_days: 5 },
      ],
    };
  }
  if (/\/refund$/.test(req.path)) {
    const order = ORDERS.find((o) => o.id === id)!;
    order.status = "refunded";
    return { refund_id: `rf-${id}`, order_id: id, amount: req.input.amount, reason: req.input.reason };
  }
  if (/\/carrier$/.test(req.path)) {
    const order = ORDERS.find((o) => o.id === id)!;
    order.carrier = String(req.input.carrier);
    return order;
  }
  throw new Error(`No fixture for ${req.method} ${req.path}`);
};

/** Resolves once the JSON files are loaded; never rejects. */
export const mcpSetup = configureMcpCore({
  tools: "/mcp-tools.json",
  views: "/mcp-views.json",
  flows: "/mcp-flows.json",
  transport,
});
