import { describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import { createFormController, createFormGuard } from "../core/form-controller";
import type { FormSpec, McpToolMeta } from "../core/types";

const tools: McpToolMeta[] = [
  {
    name: "refund",
    description: "Refund an order",
    inputSchema: {
      type: "object",
      properties: { order_id: { type: "integer" }, amount: { type: "number", minimum: 1 }, line_id: { type: "integer" } },
      required: ["order_id", "amount"],
    },
    _meta: { method: "POST", path: "/refund" },
  },
  { name: "lines", description: "", inputSchema: { type: "object", properties: { order_id: { type: "integer" } } }, _meta: { method: "GET", path: "/lines" } },
];
const spec: FormSpec = {
  tool: "refund",
  fields: [
    { name: "order_id", type: "integer" },
    { name: "amount", type: "number" },
    { name: "line_id", type: "select", source: { tool: "lines", value: "id", label: "id", params: { order_id: "$.order_id" } } },
  ],
};
const setup = () => configureMcpCore({ tools, views: {}, flows: {}, transport: async () => null });

describe("createFormController", () => {
  it("validates, confirms a write, then submits once and locks", async () => {
    await setup();
    const onSubmit = vi.fn();
    const form = createFormController({ spec, initial: { order_id: 7 }, guard: createFormGuard(onSubmit) });
    await form.submit();
    expect(form.get().error).toBe("Required: amount");
    form.setField("amount", -5);
    await form.submit();
    expect(form.get().error).toBe("amount must be at least 1");
    form.setField("amount", 5);
    await form.submit();
    expect(form.get()).toMatchObject({ confirming: true });
    expect(onSubmit).not.toHaveBeenCalled();
    await form.submit();
    expect(onSubmit).toHaveBeenCalledWith({ order_id: 7, amount: 5 }, { idempotencyKey: expect.any(String) });
    expect(form.get()).toMatchObject({ done: true, locked: true, confirming: false, error: null });
    await form.submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("an edit cancels the confirmation and clears dependent fields", async () => {
    await setup();
    const form = createFormController({ spec, initial: { order_id: 7, amount: 5, line_id: 1 }, guard: createFormGuard(vi.fn()) });
    await form.submit();
    expect(form.get().confirming).toBe(true);
    form.setField("order_id", 8);
    expect(form.get()).toMatchObject({ confirming: false, values: { order_id: 8, amount: 5 } });
  });

  it("keeps the idempotency key for a retry, and starts a new one after an edit", async () => {
    await setup();
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error("Timeout")).mockResolvedValue(undefined);
    const form = createFormController({ spec, initial: { order_id: 7, amount: 5 }, confirmWrites: false, allowResubmit: true, guard: createFormGuard(onSubmit) });
    await form.submit();
    expect(form.get().error).toBe("Timeout");
    await form.submit();
    form.setField("amount", 6);
    await form.submit();
    const keys = onSubmit.mock.calls.map(([, submit]) => submit.idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it("one guard blocks a second submit from a rebuilt form while the first runs", async () => {
    await setup();
    let finish!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const guard = createFormGuard(onSubmit);
    const options = { spec, initial: { order_id: 7, amount: 5 }, confirmWrites: false, guard };
    const first = createFormController(options);
    const running = first.submit();
    expect(first.get()).toMatchObject({ pending: true, locked: true });
    const rebuilt = createFormController({ ...options, initial: { order_id: 7, amount: 6 } });
    await rebuilt.submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    finish();
    await running;
  });
});
