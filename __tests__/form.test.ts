import { describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import { buildWizard } from "../core/dispatch";
import {
  dependsOn, fieldComponentProps, fromDateInput, loadOptions, missingDeps, schemaToFormSpec, sortByDependency, sourceFilters, resolveSource, resolveSpec, missingFilters, toDateInput,
} from "../core/form";
import { currentStep } from "../core/wizard";
import { dependencyGraph } from "../core/graph";
import type { FormFieldSpec, FormSpec, McpToolMeta, OptionSource, ToolRequest } from "../core/types";

const tool = (name: string, params: string[]): McpToolMeta => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: Object.fromEntries(params.map((p) => [p, { type: "string" }])) },
  _meta: { method: "GET", path: `/${name}` },
});

async function setup(respond: (req: ToolRequest) => unknown) {
  const calls: ToolRequest[] = [];
  const tools = [
    tool("list_customers", ["q", "page", "limit", "offset"]),
    tool("get_order_lines", ["order_id"]),
    { ...tool("delete_order", ["order_id"]), _meta: { method: "DELETE", path: "/delete_order" } },
    { ...tool("search_customers", ["q"]), _meta: { method: "POST", path: "/search" }, annotations: { readOnlyHint: true } },
  ];
  vi.stubGlobal("fetch", async (url: string) => new Response(JSON.stringify({ tools, views: {}, flows: {} })));
  await configureMcpCore({ transport: async (req) => (calls.push(req), respond(req)) });
  vi.unstubAllGlobals();
  return calls;
}

const customers: OptionSource = {
  tool: "list_customers",
  value: "id",
  label: "{name} ({city})",
  search: "q",
  paging: { param: "page", sizeParam: "limit", size: 2 },
};

describe("form options", () => {
  it("refuses option sources that could write, since they load without a click", async () => {
    const calls = await setup(() => []);
    const del: OptionSource = { tool: "delete_order", value: "id", label: "id", params: { order_id: 7 } };
    await expect(loadOptions(del, {})).rejects.toThrow("delete_order is not read-only");
    expect(calls).toHaveLength(0);
    // A POST search endpoint is allowed when the tool is annotated read-only.
    await loadOptions({ tool: "search_customers", value: "id", label: "name" }, {});
    expect(calls).toHaveLength(1);
  });

  it("sends search + page params and maps rows with the label template", async () => {
    const calls = await setup(() => ({ items: [{ id: 1, name: "Acme", city: "Yangon" }, { id: 2, name: "Beta", city: "Mandalay" }] }));
    const r = await loadOptions(customers, {}, { search: "a", page: 2 });
    expect(calls[0].query).toEqual({ q: "a", page: 2, limit: 2 });
    expect(r).toEqual({
      options: [{ value: 1, label: "Acme (Yangon)" }, { value: 2, label: "Beta (Mandalay)" }],
      hasMore: true, // full page → maybe more
    });
  });

  it("reads rows from a nested list path, with dotted value and label fields", async () => {
    await setup(() => ({ data: { customers: [{ ref: { id: 9 }, name: "Acme", addr: { city: "Yangon" } }] } }));
    const nested: OptionSource = { tool: "list_customers", list: "data.customers", value: "ref.id", label: "{name} ({addr.city})" };
    expect((await loadOptions(nested, {})).options).toEqual([{ value: 9, label: "Acme (Yangon)" }]);
    await expect(loadOptions({ ...nested, list: "data.missing" }, {})).rejects.toThrow('no list at "data.missing"');
  });

  it("stops paging on a short page, and supports offset paging", async () => {
    const calls = await setup(() => [{ id: 3, name: "Cee" }]);
    const offset: OptionSource = { ...customers, label: "name", paging: { param: "offset", style: "offset", size: 2 } };
    expect(await loadOptions(offset, {}, { page: 3 })).toEqual({ options: [{ value: 3, label: "Cee" }], hasMore: false });
    expect(calls[0].query).toEqual({ offset: 4 });
    await expect(loadOptions({ ...offset, paging: { param: "offset", style: "offset" } }, {})).rejects.toThrow("needs a size");
  });

  it("resolves $.field params from the form and tracks dependencies", async () => {
    const calls = await setup(() => [{ id: 11, sku: "SKU-1" }]);
    const line: FormFieldSpec = {
      name: "line_ids",
      type: "multiselect",
      source: { tool: "get_order_lines", value: "id", label: "sku", params: { order_id: "$.order_id" } },
    };
    expect(dependsOn(line)).toEqual(["order_id"]);
    expect(missingDeps(line, {})).toEqual(["order_id"]);
    expect(missingDeps(line, { order_id: 7 })).toEqual([]);
    expect((await loadOptions(line.source!, { order_id: 7 })).options).toEqual([{ value: 11, label: "SKU-1" }]);
    expect(calls[0].query).toEqual({ order_id: 7 });
  });
});

describe("form intent", () => {
  it("becomes a one-step wizard whose step carries the form", () => {
    const form: FormSpec = {
      tool: "update_orders_carrier",
      submitLabel: "Apply",
      fields: [{ name: "status", type: "select", options: [{ value: "open", label: "Open" }] }],
    };
    const step = currentStep(buildWizard({ form, params: { order_id: 7 } }));
    expect(step).toMatchObject({ kind: "form", toolName: "update_orders_carrier", form, inputs: { order_id: 7 } });
    expect(step.action).toEqual({ label: "Apply", terminal: true });
  });
});

describe("schemaToFormSpec", () => {
  it("maps each param to a field by x-source, enum, then JSON type", () => {
    const spec = schemaToFormSpec({
      name: "update_order",
      description: "",
      inputSchema: {
        type: "object",
        properties: {
          order_id: { type: "integer", _in: "path", title: "Order", "x-source": { tool: "list_orders", label: "order_number", search: "q" } },
          line_ids: { type: "array", items: { type: "integer" }, "x-source": { tool: "get_order_lines", value: "line_id", params: { order_id: "$.order_id" } } },
          status: { type: "string", enum: ["open", "held"], default: "open" },
          tags: { type: "array", items: { enum: ["a", "b"] } },
          urgent: { type: "boolean" },
          qty: { type: "number", description: "How many" },
          address: { type: "object" },
          note: {},
        },
        required: ["order_id", "status"],
      },
    });
    expect(spec.tool).toBe("update_order");
    expect(spec.fields).toEqual([
      { name: "order_id", label: "Order", type: "select", required: true,
        source: { tool: "list_orders", value: "id", label: "order_number", search: "q", params: undefined, list: undefined, paging: undefined } },
      { name: "line_ids", type: "multiselect", required: false,
        source: { tool: "get_order_lines", value: "line_id", label: "line_id", search: undefined, params: { order_id: "$.order_id" }, list: undefined, paging: undefined } },
      { name: "status", type: "select", required: true, default: "open",
        options: [{ value: "open", label: "open" }, { value: "held", label: "held" }] },
      { name: "tags", type: "multiselect", required: false, options: [{ value: "a", label: "a" }, { value: "b", label: "b" }] },
      { name: "urgent", type: "boolean", required: false },
      { name: "qty", type: "number", required: false, description: "How many" },
      { name: "address", type: "json", required: false },
      { name: "note", type: "text", required: false },
    ]);
    // The x-source dependency drives cascading reloads in ToolForm.
    expect(dependsOn(spec.fields[1])).toEqual(["order_id"]);
  });
});

describe("sortByDependency", () => {
  it("moves a field after the fields its source reads, keeping the rest in order", () => {
    const pick = (name: string, ...deps: string[]): FormFieldSpec => ({
      name, type: "select",
      source: { tool: "t", value: "id", label: "id", params: Object.fromEntries(deps.map((d) => [d, `$.${d}`])) },
    });
    const fields = [pick("line_ids", "order_id"), { name: "note", type: "text" as const }, pick("order_id", "customer_id"), pick("customer_id"), pick("a", "b"), pick("b", "a")];
    expect(sortByDependency(fields).map((f) => f.name)).toEqual(["customer_id", "order_id", "line_ids", "note", "b", "a"]);
  });
});

describe("x-source capabilities", () => {
  it("carries search, list and paging from x-source to the field and its loader", async () => {
    const calls = await setup(() => ({ data: { rows: [{ id: 1, name: "Acme" }, { id: 2, name: "Bolt" }] } }));
    const [field] = schemaToFormSpec({
      name: "tag_customers",
      description: "",
      inputSchema: { type: "object", properties: { customer_ids: { type: "array", items: { type: "integer" },
        "x-source": { tool: "list_customers", label: "name", search: "q", list: "data.rows",
          paging: { param: "page", sizeParam: "limit", size: 2 } } } } },
    }).fields;
    expect(field.type).toBe("multiselect");

    const props = fieldComponentProps(field, {}, () => {});
    expect(props).toMatchObject({ canSearch: true, canPage: true, missing: [] });
    expect(await props.load!({ search: "ac", page: 2 })).toEqual({
      options: [{ value: 1, label: "Acme" }, { value: 2, label: "Bolt" }],
      hasMore: true,
    });
    expect(calls[0].query).toEqual({ q: "ac", page: 2, limit: 2 });
  });

  it("reports a source that can't search or page, and inline options as locally searchable", () => {
    const plain = fieldComponentProps({ name: "c", type: "select", source: { tool: "list_customers", value: "id", label: "id" } }, {}, () => {});
    expect(plain).toMatchObject({ canSearch: false, canPage: false });
    const inline = fieldComponentProps({ name: "s", type: "select", options: [{ value: 1, label: "one" }] }, {}, () => {});
    expect(inline).toMatchObject({ canSearch: true, canPage: false });
    expect(inline.load).toBeUndefined();
  });

  it("tells a custom component when the source requires search text", async () => {
    await configureMcpCore({ views: {}, flows: {}, transport: async () => [], tools: [{
      name: "search_orders", description: "", _meta: { method: "GET", path: "/orders" },
      inputSchema: { type: "object", required: ["q"], properties: { q: { type: "string" } } },
    }] });
    const spec = resolveSpec({ tool: "x", fields: [{ name: "o", type: "select", source: { tool: "search_orders", value: "id", label: "id" } }] });
    expect(fieldComponentProps(spec.fields[0], {}, () => {})).toMatchObject({ canSearch: true, searchRequired: true });
  });
});

describe("source filters", () => {
  const orders: McpToolMeta = {
    name: "list_orders",
    description: "",
    inputSchema: { type: "object", properties: {
      q: { type: "string" },
      page: { type: "integer" },
      customer_id: { type: "integer" },
      status: { type: "string", enum: ["open", "held"] },
      created_from: { type: "string", format: "date" },
      updated_after: { type: "string", format: "date-time" },
      warehouse_id: { type: "integer", "x-source": { tool: "list_warehouses", label: "name" } },
      expand: { type: "object" },
    } },
    _meta: { method: "GET", path: "/orders" },
  };
  const source: OptionSource = { tool: "list_orders", value: "id", label: "number", search: "q",
    paging: { param: "page" }, params: { customer_id: "$.customer_id" } };

  it("offers the source tool's other params as filters, typed from its schema", async () => {
    const calls = await setup(() => []);
    await configureMcpCore({ tools: [orders], views: {}, flows: {}, transport: async (req) => (calls.push(req), []) });
    // search, paging and wired params are the picker's own; an object param is no filter.
    expect(sourceFilters(source).map((f) => [f.name, f.type])).toEqual([
      ["status", "select"], ["created_from", "date"], ["updated_after", "datetime"], ["warehouse_id", "select"],
    ]);
    expect(sourceFilters({ ...source, filters: ["status", "expand"] }).map((f) => f.name)).toEqual(["status", "expand"]);
    expect(sourceFilters({ ...source, filters: false })).toEqual([]);

    await loadOptions(source, { customer_id: 3 }, { filters: { status: "held", created_from: "", customer_id: 99 } });
    // Blank filters are dropped; a wired param wins over a filter of the same name.
    expect(calls.at(-1)!.query).toEqual({ status: "held", customer_id: 3, page: 1 });
  });

  it("resolves a filter's own source and adds the scope it requires, without blocking the list", async () => {
    const tools: McpToolMeta[] = [
      { name: "search_orders", description: "", _meta: { method: "GET", path: "/orders" },
        inputSchema: { type: "object", properties: {
          q: { type: "string" },
          customer_id: { type: "integer", "x-source": { tool: "list_customers", label: "name" } },
        } } },
      { name: "list_customers", description: "", _meta: { method: "GET", path: "/customers" },
        inputSchema: { type: "object", required: ["business_id"], properties: {
          q: { type: "string" }, page: { type: "integer" },
          business_id: { type: "integer", "x-source": { tool: "list_businesses", label: "name" } },
        } } },
      { name: "list_businesses", description: "", _meta: { method: "GET", path: "/businesses" },
        inputSchema: { type: "object", properties: { q: { type: "string" } } } },
    ];
    await configureMcpCore({ tools, views: {}, flows: {}, transport: async () => [] });
    const filters = sourceFilters(resolveSource({ tool: "search_orders", value: "id", label: "id" }));
    // business_id is added for the customer filter, above it, and doesn't block the orders list.
    expect(filters.map((f) => [f.name, !!f.required])).toEqual([["business_id", false], ["customer_id", false]]);
    expect(missingFilters(filters, {})).toEqual([]);
    expect(filters[1].source).toMatchObject({ tool: "list_customers", search: "q", paging: { param: "page" }, params: { business_id: "$.business_id" } });
    expect(filters[0].source).toMatchObject({ tool: "list_businesses", search: "q" });
    expect(dependsOn(filters[1])).toEqual(["business_id"]);
  });

  it("infers search, paging and scope from the source tool, and asks for unscoped required params", async () => {
    const customers: McpToolMeta = {
      name: "list_customers", description: "", _meta: { method: "GET", path: "/customers" },
      inputSchema: { type: "object", required: ["business_id"], properties: {
        keyword: { type: "string" },
        page_no: { type: "integer" },
        per_page: { type: "integer", default: 25 },
        business_id: { type: "integer" },
        region: { type: "string" },
      } },
    };
    await configureMcpCore({ tools: [customers], views: {}, flows: {}, transport: async () => [] });
    const bare: OptionSource = { tool: "list_customers", value: "id", label: "name" };
    expect(resolveSource(bare)).toEqual({ ...bare, search: "keyword", paging: { param: "page_no", sizeParam: "per_page", size: 25 } });
    expect(resolveSource({ ...bare, search: false, paging: false })).toEqual({ ...bare, search: false, paging: false });

    // Unscoped: business_id is a required filter, listed first, and blocks loading until set.
    const filters = sourceFilters(resolveSource(bare));
    expect(filters.map((f) => [f.name, !!f.required])).toEqual([["business_id", true], ["region", false]]);
    expect(missingFilters(filters, {}).map((f) => f.name)).toEqual(["business_id"]);
    expect(missingFilters(filters, { business_id: 4 })).toEqual([]);

    // Scoped by the form (a field, or a prefilled value): wired, waited on, no longer a filter.
    const spec = resolveSpec({ tool: "x", fields: [
      { name: "customer", type: "select", source: bare },
      { name: "business_id", type: "integer" },
    ] });
    expect(spec.fields.map((f) => f.name)).toEqual(["business_id", "customer"]);
    expect(spec.fields[1].source!.params).toEqual({ business_id: "$.business_id" });
    expect(sourceFilters(spec.fields[1].source!).map((f) => f.name)).toEqual(["region"]);
    const prefilled = resolveSpec({ tool: "x", fields: [{ name: "customer", type: "select", source: bare }] }, { business_id: 4 });
    expect(prefilled.fields[0].source!.params).toEqual({ business_id: "$.business_id" });
    // Unscoped: the form asks for business_id itself, above the picker; an optional,
    // non-id sibling (region) is not wired implicitly.
    const regional = resolveSpec({ tool: "x", fields: [{ name: "customer", type: "select", source: bare }, { name: "region", type: "text" }] });
    expect(regional.fields.map((f) => [f.name, !!f.required])).toEqual([["business_id", true], ["customer", false], ["region", false]]);
    expect(regional.fields[1].source!.params).toEqual({ business_id: "$.business_id" });
  });

  it("builds the dependency graph from x-source and id-like names", async () => {
    const t = (name: string, method: string, path: string, properties: McpToolMeta["inputSchema"]["properties"] = {}): McpToolMeta =>
      ({ name, description: "", _meta: { method, path }, inputSchema: { type: "object", properties } });
    const tools = [
      t("listCustomers", "GET", "/customers"),
      t("get_customer", "GET", "/customers/{customer_id}", { customer_id: { type: "integer" } }),
      t("search_warehouses", "GET", "/warehouses"),
      t("order_lines", "GET", "/orders/{order_id}/order-lines", { order_id: { type: "integer" } }),
      t("delete_customer", "DELETE", "/customers/{id}"),
      t("get_warehouse", "GET", "/warehouses/{id}"), // a single-row get, even by name
      t("create_refund", "POST", "/refunds", {
        customer_id: { type: "integer" },
        warehouse_ids: { type: "array", items: { type: "integer" } },
        order_line_id: { type: "integer" },
        reason: { type: "string", "x-source": { tool: "list_reasons", label: "text" } },
        paid: { type: "string" }, // not "pa" + id
        tax_id: { type: "string" },
      }),
    ];
    await configureMcpCore({ tools, views: {}, flows: {}, transport: async () => [] });
    const deps = dependencyGraph()["create_refund"].map((d) => [d.param, d.source.tool, d.inferred]);
    expect(deps).toEqual([
      ["customer_id", "listCustomers", true], // by name; never the write or the single-row get
      ["warehouse_ids", "search_warehouses", true],
      ["order_line_id", "order_lines", true], // by its collection path
      ["reason", "list_reasons", false],
    ]); // tax_id: no tool lists taxes
    expect(dependencyGraph()["get_customer"]).toEqual([
      { param: "customer_id", inferred: true, source: { tool: "listCustomers", value: "id", label: "" } },
    ]);
    // A schema-built form gets pickers for them, labelled from each row's name/title/…
    const form = schemaToFormSpec(tools.find((x) => x.name === "create_refund")!);
    expect(form.fields.find((f) => f.name === "warehouse_ids")?.type).toBe("multiselect");

    // strictSources: x-source only.
    await configureMcpCore({ tools, views: {}, flows: {}, transport: async () => [], strictSources: true });
    expect(dependencyGraph()["create_refund"].map((d) => d.param)).toEqual(["reason"]);
    expect(schemaToFormSpec(tools.find((x) => x.name === "create_refund")!).fields.find((f) => f.name === "customer_id")?.type).toBe("integer");
  });

  it("converts date inputs: dates as-is, datetimes between local input and ISO", () => {
    expect(toDateInput("date", "2026-11-27")).toBe("2026-11-27");
    expect(fromDateInput("date", "2026-11-27")).toBe("2026-11-27");
    expect(fromDateInput("date", "")).toBeUndefined();
    const iso = fromDateInput("datetime", "2026-11-27T09:30")!;
    expect(new Date(iso).getTime()).toBe(new Date("2026-11-27T09:30").getTime());
    expect(toDateInput("datetime", iso)).toBe("2026-11-27T09:30");
    expect(toDateInput("datetime", "not a date")).toBe("");
  });
});

