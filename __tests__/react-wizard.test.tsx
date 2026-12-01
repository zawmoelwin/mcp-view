// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import type { McpToolMeta, ToolRequest } from "../core/types";
import { WizardRunner } from "../react/wizard";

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
  vi.unstubAllGlobals();
});

const tool = (name: string, method: string, params: string[], required: string[] = []): McpToolMeta => ({
  name,
  description: name,
  inputSchema: {
    type: "object",
    properties: Object.fromEntries(params.map((p) => [p, { type: p.endsWith("_id") ? "integer" : "string" }])),
    required,
  },
  _meta: { method, path: `/${name}` },
});

async function setup(respond: (req: ToolRequest) => unknown) {
  const calls: ToolRequest[] = [];
  await configureMcpCore({
    tools: [
      tool("get_order", "GET", ["order_id"], ["order_id"]),
      tool("update_carrier", "POST", ["order_id", "carrier"], ["order_id", "carrier"]),
    ],
    views: {},
    flows: {},
    transport: async (req) => (calls.push(req), respond(req)),
  });
  return calls;
}

const text = () => container.textContent ?? "";
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)!;

async function click(element: Element) {
  await act(async () => (element as HTMLElement).click());
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("WizardRunner", () => {
  it("runs a procedure: auto-runs the complete read, picks a row, then asks only for the unwired input", async () => {
    const calls = await setup((req) =>
      req.tool === "get_order" ? { id: 7, lines: [{ id: 1, sku: "SKU-1" }, { id: 2, sku: "SKU-2" }] } : { ok: true },
    );
    const onDone = vi.fn();
    const intent = { procedure: [
      { id: "order", tool: "get_order", kind: "tool" as const },
      { id: "line", tool: "get_order", kind: "select" as const, from: "$.order.result.lines" },
      { id: "apply", tool: "update_carrier", inputs: { order_id: "$.order.result.id" } },
    ], params: { order_id: 7 } };
    await act(async () => root.render(<WizardRunner intent={intent} onDone={onDone} />));

    // The read had its required order_id, so it ran without a form.
    expect(calls.map((c) => c.path)).toEqual(["/get_order"]);
    expect(text()).toContain("SKU-1"); // the order's result view, then the line picker

    await click(container.querySelectorAll('input[type="radio"]')[1]);
    await click(button("Next"));

    // order_id comes from step 1: shown read-only under "Also sent", not as an editable field.
    const legends = [...container.querySelectorAll("legend")].map((l) => l.textContent);
    expect(legends).toEqual(["carrier *", "Also sent"]);
    await type(container.querySelector("fieldset input")!, "UPS");
    await click(button("Submit"));
    expect(text()).toContain("This can change data");
    await click(button("Confirm"));

    expect(calls[1]).toMatchObject({ path: "/update_carrier", input: { order_id: 7, carrier: "UPS" } });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0][0].context.apply.result).toEqual({ ok: true });
  });

  it("shows a complete single read as its view, and a form when a required input is missing", async () => {
    const calls = await setup(() => ({ id: 7, status: "open" }));
    await act(async () => root.render(<WizardRunner key="a" intent={{ tool_name: "get_order", params: { order_id: 7 } }} />));
    expect(calls).toHaveLength(1);
    expect(container.querySelector("form")).toBeNull();
    expect(text()).toContain('"status": "open"');

    await act(async () => root.render(<WizardRunner key="b" intent={{ tool_name: "get_order" }} />));
    expect(calls).toHaveLength(1);
    expect(container.querySelector("legend")?.textContent).toBe("order_id *");
  });

  it("cancels its in-flight call on unmount, e.g. at logout", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    await configureMcpCore({
      tools: [tool("get_order", "GET", ["order_id"], ["order_id"])], views: {}, flows: {},
      transport: (_req, context) => (signals.push(context.signal), new Promise(() => {})),
    });
    await act(async () => root.render(<WizardRunner intent={{ tool_name: "get_order", params: { order_id: 7 } }} />));
    expect(signals).toHaveLength(1);
    await act(async () => root.unmount());
    expect(signals[0]?.aborted).toBe(true);
    root = createRoot(container); // afterEach unmounts again
  });

  it("refuses a procedure that writes before its last step", async () => {
    await setup(() => null);
    const intent = { procedure: [{ tool: "update_carrier" }, { tool: "get_order" }] };
    await act(async () => root.render(<WizardRunner intent={intent} />));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("can change data");
  });

  it("goes back to an answered step with its answer, and runs the new one forward", async () => {
    const calls = await setup((req) => (req.tool === "get_order" ? { id: req.input.order_id } : { ok: true }));
    const intent = { procedure: [
      { id: "order", tool: "get_order" },
      { id: "apply", tool: "update_carrier", inputs: { order_id: "$.order.result.id" } },
    ] };
    await act(async () => root.render(<WizardRunner intent={intent} />));
    expect(container.querySelector("button")?.textContent).not.toBe("Back");
    await type(container.querySelector("fieldset input")!, "7");
    await click(button("Next"));
    expect(text()).toContain("carrier");

    await click(button("Back"));
    const orderInput = container.querySelector<HTMLInputElement>("fieldset input")!;
    expect(orderInput.value).toBe("7"); // the earlier answer
    await type(orderInput, "8");
    await click(button("Next"));
    expect(calls.map((c) => c.input)).toEqual([{ order_id: 7 }, { order_id: 8 }]);
    await type(container.querySelector("fieldset input")!, "UPS");
    await click(button("Submit"));
    await click(button("Confirm"));
    expect(calls.at(-1)).toMatchObject({ tool: "update_carrier", input: { order_id: 8, carrier: "UPS" } });
  });

  it("hides Back while a form's write is in flight, and offers it again once it fails", async () => {
    let fail!: (error: Error) => void;
    await setup((req) => (req.tool === "get_order" ? { id: 7 } : new Promise((_, reject) => (fail = reject))));
    const intent = { procedure: [
      { id: "order", tool: "get_order" },
      { id: "apply", tool: "update_carrier", inputs: { order_id: "$.order.result.id" } },
    ] };
    await act(async () => root.render(<WizardRunner intent={intent} />));
    await type(container.querySelector("fieldset input")!, "7");
    await click(button("Next"));
    expect(button("Back")).toBeDefined();
    await type(container.querySelector("fieldset input")!, "UPS");
    await click(button("Submit"));
    await click(button("Confirm"));
    expect(button("Back")).toBeUndefined(); // the write is running

    await act(async () => fail(new Error("503")));
    expect(text()).toContain("503");
    expect(button("Back")).toBeDefined();
  });

  it("freezes an unfinished runner when a newer one mounts", async () => {
    await setup(() => ({ id: 7 }));
    const first = <WizardRunner key="a" intent={{ tool_name: "get_order" }} />;
    await act(async () => root.render(<>{first}</>));
    const [older] = container.querySelectorAll<HTMLFieldSetElement>(":scope > fieldset");
    expect(older.disabled).toBe(false);

    await act(async () => root.render(<>{first}<WizardRunner key="c" intent={{ tool_name: "get_order" }} /></>));
    const [frozen, newest] = container.querySelectorAll<HTMLFieldSetElement>(":scope > fieldset");
    expect(frozen.disabled).toBe(true);
    expect(frozen.querySelector("input")!.matches(":disabled")).toBe(true);
    expect(frozen.textContent).toContain("a newer request replaced this one");
    expect(newest.disabled).toBe(false);
  });
});
