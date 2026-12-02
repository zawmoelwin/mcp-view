// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, reactive, resolveComponent, type App } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import type { FormSpec, McpToolMeta, ToolRequest } from "../core/types";
import { configureMcpVue, McpView, ToolForm, WizardRunner } from "../vue";
import type { FieldComponentProps } from "../core/types";

let app: App | undefined;
let container: HTMLDivElement;

afterEach(() => {
  app?.unmount();
  app = undefined;
  container?.remove();
});

function mount(render: () => ReturnType<typeof h>) {
  container = document.createElement("div");
  document.body.appendChild(container);
  app = createApp({ render });
  app.mount(container);
}

const settle = () => vi.waitFor(() => new Promise((resolve) => setTimeout(resolve)));
const text = () => container.textContent ?? "";
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label)!;
async function click(element: Element) {
  (element as HTMLElement).click();
  await settle();
}
async function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}
const submit = async () => {
  container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
};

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
      tool("save", "POST", []), // no declared params: forms are checked by their own field types
    ],
    views: {},
    flows: {},
    transport: async (req) => (calls.push(req), respond(req)),
  });
  return calls;
}

describe("Vue ToolForm validation", () => {
  it("submits an untouched required checkbox as false, and blocks a value below the minimum", async () => {
    await setup(() => null);
    const onSubmit = vi.fn();
    const spec: FormSpec = {
      tool: "save",
      fields: [
        { name: "amount", type: "number", required: true, minimum: 1 },
        { name: "notify", type: "boolean", required: true },
      ],
    };
    mount(() => h(ToolForm, { spec, initial: { amount: -5 }, confirmWrites: false, onSubmit }));
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(text()).toContain("amount must be at least 1");
    await type(container.querySelector('input[type="number"]')!, "3");
    await submit();
    expect(onSubmit).toHaveBeenCalledWith({ amount: 3, notify: false }, { idempotencyKey: expect.any(String) });
  });
});

describe("Vue ToolForm", () => {
  const spec: FormSpec = { tool: "update_carrier", fields: [{ name: "carrier", type: "text", required: true }] };

  it("confirms a write, shows unseen values, then locks after success", async () => {
    await setup(() => null);
    const onSubmit = vi.fn();
    mount(() => h(ToolForm, { spec, initial: { order_id: 7 }, onSubmit }));
    expect([...container.querySelectorAll("dt")].map((d) => d.textContent)).toEqual(["order_id"]);

    await submit();
    expect(text()).toContain("Required: carrier");
    await type(container.querySelector("fieldset input")!, "UPS");
    await submit();
    expect(text()).toContain("This can change data");
    expect(onSubmit).not.toHaveBeenCalled();
    await click(button("Confirm"));
    expect(onSubmit).toHaveBeenCalledWith({ order_id: 7, carrier: "UPS" }, { idempotencyKey: expect.any(String) });
    expect(text()).toContain("Submitted");
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("keeps blocking submits when the prefill changes mid-submit", async () => {
    await setup(() => null);
    let finish!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const props = reactive({ initial: { order_id: 1, carrier: "UPS" } as Record<string, unknown> });
    mount(() => h(ToolForm, { spec, initial: props.initial, confirmWrites: false, onSubmit }));
    await submit();
    props.initial = { order_id: 1, carrier: "DHL" }; // remounts the inner form
    await nextTick();
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    finish();
  });
});

describe("Vue WizardRunner", () => {
  it("auto-runs the complete read, picks a row, then asks only for the unwired input", async () => {
    const calls = await setup((req) =>
      req.tool === "get_order" ? { id: 7, lines: [{ id: 1, sku: "SKU-1" }, { id: 2, sku: "SKU-2" }] } : { ok: true },
    );
    const onDone = vi.fn();
    const intent = { procedure: [
      { id: "order", tool: "get_order", kind: "tool" as const },
      { id: "line", tool: "get_order", kind: "select" as const, from: "$.order.result.lines" },
      { id: "apply", tool: "update_carrier", inputs: { order_id: "$.order.result.id" } },
    ], params: { order_id: 7 } };
    mount(() => h(WizardRunner, { intent, onDone }));
    await settle();

    expect(calls.map((c) => c.path)).toEqual(["/get_order"]);
    expect(text()).toContain("SKU-1");
    await click(container.querySelectorAll('input[type="radio"]')[1]);
    await click(button("Next"));

    expect([...container.querySelectorAll("legend")].map((l) => l.textContent)).toEqual(["carrier *", "Also sent"]);
    await type(container.querySelector("fieldset input")!, "UPS");
    await click(button("Submit"));
    await click(button("Confirm"));

    expect(calls[1]).toMatchObject({ path: "/update_carrier", input: { order_id: 7, carrier: "UPS" } });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("cancels its in-flight call on unmount", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    await configureMcpCore({
      tools: [tool("get_order", "GET", ["order_id"], ["order_id"])], views: {}, flows: {},
      transport: (_req, context) => (signals.push(context.signal), new Promise(() => {})),
    });
    mount(() => h(WizardRunner, { intent: { tool_name: "get_order", params: { order_id: 7 } } }));
    await settle();
    expect(signals).toHaveLength(1);
    app!.unmount();
    app = undefined;
    expect(signals[0]?.aborted).toBe(true);
  });

  it("goes back to the picked row and keeps the pick", async () => {
    await setup((req) => (req.tool === "get_order" ? { id: 7, lines: [{ id: 1, sku: "SKU-1" }, { id: 2, sku: "SKU-2" }] } : null));
    const intent = { procedure: [
      { id: "order", tool: "get_order", kind: "tool" as const },
      { id: "line", tool: "get_order", kind: "select" as const, from: "$.order.result.lines" },
      { id: "apply", tool: "update_carrier", inputs: { order_id: "$.order.result.id" } },
    ], params: { order_id: 7 } };
    mount(() => h(WizardRunner, { intent }));
    await settle();
    await click(container.querySelectorAll('input[type="radio"]')[1]);
    await click(button("Next"));
    await click(button("Back"));
    const radios = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect([...radios].map((r) => r.checked)).toEqual([false, true]);
    expect(button("Back")).toBeUndefined(); // only the auto-run read is behind it
  });

  it("hides Back while a form's write is in flight, and offers it again once it fails", async () => {
    let fail!: (error: Error) => void;
    await setup((req) => (req.tool === "get_order" ? { id: 7 } : new Promise((_, reject) => (fail = reject))));
    const intent = { procedure: [
      { id: "order", tool: "get_order" },
      { id: "apply", tool: "update_carrier", inputs: { order_id: "$.order.result.id" } },
    ] };
    mount(() => h(WizardRunner, { intent }));
    await settle();
    await type(container.querySelector("fieldset input")!, "7");
    await click(button("Next"));
    expect(button("Back")).toBeDefined();
    await type(container.querySelector("fieldset input")!, "UPS");
    await click(button("Submit"));
    await click(button("Confirm"));
    expect(button("Back")).toBeUndefined(); // the write is running

    fail(new Error("503"));
    await settle();
    expect(text()).toContain("503");
    expect(button("Back")).toBeDefined();
  });

  it("refuses a procedure that writes before its last step", async () => {
    await setup(() => null);
    mount(() => h(WizardRunner, { intent: { procedure: [{ tool: "update_carrier" }, { tool: "get_order" }] } }));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("can change data");
  });
});

describe("Vue WizardRunner superseding", () => {
  it("freezes an unfinished runner when a newer one mounts", async () => {
    await setup(() => ({ id: 7 }));
    const shown = reactive([{ key: "a" }]);
    mount(() => h("div", shown.map(({ key }) => h(WizardRunner, { key, intent: { tool_name: "get_order" } }))));
    await settle();
    const runners = () => [...container.querySelectorAll<HTMLFieldSetElement>("div > fieldset")];
    expect(runners()[0].disabled).toBe(false);

    shown.push({ key: "b" });
    await settle();
    const [older, newest] = runners();
    expect(older.disabled).toBe(true);
    expect(older.querySelector("input")!.matches(":disabled")).toBe(true);
    expect(older.textContent).toContain("a newer request replaced this one");
    expect(newest.disabled).toBe(false);
  });
});

describe("McpView plugin", () => {
  it("registers the components globally and configures the views", async () => {
    await setup(() => ({ id: 7 }));
    const OrderView = { props: ["result"], render: () => h("p", "custom order view") };
    const intent = { procedure: [{ tool: "get_order", view: "OrderView" }], params: { order_id: 7 } };
    container = document.createElement("div");
    document.body.appendChild(container);
    app = createApp({ render: () => h(resolveComponent("McpWizardRunner"), { intent }) });
    app.use(McpView, { components: { OrderView } });
    expect(app.component("McpToolForm")).toBe(ToolForm);
    app.mount(container);
    await settle();
    expect(text()).toBe("custom order view");
  });
});

describe("Vue field registry", () => {
  it("renders a registered component for its field type, with the source's capabilities", async () => {
    await setup(() => [{ id: "x" }]);
    const seen: FieldComponentProps[] = [];
    const MyMultiSelect = defineComponent({
      props: ["field", "value", "values", "onChange", "missing", "canSearch", "canPage", "load"],
      setup(props) {
        seen.push(props as FieldComponentProps);
        return () => h("button", { type: "button", onClick: () => props.onChange(["x"]) }, "pick");
      },
    });
    configureMcpVue({ fields: { multiselect: MyMultiSelect } });
    const onSubmit = vi.fn();
    const spec: FormSpec = { tool: "save", fields: [
      { name: "picks", type: "multiselect", source: { tool: "get_order", value: "id", label: "id", search: "order_id" } },
    ] };
    try {
      mount(() => h(ToolForm, { spec, confirmWrites: false, onSubmit }));
      expect(seen[0]).toMatchObject({ canSearch: true, canPage: false, missing: [] });
      await click(button("pick"));
      await submit();
      expect(onSubmit).toHaveBeenCalledWith({ picks: ["x"] }, { idempotencyKey: expect.any(String) });
    } finally {
      configureMcpVue({});
    }
  });
});

describe("Vue field registry: scalar types", () => {
  it("renders registered text and integer components", async () => {
    await setup(() => null);
    const Box = (kind: string) => defineComponent({
      props: ["field", "value", "values", "onChange", "missing", "canSearch", "canPage", "searchRequired", "filters", "load"],
      setup: (props) => () => h("input", { "data-custom": `${kind}:${props.field.name}`, onInput: (e: Event) => props.onChange((e.target as HTMLInputElement).value) }),
    });
    configureMcpVue({ fields: { text: Box("text"), integer: Box("integer") } });
    const onSubmit = vi.fn();
    try {
      mount(() => h(ToolForm, { spec: { tool: "save", fields: [
        { name: "carrier", type: "text" }, { name: "order_id", type: "integer" }, { name: "note", type: "json" },
      ] }, confirmWrites: false, onSubmit }));
      expect([...container.querySelectorAll("[data-custom]")].map((e) => e.getAttribute("data-custom"))).toEqual(["text:carrier", "integer:order_id"]);
      expect(container.querySelector("textarea")).not.toBeNull(); // json: not registered, built-in
      await type(container.querySelector("[data-custom='text:carrier']")!, "UPS");
      await submit();
      expect(onSubmit).toHaveBeenCalledWith({ carrier: "UPS" }, { idempotencyKey: expect.any(String) });
    } finally {
      configureMcpVue({});
    }
  });
});

describe("Vue source filters", () => {
  it("narrows a source's options with the filters its tool declares", async () => {
    const queries: Record<string, unknown>[] = [];
    await configureMcpCore({
      tools: [{ name: "orders", description: "", _meta: { method: "GET", path: "/orders" },
        inputSchema: { type: "object", properties: { status: { type: "string", enum: ["open", "held"] } } } }],
      views: {}, flows: {},
      transport: async (req) => (queries.push(req.query), [{ id: 1 }]),
    });
    const spec: FormSpec = { tool: "orders", fields: [{ name: "order", type: "select", source: { tool: "orders", value: "id", label: "id" } }] };
    mount(() => h(ToolForm, { spec, onSubmit: vi.fn() }));
    await settle();
    expect(queries).toEqual([{}]);
    await click(container.querySelectorAll('fieldset[aria-label="Filter order"] input[type="radio"]')[1]!); // held
    await vi.waitFor(() => expect(queries.at(-1)).toEqual({ status: "held" }), { timeout: 1000 });
  });

  it("clears an optional single select back to unset; a filter's Clear lists unfiltered again", async () => {
    const queries: Record<string, unknown>[] = [];
    await configureMcpCore({
      tools: [{ name: "orders", description: "", _meta: { method: "GET", path: "/orders" },
        inputSchema: { type: "object", properties: { status: { type: "string", enum: ["open", "held"] } } } }],
      views: {}, flows: {},
      transport: async (req) => (queries.push(req.query), [{ id: 1 }]),
    });
    const spec: FormSpec = { tool: "orders", fields: [
      { name: "order", type: "select", source: { tool: "orders", value: "id", label: "id" } },
      { name: "size", type: "select", required: true, options: [{ value: "s", label: "S" }] },
    ] };
    mount(() => h(ToolForm, { spec, onSubmit: vi.fn() }));
    await settle();
    const clear = (label: string) => container.querySelector(`button[aria-label="Clear ${label}"]`);
    await click(container.querySelectorAll('fieldset[aria-label="Filter order"] input[type="radio"]')[1]!); // held
    await vi.waitFor(() => expect(queries.at(-1)).toEqual({ status: "held" }), { timeout: 1000 });
    await click(clear("status")!);
    await vi.waitFor(() => expect(queries.at(-1)).toEqual({}), { timeout: 1000 });
    expect(clear("status")).toBeNull();
    await click(container.querySelector('input[type="radio"][name="size"]')!);
    expect(clear("size")).toBeNull(); // required: no way back to unset
  });
});

