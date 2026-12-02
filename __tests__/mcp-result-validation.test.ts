import { describe, expect, it } from "vitest";

import { configureMcpCore } from "../core/config";
import { executeTool, fromMcpResult } from "../core/executor";
import { initialValues, loadOptions, schemaToFormSpec, validateValues, withRequiredFields } from "../core/form";
import type { FormSpec, McpToolMeta } from "../core/types";

const refund: McpToolMeta = {
  name: "refund",
  description: "refund",
  inputSchema: {
    type: "object",
    properties: {
      amount: { type: "number", minimum: 1, maximum: 500 },
      note: { type: "string", minLength: 2, maxLength: 5, pattern: "^[a-z]+$" },
      notify: { type: "boolean" },
    },
    required: ["amount", "notify"],
  },
};
const list: McpToolMeta = { name: "list", description: "list", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } };

describe("fromMcpResult", () => {
  it("throws on isError with the result's text", () => {
    expect(() => fromMcpResult({ isError: true, content: [{ type: "text", text: "Order is closed" }] })).toThrow("Order is closed");
    expect(() => fromMcpResult({ isError: true, content: [] })).toThrow("The tool reported an error");
  });

  it("prefers structuredContent, then JSON text, then text", () => {
    expect(fromMcpResult({ content: [{ type: "text", text: "{}" }], structuredContent: { items: [1] } })).toEqual({ items: [1] });
    expect(fromMcpResult({ content: [{ type: "text", text: '{"id":7}' }] })).toEqual({ id: 7 });
    expect(fromMcpResult({ content: [{ type: "text", text: "done" }] })).toBe("done");
  });

  it("fails the call and fills a picker when used in the transport", async () => {
    let reply: unknown;
    await configureMcpCore({ tools: [refund, list], views: {}, flows: {}, transport: async () => fromMcpResult(reply) });
    reply = { isError: true, content: [{ type: "text", text: "Refund too large" }] };
    await expect(executeTool("refund", { amount: 900, notify: false })).rejects.toThrow("Refund too large");
    reply = { content: [], structuredContent: { items: [{ id: 1, name: "Acme" }] } };
    const { options } = await loadOptions({ tool: "list", value: "id", label: "name" }, {});
    expect(options).toEqual([{ value: 1, label: "Acme" }]);
  });
});

describe("form validation", () => {
  it("copies schema limits and starts a required checkbox at false", async () => {
    await configureMcpCore({ tools: [refund], views: {}, flows: {}, transport: async () => null });
    const spec = schemaToFormSpec(refund);
    expect(spec.fields.find((f) => f.name === "amount")).toMatchObject({ minimum: 1, maximum: 500 });
    expect(initialValues(spec)).toEqual({ notify: false });
    expect(validateValues(spec, { amount: 5, ...initialValues(spec) })).toBeNull();
  });

  it("rejects values outside the limits, even when a model-built spec drops them", async () => {
    await configureMcpCore({ tools: [refund], views: {}, flows: {}, transport: async () => null });
    const bare: FormSpec = { tool: "refund", fields: [{ name: "amount", type: "number", required: true }, { name: "note", type: "text" }] };
    const ok = { amount: 5, notify: false };
    expect(validateValues(bare, { ...ok, amount: -5 })).toBe("amount must be at least 1");
    expect(validateValues(bare, { ...ok, amount: 501 })).toBe("amount must be at most 500");
    expect(validateValues(bare, { ...ok, note: "a" })).toBe("note must be at least 2 characters");
    expect(validateValues(bare, { ...ok, note: "abcdef" })).toBe("note must be at most 5 characters");
    expect(validateValues(bare, { ...ok, note: "AB" })).toBe("note is not in the expected format");
    // notify has no field, but the tool requires it
    expect(validateValues(bare, {})).toBe("Required: amount, notify");
    expect(validateValues({ tool: "x", fields: [{ name: "n", type: "integer" }] }, { n: 1.5 })).toBe("n must be a whole number");
  });
});

describe("validation against the whole tool schema", () => {
  const order: McpToolMeta = {
    name: "pay",
    description: "pay",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "number", minimum: 1 },
        qty: { type: "integer" },
        code: { type: "string", minLength: 2 },
        tags: { type: "array" },
      },
      required: ["amount"],
    },
  };
  const spec = (fields: FormSpec["fields"]): FormSpec => ({ tool: "pay", fields });

  it("checks values with no field, and required params the spec leaves out", async () => {
    await configureMcpCore({ tools: [order], views: {}, flows: {}, transport: async () => null });
    // A hidden prefill ("Also sent") is checked like a field.
    expect(validateValues(spec([]), { amount: -5 })).toBe("amount must be at least 1");
    expect(validateValues(spec([]), {})).toBe("Required: amount");
    // The form gets the field back, so the user can fill it.
    expect(withRequiredFields(spec([])).fields.map((f) => f.name)).toEqual(["amount"]);
    expect(withRequiredFields(spec([]), { amount: 3 }).fields).toEqual([]);
  });

  it("uses the schema's type over the spec's", async () => {
    await configureMcpCore({ tools: [order], views: {}, flows: {}, transport: async () => null });
    const relabeled = spec([{ name: "qty", type: "text" }]);
    expect(validateValues(relabeled, { amount: 2, qty: 1.5 })).toBe("qty must be a whole number");
    expect(validateValues(relabeled, { amount: 2, qty: "3" })).toBe("qty must be a whole number");
    expect(validateValues(spec([]), { amount: "5" })).toBe("amount must be a number");
    expect(validateValues(spec([]), { amount: Number.NaN })).toBe("amount must be a number");
    expect(validateValues(spec([]), { amount: 2, tags: "a" })).toBe("tags must be a list");
    expect(validateValues(spec([]), { amount: 2, qty: 3, tags: [] })).toBeNull();
  });

  it("skips absent optional values but checks empty ones that will be sent", async () => {
    await configureMcpCore({ tools: [order], views: {}, flows: {}, transport: async () => null });
    expect(validateValues(spec([]), { amount: 2 })).toBeNull();
    expect(validateValues(spec([]), { amount: 2, code: undefined })).toBeNull();
    expect(validateValues(spec([]), { amount: 2, code: "" })).toBe("code must be at least 2 characters");
    expect(validateValues(spec([]), { amount: 2, code: null })).toBe("code must be text");
  });
});

describe("lining the form up with the schema", () => {
  const tool: McpToolMeta = {
    name: "ship",
    description: "ship",
    inputSchema: {
      type: "object",
      properties: { qty: { type: "integer" }, gift: { type: "boolean" }, note: { type: "string" } },
      required: ["qty", "gift"],
    },
  };

  it("gives a field the schema's type and required flag", async () => {
    await configureMcpCore({ tools: [tool], views: {}, flows: {}, transport: async () => null });
    const spec = withRequiredFields({
      tool: "ship",
      fields: [{ name: "qty", type: "text", label: "Quantity" }, { name: "gift", type: "boolean" }, { name: "note", type: "text" }],
    });
    expect(spec.fields).toEqual([
      { name: "qty", type: "integer", label: "Quantity", required: true, options: undefined, source: undefined },
      { name: "gift", type: "boolean", required: true },
      { name: "note", type: "text" },
    ]);
    // The untouched required checkbox now starts false and the form can submit.
    expect(validateValues(spec, { ...initialValues(spec), qty: 3 })).toBeNull();
  });

  it("restores a control for a required param whose prefill is empty", async () => {
    await configureMcpCore({ tools: [tool], views: {}, flows: {}, transport: async () => null });
    for (const empty of [null, "", undefined]) {
      expect(withRequiredFields({ tool: "ship", fields: [] }, { qty: empty, gift: false }).fields.map((f) => f.name)).toEqual(["qty"]);
    }
    expect(withRequiredFields({ tool: "ship", fields: [] }, { qty: 2, gift: false }).fields).toEqual([]);
  });
});
