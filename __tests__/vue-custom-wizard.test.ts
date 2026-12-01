// @vitest-environment jsdom
import { createApp, defineComponent, h, type App } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import type { McpToolMeta, ToolRequest } from "../core/types";
import { configureMcpVue, useWizard, WizardRunner } from "../vue";

let app: App | undefined;
let container: HTMLDivElement;
afterEach(() => {
  app?.unmount();
  app = undefined;
  container?.remove();
  configureMcpVue({});
});
function mount(render: () => ReturnType<typeof h>) {
  container = document.createElement("div");
  document.body.appendChild(container);
  app = createApp({ render });
  app.mount(container);
}
const settle = () => new Promise((resolve) => setTimeout(resolve));
const text = () => container.textContent ?? "";
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
async function click(element: Element) {
  (element as HTMLElement).click();
  await settle();
}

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

describe("Vue useWizard and WizardRunner pieces", () => {
  it("drives a custom wizard with the same rules", async () => {
    let finish!: (value: unknown) => void;
    const calls = await setup((req) => (req.tool === "get_order" ? order : new Promise((resolve) => (finish = resolve))));
    const onDone = vi.fn();
    let w!: ReturnType<typeof useWizard>;
    const Stepper = defineComponent(() => {
      w = useWizard(procedure, { onDone });
      return () => h("section", [
        h("h2", w.done ? "Finished" : `Step ${w.state!.stepIndex + 1}`),
        ...(w.step?.kind === "select" ? w.step.selectLabels!.map((label, i) => h("button", { onClick: () => w.pick(w.step!.selectFrom![i]) }, label)) : []),
        w.step?.form && h("button", { onClick: () => void w.submit({ order_id: 7, carrier: "UPS" }, { idempotencyKey: "k1" }) }, "Send"),
        w.canGoBack && h("button", { onClick: w.back }, "Back"),
      ]);
    });
    mount(() => h(Stepper));
    await settle();
    expect(calls.map((c) => c.tool)).toEqual(["get_order"]);
    await click(button("A × 2")!);
    expect(text()).toContain("Step 3");
    await click(button("Send")!);
    expect(w.submitting).toBe(true);
    expect(button("Back")).toBeUndefined();
    w.back();
    expect(w.state!.stepIndex).toBe(2);
    finish({ ok: true });
    await settle();
    expect(text()).toContain("Finished");
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("replaces pieces app-wide, and per runner over that", async () => {
    await setup((req) => (req.tool === "get_order" ? order : { ok: true }));
    const Picker = defineComponent({
      props: { step: { type: Object, required: true }, onPick: { type: Function, required: true } },
      setup: (props) => () => h("div", { class: "my-picker" }, (props.step.selectLabels as string[]).map((label, i) =>
        h("button", { onClick: () => props.onPick((props.step.selectFrom as unknown[])[i]) }, `pick ${label}`))),
    });
    const Back = defineComponent({ props: { onBack: Function }, setup: (props) => () => h("button", { onClick: props.onBack }, "← Previous") });
    configureMcpVue({ wizard: { SelectStep: Picker, Back } });
    const GoBack = defineComponent({ props: { onBack: Function }, setup: () => () => h("button", "Go back") });
    mount(() => h(WizardRunner, { intent: procedure, components: { Back: GoBack } }));
    await settle();
    expect(container.querySelector(".my-picker")).not.toBeNull();
    await click(button("pick B × 1")!);
    expect(button("Go back")).toBeDefined(); // the prop wins over the app-wide Back
    expect(container.querySelector("form")).not.toBeNull(); // the default Form (ToolForm)
  });
});
