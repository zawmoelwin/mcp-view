import { describe, expect, it } from "vitest";

import { __primeToolsForTest } from "../core/config";
import { advanceWith, createWizard, currentStep, goBack, isDone, previousPick } from "../core/wizard";
import type { FlowDef } from "../core/types";

const carrierFlow: FlowDef = {
  label: "Update Order Carrier",
  steps: [
    { id: "order", kind: "tool", tool: "get_order", view: "OrderDetailToolView", nextLabel: "Select line" },
    { id: "line", kind: "select", from: "$.order.result.lines", selectMode: "single", nextLabel: "Find carriers" },
    {
      id: "apply",
      kind: "tool",
      tool: "update_orders_carrier",
      inputs: { order_id: "$.order.result.id", carrier: "$.line.selection" },
      submitLabel: "Update Carrier",
    },
  ],
};

describe("wizard reducer", () => {
  it("starts active on the first step", () => {
    const s = createWizard(carrierFlow, { order_id: 7 });
    expect(s.stepIndex).toBe(0);
    expect(s.status).toBe("active");
    expect(s.context.params.input).toEqual({ order_id: 7 });
  });

  it("labels non-final steps Next and the last step Submit (terminal)", () => {
    let s = createWizard(carrierFlow);
    expect(currentStep(s).action).toEqual({ label: "Select line", terminal: false });

    s = advanceWith(s, { input: { order_id: 7 }, result: { id: 7, lines: [{ id: 1 }] } });
    expect(currentStep(s).action).toEqual({ label: "Find carriers", terminal: false });

    s = advanceWith(s, { selection: { id: 1 } });
    expect(currentStep(s).action).toEqual({ label: "Update Carrier", terminal: true });
  });

  it("a standalone tool (one-step flow) is terminal → Submit", () => {
    const standalone: FlowDef = { label: "Get Order", steps: [{ id: "only", kind: "tool", tool: "get_order" }] };
    expect(currentStep(createWizard(standalone)).action).toEqual({ label: "Submit", terminal: true });
  });

  it("auto-carries initial params into a step's inputs", () => {
    const s = createWizard(carrierFlow, { order_id: 42 });
    expect(currentStep(s).inputs).toMatchObject({ order_id: 42 });
  });

  it("labels select rows by the step's template, else by a common key", () => {
    const flow: FlowDef = { label: "x", steps: [
      { id: "order", kind: "tool", tool: "get_order" },
      { id: "rate", kind: "select", from: "$.order.result.rates", label: "{carrier} · {price} EUR" },
      { id: "line", kind: "select", from: "$.order.result.lines" },
    ] };
    let s = createWizard(flow);
    s = advanceWith(s, { result: { rates: [{ carrier: "DHL", price: 9.4 }], lines: [{ name: "Widget", sku: "w-1" }, 5] } });
    expect(currentStep(s).selectLabels).toEqual(["DHL · 9.4 EUR"]);
    s = advanceWith(s, { selection: { carrier: "DHL", price: 9.4 } });
    expect(currentStep(s).selectLabels).toEqual(["Widget", "5"]);
  });

  it("resolves $.step refs from accumulated context", () => {
    let s = createWizard(carrierFlow);
    s = advanceWith(s, { input: { order_id: 7 }, result: { id: 7, lines: [{ id: 11 }, { id: 12 }] } });
    expect(currentStep(s).selectFrom).toEqual([{ id: 11 }, { id: 12 }]);
    s = advanceWith(s, { selection: { id: 12 } });
    expect(currentStep(s).inputs).toEqual({ order_id: 7, carrier: { id: 12 } });
  });

  it("finishes (done) after the last step instead of advancing past the end", () => {
    let s = createWizard(carrierFlow);
    s = advanceWith(s, { input: { order_id: 7 }, result: { id: 7, lines: [] } });
    s = advanceWith(s, { selection: { id: 1 } });
    expect(isDone(s)).toBe(false);
    s = advanceWith(s, { input: { order_id: 7, carrier: { id: 1 } }, result: { id: 7 } });
    expect(isDone(s)).toBe(true);
    expect(s.stepIndex).toBe(2);
  });

  it("rejects flows that would corrupt the context or crash currentStep", () => {
    const step = (id: string) => ({ id, kind: "tool" as const, tool: "t" });
    expect(() => createWizard({ label: "Empty", steps: [] })).toThrow("has no steps");
    expect(() => createWizard({ label: "Dup", steps: [step("a"), step("a")] })).toThrow('"a" is used more than once');
    expect(() => createWizard({ label: "Reserved", steps: [step("params")] })).toThrow('"params" is reserved');
  });

  it("unwraps a select source that is a wrapped list", () => {
    let s = createWizard(carrierFlow);
    s = advanceWith(s, { result: { id: 7, lines: { items: [{ id: 1 }] } } });
    expect(currentStep(s).selectFrom).toEqual([{ id: 1 }]);
  });

  it("rejects changes to a completed wizard", () => {
    const state = advanceWith(createWizard({ label: "One", steps: [{ id: "save", kind: "tool", tool: "save" }] }), { result: "saved" });
    expect(() => advanceWith(state, { result: "duplicate" })).toThrow("completed wizard");
    expect(state.context.save.result).toBe("saved");
  });

  it("marks write steps and never auto-runs them", () => {
    const tool = (name: string, method: string) =>
      ({ name, description: "", inputSchema: { type: "object", properties: {} }, _meta: { method, path: "/" } });
    __primeToolsForTest([tool("get_order", "GET"), tool("cancel_order", "POST")]);
    let s = createWizard({ label: "Cancel", steps: [
      { id: "order", kind: "tool", tool: "get_order", autoRun: true },
      { id: "pick", kind: "select", from: "$.order.result.lines" },
      { id: "cancel", kind: "tool", tool: "cancel_order", autoRun: true },
    ] });
    expect(currentStep(s)).toMatchObject({ autoRun: true, readOnly: true });
    s = advanceWith(s, { result: { lines: [] } });
    expect(currentStep(s)).toMatchObject({ autoRun: false, readOnly: true });
    s = advanceWith(s, { selection: null });
    expect(currentStep(s)).toMatchObject({ autoRun: false, readOnly: false }); // autoRun ignored on a write
  });

  it("rejects a contribution for a step that already advanced", () => {
    const s0 = createWizard(carrierFlow);
    const s1 = advanceWith(s0, { result: { id: 7, lines: [] } }, "order");
    // A second completion of "order" (double click, late async result) applied to the latest state:
    expect(() => advanceWith(s1, { result: { id: 8 } }, "order")).toThrow('Step "order" is not the current step ("line")');
    expect(advanceWith(s1, { selection: null }, "line").stepIndex).toBe(2);
  });
});

describe("step form or view", () => {
  it("auto-runs only complete read tool steps; everything else gets a form", () => {
    const tool = (name: string, method: string, required: string[]) => ({
      name, description: "", _meta: { method, path: "/" },
      inputSchema: { type: "object", properties: { order_id: { type: "integer" }, note: { type: "string" } }, required },
    });
    __primeToolsForTest([tool("get_order", "GET", ["order_id"]), tool("save", "POST", [])]);
    const step = (s: Partial<FlowDef["steps"][number]>, params = {}) =>
      currentStep(createWizard({ label: "x", steps: [{ id: "s", kind: "tool", autoRun: true, ...s }] }, params));

    expect(step({ tool: "get_order" }, { order_id: 7 })).toMatchObject({ autoRun: true, form: undefined });
    expect(step({ tool: "get_order" }).form?.fields.map((f) => f.name)).toEqual(["order_id", "note"]);
    expect(step({ tool: "save" }).autoRun).toBe(false);
    expect(step({ kind: "select", tool: "get_order", from: "$.params.input.rows" }, { order_id: 7 }).autoRun).toBe(false);
    // A field wired to an earlier step is fixed, not editable.
    const wired = { tool: "save", inputs: { order_id: "$.params.input.id" } };
    expect(step(wired, { id: 7 }).form?.fields.map((f) => f.name)).toEqual(["note"]);
    // ...unless the earlier step had nothing there: then the user fills it in.
    expect(step(wired).form?.fields.map((f) => f.name)).toEqual(["order_id", "note"]);
  });
});

describe("going back", () => {
  const tool = (name: string, method: string, required: string[] = []) => ({
    name, description: "", _meta: { method, path: "/" },
    inputSchema: { type: "object", properties: { order_id: { type: "integer" }, note: { type: "string" } }, required },
  });
  const lines = [{ id: 1, sku: "A" }, { id: 2, sku: "B" }];

  it("returns to the last answered step with its answer, passing over auto-run reads", () => {
    __primeToolsForTest([tool("get_order", "GET", ["order_id"]), tool("save", "POST")]);
    let s = createWizard({ label: "x", steps: [
      { id: "order", kind: "tool", tool: "get_order", autoRun: true },
      { id: "line", kind: "select", from: "$.order.result.lines" },
      { id: "save", kind: "tool", tool: "save" },
    ] }, { order_id: 7 });
    expect(currentStep(s).canGoBack).toBe(false);
    s = advanceWith(s, { input: { order_id: 7 }, result: { lines } }, "order");
    expect(currentStep(s).canGoBack).toBe(false); // only the auto-run read is behind it
    s = advanceWith(s, { selection: lines[1] }, "line");
    expect(currentStep(s).canGoBack).toBe(true);

    s = goBack(s, "save");
    expect(currentStep(s)).toMatchObject({ stepId: "line", previous: { selection: lines[1] } });
    expect(previousPick(currentStep(s))).toEqual([1]);
    expect(s.context.order.result).toEqual({ lines }); // earlier results stay
    expect(() => goBack(s, "save")).toThrow("not the current step");
    expect(() => goBack(s)).toThrow("Cannot go back");
  });

  it("keeps a form step's input to prefill, and drops its result and every later step", () => {
    __primeToolsForTest([tool("get_order", "GET", ["order_id"]), tool("save", "POST")]);
    let s = createWizard({ label: "x", steps: [
      { id: "order", kind: "tool", tool: "get_order", autoRun: true },
      { id: "save", kind: "tool", tool: "save", inputs: { order_id: "$.order.result.id" } },
    ] });
    expect(currentStep(s).autoRun).toBe(false); // no order_id: a form
    s = advanceWith(s, { input: { order_id: 7 }, result: { id: 7 } }, "order");
    s = goBack(s, "save");
    expect(currentStep(s)).toMatchObject({ stepId: "order", autoRun: false, previous: { input: { order_id: 7 } } });
    expect(s.context.order).toEqual({ input: { order_id: 7 }, selection: undefined });
  });

  it("can't go back past a write that already ran, or from a finished wizard", () => {
    __primeToolsForTest([tool("add_reason", "POST"), tool("save", "POST")]);
    let s = createWizard({ label: "x", steps: [
      { id: "reason", kind: "tool", tool: "add_reason" },
      { id: "save", kind: "tool", tool: "save" },
    ] });
    s = advanceWith(s, { input: {}, result: { ok: true } }, "reason");
    expect(currentStep(s).canGoBack).toBe(false);
    s = advanceWith(s, { input: {}, result: {} }, "save");
    expect(() => goBack(s)).toThrow("Cannot go back");
  });
});
