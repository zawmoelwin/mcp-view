import { describe, expect, it } from "vitest";

import { configureMcpCore } from "../core/config";
import { executeTool, fromMcpResult } from "../core/executor";
import { initialValues, loadOptions, schemaToFormSpec, validateValues } from "../core/form";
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
    expect(validateValues(bare, { amount: -5 })).toBe("amount must be at least 1");
    expect(validateValues(bare, { amount: 501 })).toBe("amount must be at most 500");
    expect(validateValues(bare, { amount: 5, note: "a" })).toBe("note must be at least 2 characters");
    expect(validateValues(bare, { amount: 5, note: "abcdef" })).toBe("note must be at most 5 characters");
    expect(validateValues(bare, { amount: 5, note: "AB" })).toBe("note is not in the expected format");
    expect(validateValues(bare, {})).toBe("Required: amount");
    expect(validateValues({ tool: "x", fields: [{ name: "n", type: "integer" }] }, { n: 1.5 })).toBe("n must be a whole number");
  });
});
