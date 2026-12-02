import { describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import type { McpToolMeta, ToolRequest } from "../core/types";
import { createWizardController } from "../core/wizard-controller";

const tool = (name: string, method: string, params: string[]): McpToolMeta => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: Object.fromEntries(params.map((p) => [p, { type: "string" }])), required: params },
  _meta: { method, path: `/${name}` },
});

async function setup(respond: (req: ToolRequest, signal?: AbortSignal) => unknown) {
  const calls: ToolRequest[] = [];
  await configureMcpCore({
    tools: [tool("get_order", "GET", ["order_id"]), tool("update_carrier", "POST", ["order_id", "carrier"])],
    views: {},
    flows: {},
    transport: async (req, { signal }) => (calls.push(req), respond(req, signal)),
  });
  return calls;
}

const settle = () => new Promise((resolve) => setTimeout(resolve));
// A transport call that waits for the test, and rejects when its signal aborts.
function deferred() {
  const pending: { resolve: (value: unknown) => void }[] = [];
  const respond = (_req: ToolRequest, signal?: AbortSignal) =>
    new Promise((resolve, reject) => {
      pending.push({ resolve });
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
  return { pending, respond };
}

const procedure = {
  procedure: [
    { id: "order", tool: "get_order", kind: "tool" as const },
    { id: "line", tool: "get_order", kind: "select" as const, from: "$.order.result.lines" },
    { id: "apply", tool: "update_carrier", inputs: { order_id: "$.order.result.id" } },
  ],
  params: { order_id: "7" },
};

describe("createWizardController", () => {
  it("runs the automatic read on start, then picks and submits; onDone fires once", async () => {
    const calls = await setup((req) => (req.tool === "get_order" ? { id: "7", lines: [{ id: 1 }, { id: 2 }] } : { ok: true }));
    const onDone = vi.fn();
    const wizard = createWizardController(procedure, { onDone });
    const seen: string[] = [];
    wizard.subscribe(() => seen.push(wizard.get().step?.stepId ?? "done"));
    expect(calls).toHaveLength(0); // nothing runs before start()
    wizard.start();
    expect(wizard.get().loading).toBe(true);
    await settle();
    expect(wizard.get()).toMatchObject({ loading: false, step: { stepId: "line", kind: "select" } });
    expect(wizard.get().results).toEqual([{ stepId: "order", toolName: "get_order", input: { order_id: "7" }, result: { id: "7", lines: [{ id: 1 }, { id: 2 }] } }]);
    wizard.pick({ id: 2 });
    expect(wizard.get().step?.stepId).toBe("apply");
    await wizard.submit({ order_id: "7", carrier: "UPS" }, { idempotencyKey: "k" });
    expect(wizard.get().done).toBe(true);
    wizard.pick({ id: 1 });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.tool)).toEqual(["get_order", "update_carrier"]);
    expect(seen.at(-1)).toBe("done");
  });

  it("start, stop, start (StrictMode) applies one result", async () => {
    const { pending, respond } = deferred();
    const calls = await setup(respond);
    const wizard = createWizardController(procedure);
    wizard.start();
    wizard.stop();
    wizard.start();
    await settle();
    // The first run was cancelled before it reached the transport.
    expect(calls).toHaveLength(1);
    pending[0].resolve({ id: "7", lines: [] });
    await settle();
    expect(wizard.get().results).toHaveLength(1);
    expect(wizard.get().step?.stepId).toBe("line");
  });

  it("stop cancels the call in flight, so its result never lands", async () => {
    const { pending, respond } = deferred();
    await setup(respond);
    const wizard = createWizardController(procedure);
    wizard.start();
    await settle();
    wizard.stop();
    pending[0].resolve({ id: "7", lines: [] });
    await settle();
    expect(wizard.get().results).toEqual([]);
  });

  it("shows a failed read and runs it again on retry", async () => {
    let fail = true;
    await setup(() => {
      if (fail) throw new Error("Server down");
      return { id: "7", lines: [] };
    });
    const wizard = createWizardController(procedure);
    wizard.start();
    await settle();
    expect(wizard.get()).toMatchObject({ loading: false, loadError: "Server down", step: { stepId: "order" } });
    fail = false;
    wizard.retry();
    await settle();
    expect(wizard.get()).toMatchObject({ loadError: null, step: { stepId: "line" } });
  });

  it("blocks Back while a submit runs", async () => {
    const { pending, respond } = deferred();
    await setup((req, signal) => (req.tool === "get_order" ? { id: "7", lines: [{ id: 1 }] } : respond(req, signal)));
    const wizard = createWizardController(procedure);
    wizard.start();
    await settle();
    wizard.pick({ id: 1 });
    expect(wizard.get().canGoBack).toBe(true);
    const submitting = wizard.submit({ order_id: "7", carrier: "UPS" }, { idempotencyKey: "k" });
    await settle();
    expect(wizard.get()).toMatchObject({ submitting: true, canGoBack: false });
    wizard.back();
    expect(wizard.get().step?.stepId).toBe("apply");
    pending[0].resolve({ ok: true });
    await submitting;
    expect(wizard.get().done).toBe(true);
  });

  it("freezes an unfinished wizard when a newer one starts", async () => {
    await setup(() => ({ id: "7", lines: [{ id: 1 }] }));
    const older = createWizardController(procedure);
    older.start();
    await settle();
    const newer = createWizardController(procedure);
    newer.start();
    expect(older.get()).toMatchObject({ frozen: true, canGoBack: false });
    older.pick({ id: 1 });
    expect(older.get().step?.stepId).toBe("line");
    expect(newer.get().frozen).toBe(false);
    older.stop();
    newer.stop();
  });

  it("reports a refused intent instead of throwing", () => {
    const wizard = createWizardController({
      procedure: [
        { id: "a", tool: "update_carrier" },
        { id: "b", tool: "get_order" },
      ],
    });
    expect(wizard.get()).toMatchObject({ state: null, step: null });
    expect(wizard.get().error).toMatch(/write/i);
  });
});
