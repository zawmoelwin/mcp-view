import { describe, expect, it } from "vitest";

import { advanceWith, createWizard, currentStep, isDone } from "../core/wizard";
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

  it("prefills step inputs from a mapper artifact", () => {
    const s = createWizard(carrierFlow, {}, {
      steps: {
        order: { order_id: 42 },
      },
    });
    expect(currentStep(s).inputs).toMatchObject({ order_id: 42 });
    expect(currentStep(s).prefillInputs).toEqual({ order_id: 42 });
    expect(currentStep(s).hasPrefill).toBe(true);
  });

  it("lets explicit flow refs override mapper prefill for dependency wiring", () => {
    let s = createWizard(carrierFlow, {}, {
      steps: {
        apply: { order_id: 999, carrier: "bad-prefill" },
      },
    });
    s = advanceWith(s, { input: { order_id: 7 }, result: { id: 7, lines: [{ id: 11 }] } });
    s = advanceWith(s, { selection: { id: 11 } });
    const cs = currentStep(s);
    expect(cs.inputs).toEqual({ order_id: 7, carrier: { id: 11 } });
    // Every prefill key on this step is wired by the flow, so nothing is reviewable.
    expect(cs.prefillInputs).toEqual({});
    expect(cs.hasPrefill).toBe(false);
  });

  it("excludes only wired keys from prefillInputs, keeping unwired ones reviewable", () => {
    const flow: FlowDef = {
      label: "x",
      steps: [
        { id: "order", kind: "tool", tool: "get_order" },
        { id: "line", kind: "select", from: "$.order.result.lines" },
        {
          id: "apply",
          kind: "tool",
          tool: "update_orders_carrier",
          inputs: { order_id: "$.order.result.id" }, // carrier is NOT wired
        },
      ],
    };
    let s = createWizard(flow, {}, { steps: { apply: { order_id: 999, carrier: "prefilled" } } });
    s = advanceWith(s, { input: { order_id: 7 }, result: { id: 7, lines: [{ id: 11 }] } });
    s = advanceWith(s, { selection: { id: 11 } });
    const cs = currentStep(s);
    expect(cs.inputs).toMatchObject({ order_id: 7, carrier: "prefilled" });
    expect(cs.prefillInputs).toEqual({ carrier: "prefilled" });
    expect(cs.hasPrefill).toBe(true);
  });

  it("keeps explicit caller params over mapper prefill params", () => {
    const s = createWizard(carrierFlow, { order_id: 1 }, { params: { order_id: 2 } });
    expect(s.context.params.input).toEqual({ order_id: 1 });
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
});
