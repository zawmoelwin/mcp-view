// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import type { McpToolMeta, ToolRequest } from "../core/types";
import { configureMcpReact } from "../react/registry";
import { useWizard, WizardRunner, type WizardComponents } from "../react/wizard";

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

const tool = (name: string, method: string, required: string[] = []): McpToolMeta => ({
  name, description: name, _meta: { method, path: `/${name}` },
  inputSchema: { type: "object", properties: { order_id: { type: "integer" }, carrier: { type: "string" } }, required },
});
async function setup(respond: (req: ToolRequest) => unknown) {
  const calls: ToolRequest[] = [];
  await configureMcpCore({
    tools: [tool("get_order", "GET", ["order_id"]), tool("update_carrier", "POST", ["order_id", "carrier"])],
    views: {}, flows: {},
    transport: async (req) => (calls.push(req), respond(req)),
  });
  return calls;
}
const procedure = { procedure: [
  { id: "order", tool: "get_order", kind: "tool" as const },
  { id: "line", tool: "get_order", kind: "select" as const, from: "$.order.result.lines", label: "{sku} × {qty}" },
  { id: "apply", tool: "update_carrier", inputs: { order_id: "$.order.result.id" } },
], params: { order_id: 7 } };
const order = { id: 7, lines: [{ sku: "A", qty: 2 }, { sku: "B", qty: 1 }] };
const text = () => container.textContent ?? "";
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
const click = (element: Element) => act(async () => (element as HTMLElement).click());

describe("useWizard: your own wizard UI, the same rules", () => {
  let wizard: ReturnType<typeof useWizard>;
  function Stepper({ onDone }: { onDone: () => void }) {
    wizard = useWizard(procedure, { onDone });
    const { step } = wizard;
    return (
      <section>
        <h2>{wizard.done ? "Finished" : `Step ${wizard.state!.stepIndex + 1}/${wizard.state!.flow.steps.length}`}</h2>
        {wizard.results.map(({ stepId, View, toolName, input, result }) => <View key={stepId} toolName={toolName} input={input} result={result} />)}
        {wizard.loading && <i>loading</i>}
        {step?.kind === "select" && step.selectLabels!.map((label, i) => (
          <button key={i} onClick={() => wizard.pick(step.selectFrom![i])}>{label}</button>
        ))}
        {step?.form && <button onClick={() => void wizard.submit({ order_id: 7, carrier: "UPS" }, { idempotencyKey: "k1" })}>Send</button>}
        {wizard.canGoBack && <button onClick={wizard.back}>Back</button>}
      </section>
    );
  }

  it("runs reads by itself, picks, submits once, and keeps Back out of a running write", async () => {
    let finish!: (value: unknown) => void;
    const calls = await setup((req) => (req.tool === "get_order" ? order : new Promise((resolve) => (finish = resolve))));
    const onDone = vi.fn();
    await act(async () => root.render(<Stepper onDone={onDone} />));
    expect(calls.map((c) => c.tool)).toEqual(["get_order"]); // the read ran by itself, once
    expect(text()).toContain("Step 2/3");

    await click(button("A × 2")!); // the step's label template
    expect(text()).toContain("Step 3/3");
    expect(button("Back")).toBeDefined();

    await click(button("Send")!);
    expect(calls.at(-1)).toMatchObject({ tool: "update_carrier", input: { order_id: 7, carrier: "UPS" }, idempotencyKey: "k1" });
    expect(wizard.submitting).toBe(true);
    expect(button("Back")).toBeUndefined();
    act(() => wizard.back()); // refused while the write runs
    expect(text()).toContain("Step 3/3");

    await act(async () => finish({ ok: true }));
    expect(text()).toContain("Finished");
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("freezes when a newer wizard mounts: its actions stop working", async () => {
    await setup(() => order);
    const stepper = <Stepper key="a" onDone={() => {}} />;
    await act(async () => root.render(<>{stepper}</>));
    expect(wizard.frozen).toBe(false);
    await act(async () => root.render(<>{stepper}<WizardRunner key="b" intent={{ tool_name: "get_order" }} /></>));
    expect(wizard.frozen).toBe(true);
    expect(wizard.canGoBack).toBe(false);
    await act(async () => wizard.pick(order.lines[0]));
    expect(wizard.state!.stepIndex).toBe(1); // still on the select step
  });

  it("reports an intent it can't run instead of throwing", async () => {
    await setup(() => null);
    function Bad() {
      const w = useWizard({ procedure: [{ tool: "update_carrier" }, { tool: "get_order" }] });
      return <p>{w.error}</p>;
    }
    await act(async () => root.render(<Bad />));
    expect(text()).toContain("can change data");
  });
});

describe("WizardRunner pieces", () => {
  const Picker: WizardComponents["SelectStep"] = ({ step, onPick }) => (
    <div className="my-picker">{step.selectLabels!.map((label, i) => <button key={i} onClick={() => onPick(step.selectFrom![i])}>pick {label}</button>)}</div>
  );
  const Back: WizardComponents["Back"] = ({ onBack }) => <button onClick={onBack}>← Previous</button>;

  it("replaces pieces app-wide, and per runner over that", async () => {
    await setup((req) => (req.tool === "get_order" ? order : { ok: true }));
    configureMcpReact({ wizard: { SelectStep: Picker, Back } });
    await act(async () => root.render(<WizardRunner intent={procedure} />));
    expect(container.querySelector(".my-picker")).not.toBeNull();
    await click(button("pick B × 1")!);
    expect(button("← Previous")).toBeDefined();
    expect(container.querySelector("form")).not.toBeNull(); // the default Form (ToolForm) is kept

    const Frame: WizardComponents["Frame"] = ({ children, frozen }) => <article data-frozen={frozen}>{children}</article>;
    await act(async () => root.render(<WizardRunner key="2" intent={procedure} components={{ Frame, Back: () => <button>Go back</button> }} />));
    expect(container.querySelector("article")).not.toBeNull();
    expect(container.querySelector(".my-picker")).not.toBeNull(); // app-wide piece still used
    await click(button("pick A × 2")!);
    expect(button("Go back")).toBeDefined(); // the prop wins over the app-wide Back
  });
});
