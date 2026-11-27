import { describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import { buildWizard } from "../core/dispatch";
import { dependsOn, fieldComponentProps, loadOptions, missingDeps, schemaToFormSpec, sortByDependency } from "../core/form";
import { currentStep } from "../core/wizard";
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
});
