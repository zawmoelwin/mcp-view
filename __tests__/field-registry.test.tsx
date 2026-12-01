// @vitest-environment jsdom
// End to end: a host registers its own text, integer, select and multiselect components,
// and a schema-built wizard form uses them, with search, paging and filters from x-source.
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import type { FieldComponentProps, FormOption, McpToolMeta, ToolRequest } from "../core/types";
import { configureMcpReact, WizardRunner } from "../react";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  configureMcpReact({});
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
const $ = (selector: string) => container.querySelector(selector) as HTMLElement & HTMLInputElement & HTMLSelectElement;
async function change(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await settle();
}
async function click(element: Element) {
  await act(async () => (element as HTMLElement).click());
  await settle();
}

// ── The host's components ─────────────────────────────────────────────────────
const Text = ({ field, value, onChange }: FieldComponentProps) => (
  <input data-custom={`text:${field.name}`} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
);
const Integer = ({ field, value, onChange }: FieldComponentProps) => (
  <input data-custom={`integer:${field.name}`} type="number" value={value == null ? "" : String(value)}
    onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
);

/** One picker for both: inline options or a source, search and "More" when the source allows. */
function Picker({ field, value, onChange, canSearch, canPage, filters, load, missing }: FieldComponentProps) {
  const multiple = field.type === "multiselect";
  const [search, setSearch] = useState("");
  const [filterValues, setFilterValues] = useState<Record<string, unknown>>({});
  const [rows, setRows] = useState<FormOption[]>(field.options ?? []);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const query = JSON.stringify([search, filterValues, missing]);
  useEffect(() => {
    if (!load || missing.length > 0) return;
    const controller = new AbortController();
    load({ search, filters: filterValues, signal: controller.signal }).then(({ options, hasMore }) => {
      setRows(options); setHasMore(hasMore); setPage(1);
    }, () => {});
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  const more = async () => {
    const next = await load!({ search, filters: filterValues, page: page + 1 });
    setRows((r) => [...r, ...next.options]); setHasMore(next.hasMore); setPage(page + 1);
  };
  const chosen = multiple ? ((value as unknown[]) ?? []) : value;
  const shown = load ? rows : rows.filter((o) => o.label.includes(search));
  return (
    <div data-custom={`${field.type}:${field.name}`}>
      {filters.map((f) => (
        <select key={f.name} data-filter={f.name} value={String(filterValues[f.name] ?? "")}
          onChange={(e) => setFilterValues({ ...filterValues, [f.name]: e.target.value || undefined })}>
          <option value="">any</option>
          {f.options?.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
        </select>
      ))}
      {canSearch && <input data-search={field.name} value={search} onChange={(e) => setSearch(e.target.value)} />}
      {rows.length === 0 && shown.length === 0 && <span>empty</span>}
      {shown.map((o) => (
        <button type="button" key={String(o.value)} data-option={`${field.name}:${o.label}`}
          onClick={() => onChange(multiple ? [...(chosen as unknown[]), o.value] : o.value)}>{o.label}</button>
      ))}
      {canPage && hasMore && <button type="button" data-more={field.name} onClick={() => void more()}>more</button>}
    </div>
  );
}

// ── The tools ─────────────────────────────────────────────────────────────────
const tools: McpToolMeta[] = [
  { name: "create_shipment", description: "", _meta: { method: "POST", path: "/shipments" },
    inputSchema: { type: "object", required: ["note", "qty", "order_ids"], properties: {
      note: { type: "string", _in: "body" },
      qty: { type: "integer", _in: "body" },
      priority: { type: "string", enum: ["low", "high"], _in: "body" },
      // search, paging and the status filter all come from list_orders' own schema
      order_ids: { type: "array", items: { type: "integer" }, _in: "body", "x-source": { tool: "list_orders", label: "number" } },
      warehouse_id: { type: "integer", _in: "body", "x-source": { tool: "list_warehouses", label: "name" } },
    } } },
  { name: "list_orders", description: "", _meta: { method: "GET", path: "/orders" },
    inputSchema: { type: "object", properties: {
      q: { type: "string" }, page: { type: "integer" }, per_page: { type: "integer", default: 2 },
      status: { type: "string", enum: ["open", "held"] },
    } } },
  { name: "list_warehouses", description: "", _meta: { method: "GET", path: "/warehouses" },
    inputSchema: { type: "object", properties: {} } },
];
const ORDERS = [
  { id: 1, number: "SO-1", status: "open" }, { id: 2, number: "SO-2", status: "held" },
  { id: 3, number: "SO-3", status: "open" }, { id: 4, number: "SO-4", status: "held" },
];

it("uses the host's registered components for every field type, with search, paging and filters", async () => {
  const requests: ToolRequest[] = [];
  await configureMcpCore({ tools, views: {}, flows: {}, transport: async (req) => {
    requests.push(req);
    if (req.path === "/warehouses") return [{ id: 7, name: "Berlin" }];
    if (req.path === "/orders") {
      const q = req.query as { q?: string; page: number; per_page: number; status?: string };
      const rows = ORDERS.filter((o) => (!q.q || o.number.includes(q.q)) && (!q.status || o.status === q.status));
      return rows.slice((q.page - 1) * q.per_page, q.page * q.per_page);
    }
    return { ok: true, ...(req.body as object) };
  } });
  configureMcpReact({ fields: { text: Text, integer: Integer, select: Picker, multiselect: Picker } });
  const onDone = vi.fn();
  await act(async () => root.render(<WizardRunner intent={{ tool_name: "create_shipment" }} onDone={onDone} />));
  await settle();

  // The system picked each type from the schema and handed it to the host's component.
  expect([...container.querySelectorAll("[data-custom]")].map((e) => e.getAttribute("data-custom"))).toEqual([
    "text:note", "integer:qty", "select:priority", "multiselect:order_ids", "select:warehouse_id",
  ]);
  // Inline enum: local options, no source. No search box on a source that can't search.
  expect($('[data-option="priority:high"]')).not.toBeNull();
  expect($("[data-search=warehouse_id]")).toBeNull();
  expect($('[data-filter="status"]')).not.toBeNull(); // from list_orders' schema

  // Paging: page 1 of 2 rows, then "more".
  expect(requests.find((r) => r.path === "/orders")?.query).toEqual({ page: 1, per_page: 2 });
  expect(container.textContent).toContain("SO-2");
  expect(container.textContent).not.toContain("SO-3");
  await click($("[data-more=order_ids]"));
  expect(requests.at(-1)?.query).toEqual({ page: 2, per_page: 2 });
  expect(container.textContent).toContain("SO-4");

  // Filter and search reach the source tool.
  await change($('[data-filter="status"]'), "held");
  expect(requests.at(-1)?.query).toEqual({ status: "held", page: 1, per_page: 2 });
  await change($("[data-search=order_ids]"), "4");
  expect(requests.at(-1)?.query).toEqual({ status: "held", q: "4", page: 1, per_page: 2 });
  await click($('[data-option="order_ids:SO-4"]'));

  await change($("[data-custom='text:note']"), "fragile");
  await change($("[data-custom='integer:qty']"), "3");
  await click($('[data-option="priority:high"]'));
  await click($('[data-option="warehouse_id:Berlin"]'));
  await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Submit")!);
  await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Confirm")!);

  expect(requests.at(-1)).toMatchObject({ method: "POST", path: "/shipments",
    body: { note: "fragile", qty: 3, priority: "high", order_ids: [4], warehouse_id: 7 } });
  expect(onDone).toHaveBeenCalledTimes(1);
});
