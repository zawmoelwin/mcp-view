import { beforeEach, describe, expect, it } from "vitest";

import { __primeFlowsForTest, __primeToolsForTest, configureMcpCore, getFlow } from "../core/config";
import { buildWizard, flowToTool, getFlowsAsTools } from "../core/dispatch";
import { createWizard, currentStep } from "../core/wizard";
import type { FlowDef, McpToolMeta } from "../core/types";

const flow: FlowDef = {
  label: "Update Order Carrier",
  description: "Pick a line, quote carriers, apply.",
  steps: [
    { id: "order", kind: "tool", tool: "get_order", inputs: { order_id: "$.params.input.order_id" }, nextLabel: "Select line" },
    { id: "line", kind: "select", from: "$.order.result.lines" },
    { id: "apply", kind: "tool", tool: "update_orders_carrier", inputs: { order_id: "$.order.result.id" }, submitLabel: "Apply" },
  ],
};

const realTool: McpToolMeta = {
  name: "get_customer",
  description: "Get a customer",
  inputSchema: { type: "object", properties: { customer_id: { type: "integer" } }, required: ["customer_id"] },
  _meta: { method: "GET", path: "/api/v1/customers/{customer_id}" },
};

beforeEach(() => {
  __primeFlowsForTest({ update_order_carrier: flow });
  // Read-only stand-ins for the tool names the step-id tests use; update_order writes.
  const reader = (name: string): McpToolMeta => ({ ...realTool, name, _meta: { method: "GET", path: `/${name}` } });
  __primeToolsForTest([
    realTool,
    ...["list_customers", "foo", "foo_2", "bar", "params"].map(reader),
    { ...realTool, name: "update_order", _meta: { method: "PATCH", path: "/orders/{id}" } },
    { ...realTool, name: "create_refund_reason", _meta: { method: "POST", path: "/refund-reasons" } },
  ]);
});

describe("pseudo-MCP dispatch", () => {
  it("advertises a flow as a single tool with a flow tag", () => {
    const tools = getFlowsAsTools();
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe("update_order_carrier");
    expect(tools[0]._meta!.tags).toContain("flow");
    expect(tools[0]._meta!.method).toBe("FLOW");
  });

  it("derives entry params from declared params", () => {
    const declared = flowToTool("f", { label: "L", params: { properties: { order_id: { type: "integer" } }, required: ["order_id"] }, steps: flow.steps });
    expect(Object.keys(declared.inputSchema.properties)).toEqual(["order_id"]);
    expect(declared.inputSchema.required).toEqual(["order_id"]);
  });

  it("hijacks a flow-name intent into the multi-step wizard", () => {
    const w = buildWizard({ tool_name: "update_order_carrier", params: { order_id: 7 } });
    expect(w.flow.steps).toHaveLength(3);
    expect(currentStep(w).action).toEqual({ label: "Select line", terminal: false });
    expect(getFlow("update_order_carrier")).toBeDefined();
  });

  it("wraps a single real tool as a one-step (terminal) flow", () => {
    const w = buildWizard({ tool_name: "get_customer", params: { customer_id: 3 } });
    expect(w.flow.steps).toHaveLength(1);
    expect(currentStep(w).action).toEqual({ label: "Submit", terminal: true });
    expect(getFlow("get_customer")).toBeUndefined();
  });

  it("runs an ad-hoc procedure intent as a wizard", () => {
    const w = buildWizard({
      procedure: [
        { tool: "list_customers", inputs: { q: "Target" } },
        { tool: "update_order", inputs: { order_id: "$.list_customers.selection.id" } },
      ],
      label: "Ad-hoc",
    });
    expect(w.flow.steps).toHaveLength(2);
    expect(currentStep(w).action.terminal).toBe(false);
  });

  it("gives a repeated tool in an ad-hoc procedure its own step id", () => {
    const s = buildWizard({ procedure: [{ tool: "get_customer" }, { tool: "get_customer" }] });
    expect(s.flow.steps.map((st) => st.id)).toEqual(["get_customer", "get_customer_1"]);
  });

  it.each([
    [{ tool: "foo" }, { tool: "foo_2" }, { tool: "foo" }],
    [{ tool: "foo" }, { tool: "bar", id: "foo" }],
    [{ tool: "foo" }, { tool: "foo" }, { tool: "bar", id: "foo_1" }],
    [{ tool: "params" }, { tool: "params" }],
  ])("avoids generated and explicit step id collisions: %j", (...procedure) => {
    const state = buildWizard({ procedure });
    const ids = state.flow.steps.map((step) => step.id);
    expect(new Set(ids).size).toBe(procedure.length);
    expect(ids).not.toContain("params");
    procedure.forEach((step, i) => {
      if ("id" in step) expect(ids[i]).toBe(step.id);
    });
  });

  it("runs a standalone tool named params under a non-reserved step id", () => {
    const state = buildWizard({ tool_name: "params", params: { customer_id: 3 } });
    expect(state.flow.steps.map((step) => step.id)).toEqual(["tool"]);
    expect(currentStep(state)).toMatchObject({ toolName: "params", inputs: { customer_id: 3 } });
  });

  it("runs a model-built form for a tool named params under a non-reserved step id", () => {
    const state = buildWizard({ form: { tool: "params", fields: [{ name: "customer_id", type: "integer" }] } });
    expect(state.flow.steps.map((step) => step.id)).toEqual(["form"]);
    expect(currentStep(state).toolName).toBe("params");
  });

  it("rejects a step whose form is for a different tool than the one it runs", () => {
    // The form looks like a read (no confirmation) while the step would run the write.
    expect(() => buildWizard({ procedure: [
      { tool: "update_order", form: { tool: "get_customer", fields: [] } },
    ] })).toThrow('step "update_order" runs update_order but its form is for get_customer; they must match');
    expect(() => createWizard({ label: "f", steps: [{ id: "s", kind: "form", form: { tool: "get_customer", fields: [] } }] }))
      .toThrow("runs no tool but its form is for get_customer");
    expect(buildWizard({ procedure: [{ tool: "update_order", form: { tool: "update_order", fields: [] } }] }).flow.steps)
      .toHaveLength(1);
  });

  it("still rejects duplicate explicit step ids", () => {
    expect(() => buildWizard({ procedure: [
      { tool: "foo", id: "same" },
      { tool: "bar", id: "same" },
    ] })).toThrow('"same" is used more than once');
  });

  it("lets a model procedure write only in its last step", () => {
    expect(() => buildWizard({ procedure: [
      { tool: "update_order" },
      { tool: "list_customers" },
    ] })).toThrow('Procedure step "update_order" runs update_order, which can change data');
    // A form step is checked by the tool its form runs, not just the step's tool.
    expect(() => buildWizard({ procedure: [
      { tool: "list_customers", kind: "form", form: { tool: "update_order", fields: [] } },
      { tool: "get_customer" },
    ] })).toThrow("runs update_order");
    // Reads first, write last: allowed.
    expect(buildWizard({ procedure: [{ tool: "list_customers" }, { tool: "update_order" }] }).flow.steps).toHaveLength(2);
  });

  it("allows a mid-flow write only for tools the host lists in allowMidFlowWrites", async () => {
    const refund = { procedure: [
      { tool: "list_customers" },
      { tool: "create_refund_reason" }, // user adds a missing reason mid-refund
      { tool: "update_order" },
    ] };
    expect(() => buildWizard(refund)).toThrow("runs create_refund_reason");
    await configureMcpCore({ tools: [], views: {}, flows: {}, transport: async () => null,
      allowMidFlowWrites: ["create_refund_reason"] });
    __primeToolsForTest([
      { ...realTool, name: "list_customers", _meta: { method: "GET", path: "/c" } },
      { ...realTool, name: "create_refund_reason", _meta: { method: "POST", path: "/r" } },
      { ...realTool, name: "update_order", _meta: { method: "PATCH", path: "/o" } },
    ]);
    const steps = buildWizard(refund).flow.steps;
    expect(steps.map((s) => s.tool)).toEqual(["list_customers", "create_refund_reason", "update_order"]);
  });
});
