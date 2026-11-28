/**
 * The fake backend both apps and scripts/drive.mjs run against: in-memory data and a
 * transport that answers the requests the library builds. In a real app, `transport`
 * is a thin wrapper over your HTTP client (see the root README, "Setup").
 */
import type { ToolRequest, Transport } from "@zawmoelwin/mcp-view/core";

type Order = {
  id: number;
  customer_id: number;
  status: "open" | "shipped" | "refunded";
  customer: string;
  total: number;
  currency: string;
  warehouse_id: number;
  ship_to: string;
  carrier: string;
  lines: { sku: string; qty: number; price: number }[];
};

const BUSINESSES = ["Acme Retail", "Bolt Bikes", "Cedar Books", "Dune Coffee", "Echo Audio", "Fjord Outdoor", "Gale Garden"]
  .map((name, i) => ({ id: i + 1, name }));

const CUSTOMERS = [
  [1, "Ada Ling", "active", "2024-03-02"], [1, "Noor Haddad", "active", "2025-01-15"], [1, "Kofi Mensah", "paused", "2023-11-20"],
  [1, "Lena Vogel", "active", "2025-06-01"], [1, "Ravi Iyer", "active", "2026-02-10"], [1, "Sofia Reyes", "paused", "2024-08-30"],
  [1, "Tom Becker", "active", "2026-05-05"], [2, "Mia Rossi", "active", "2025-09-12"], [2, "Jon Park", "active", "2026-01-03"],
  [3, "Eve Adams", "active", "2024-04-18"],
].map(([business_id, name, status, joined], i) => ({
  id: i + 1, business_id, name, status, joined,
  email: `${String(name).split(" ")[0].toLowerCase()}@example.com`,
}));

const ORDERS: Order[] = [
  { id: 123, customer_id: 1, status: "shipped", customer: "Ada Ling", total: 84.5, currency: "EUR", warehouse_id: 7, ship_to: "Berlin", carrier: "DHL",
    lines: [{ sku: "widget-1", qty: 2, price: 19.9 }, { sku: "gizmo-9", qty: 1, price: 44.7 }] },
  { id: 124, customer_id: 2, status: "open", customer: "Noor Haddad", total: 1210, currency: "EUR", warehouse_id: 7, ship_to: "Tunis", carrier: "none",
    lines: [{ sku: "widget-1", qty: 60, price: 19.9 }] },
  { id: 125, customer_id: 1, status: "shipped", customer: "Ada Ling", total: 19.9, currency: "EUR", warehouse_id: 3, ship_to: "Berlin", carrier: "UPS",
    lines: [{ sku: "widget-1", qty: 1, price: 19.9 }] },
  { id: 126, customer_id: 1, status: "open", customer: "Ada Ling", total: 59.7, currency: "EUR", warehouse_id: 3, ship_to: "Berlin", carrier: "none",
    lines: [{ sku: "gizmo-9", qty: 1, price: 59.7 }] },
];

const REASONS = [
  { code: "damaged", label: "Damaged on arrival" },
  { code: "wrong_item", label: "Wrong item shipped" },
  { code: "late", label: "Delivered late" },
  { code: "customer", label: "Customer changed mind" },
];

/** Every request the library built, so the UI can show what the framework produced. */
export type CallRecord = Pick<ToolRequest, "tool" | "method" | "path" | "query" | "body"> & { idempotencyKey?: string };
export const callLog: CallRecord[] = [];
const listeners = new Set<() => void>();
/** Called after each request is logged; returns an unsubscribe function. */
export function onCall(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The page of `rows` that `page`/`per_page` ask for (1-based, default 5 per page). */
function paged<T>(rows: T[], query: Record<string, unknown>): T[] {
  const size = Number(query.per_page ?? 5);
  const page = Number(query.page ?? 1);
  return rows.slice((page - 1) * size, page * size);
}
const matches = (text: string, query: Record<string, unknown>) =>
  !query.q || text.toLowerCase().includes(String(query.q).toLowerCase());

export function createTransport({ delay = 0 } = {}): Transport {
  return async (req, { signal }) => {
    callLog.push({ tool: req.tool, method: req.method, path: req.path, query: req.query, body: req.body, idempotencyKey: req.idempotencyKey });
    listeners.forEach((listener) => listener());
    if (delay) await sleep(delay);
    if (signal?.aborted) throw new Error("aborted");
    const q = req.query ?? {};
    const id = Number(req.input.order_id);

    if (req.path === "/api/v1/businesses") return paged(BUSINESSES.filter((b) => matches(b.name, q)), q);
    if (req.path === "/api/v1/customers") {
      if (q.business_id == null) throw new Error("400 business_id is required");
      return paged(CUSTOMERS.filter((c) =>
        c.business_id === Number(q.business_id) && matches(`${c.name} ${c.email}`, q) &&
        (!q.status || c.status === q.status) && (!q.joined_after || c.joined >= String(q.joined_after))), q);
    }
    if (/^\/api\/v1\/customers\/\d+\/notices$/.test(req.path)) {
      return { notice_id: `n-${Date.now() % 10000}`, customer_id: req.input.customer_id, ...(req.body as object) };
    }
    if (req.method === "GET" && /^\/api\/v1\/orders\/\d+$/.test(req.path)) {
      const order = ORDERS.find((o) => o.id === id);
      if (!order) throw new Error(`404 order ${id}`);
      return order;
    }
    if (req.path === "/api/v1/orders") {
      const rows = ORDERS.filter((o) =>
        matches(`${o.customer} ${o.lines.map((l) => l.sku).join(" ")}`, q) &&
        (q.customer_id == null || o.customer_id === Number(q.customer_id)) && (!q.status || o.status === q.status));
      return q.page == null ? rows : paged(rows, q); // the chat's searches ask for everything
    }
    if (req.path === "/api/v1/refund-reasons") return { items: REASONS };
    if (req.path === "/api/v1/orders/rate-quote") {
      return { rates: [
        { carrier: "DHL Express", price: 9.4, eta_days: 1 },
        { carrier: "UPS Standard", price: 6.1, eta_days: 3 },
        { carrier: "PostNL", price: 4.3, eta_days: 5 },
      ] };
    }
    if (/\/refund$/.test(req.path)) {
      const order = ORDERS.find((o) => o.id === id);
      if (!order) throw new Error(`404 order ${id}`);
      order.status = "refunded";
      return { refund_id: `rf-${id}`, order_id: id, amount: req.input.amount, reason: req.input.reason };
    }
    if (/\/carrier$/.test(req.path)) {
      const order = ORDERS.find((o) => o.id === id);
      if (!order) throw new Error(`404 order ${id}`);
      order.carrier = String(req.input.carrier);
      return order;
    }
    throw new Error(`No fixture for ${req.method} ${req.path}`);
  };
}
