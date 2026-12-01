import { afterEach, describe, expect, it, vi } from "vitest";

import { configureMcpCore, loadMcpTools, resultForModel } from "../core/config";
import { executeTool } from "../core/executor";
import type { AuthProvider, McpToolMeta, ToolRequest, Transport } from "../core/types";

const tool: McpToolMeta = {
  name: "update_order",
  description: "Update an order",
  inputSchema: {
    type: "object",
    properties: {
      order_id: { type: "string", _in: "path" },
      status: { type: "string", _in: "body" },
      verbose: { type: "boolean", _in: "query" },
    },
  },
  _meta: { method: "PATCH", path: "/api/v1/orders/{order_id}" },
};

function setup(stripPathPrefix?: string) {
  const calls: ToolRequest[] = [];
  vi.stubGlobal("fetch", async (url: string) =>
    new Response(JSON.stringify({ tools: [tool], views: {}, flows: {} })),
  );
  // Not awaited on purpose: executeTool must not race the tool-list fetch.
  void configureMcpCore({ stripPathPrefix, transport: async (req) => (calls.push(req), "ok") });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("executeTool", () => {
  it("works immediately after configure, before the fetch settles", async () => {
    const calls = setup();
    await expect(executeTool("update_order", { order_id: "7" })).resolves.toBe("ok");
    expect(calls[0].path).toBe("/api/v1/orders/7"); // no prefix configured → path as-is
  });

  it("encodes path params so they cannot change the endpoint", async () => {
    const calls = setup();
    await executeTool("update_order", { order_id: "../admin?x=1" });
    expect(calls[0].path).toBe("/api/v1/orders/..%2Fadmin%3Fx%3D1");
  });

  it.each([".", ".."])("rejects the dot segment %j as a path param", async (id) => {
    const calls = setup();
    await expect(executeTool("update_order", { order_id: id })).rejects.toThrow(`Invalid path param order_id: "${id}"`);
    expect(calls).toHaveLength(0);
  });

  it("throws on a missing path param instead of sending a literal {key}", async () => {
    setup();
    await expect(executeTool("update_order", {})).rejects.toThrow("Missing path param: order_id");
  });

  it("routes declared params and drops undeclared ones", async () => {
    const calls = setup();
    await executeTool("update_order", { order_id: "7", status: "shipped", verbose: true, customer_id: 9 });
    expect(calls[0].body).toEqual({ status: "shipped" });
    expect(calls[0].query).toEqual({ verbose: true });
  });

  it("strips only the configured leading prefix", async () => {
    const calls = setup("/api/v1");
    await executeTool("update_order", { order_id: "7" });
    expect(calls[0].path).toBe("/orders/7");

    const calls2 = setup("/api/v");
    await executeTool("update_order", { order_id: "7" });
    expect(calls2[0].path).toBe("/api/v1/orders/7"); // "/api/v" is not a whole segment
  });

  it("retries a failed load instead of caching the empty fallback", async () => {
    let up = false;
    vi.stubGlobal("fetch", async () =>
      up ? new Response(JSON.stringify({ tools: [tool] })) : new Response("", { status: 503 }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const status = await configureMcpCore({ transport: async () => "ok" });
    expect(status.failed).toEqual(["/mcp-tools.json", "/mcp-views.json", "/mcp-flows.json"]);
    expect(await loadMcpTools()).toEqual([]);
    up = true;
    expect(await loadMcpTools()).toEqual([tool]);
  });

  it("passes the abort signal on, and rejects once aborted even if the transport ignores it", async () => {
    const auth = vi.fn<AuthProvider>((payload) => ({ header: {}, payload }));
    let finish!: (value: unknown) => void;
    const transport = vi.fn<Transport>(() => new Promise((resolve) => { finish = resolve; }));
    await configureMcpCore({ tools: [tool], views: {}, flows: {}, auth, transport });

    const before = new AbortController();
    before.abort(new Error("logged out"));
    await expect(executeTool("update_order", { order_id: "7" }, { signal: before.signal })).rejects.toThrow("logged out");
    expect(transport).not.toHaveBeenCalled();

    const during = new AbortController();
    const call = executeTool("update_order", { order_id: "7" }, { signal: during.signal });
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    expect(auth.mock.calls[0][1].signal).toBe(during.signal);
    expect(transport.mock.calls[0][1].signal).toBe(during.signal);
    during.abort(new Error("user switched"));
    finish("late result for the old user");
    await expect(call).rejects.toThrow("user switched");
  });

  it("treats a 200 without the config key as a failed load, not an empty config", async () => {
    let authorized = false;
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(
      authorized ? { tools: [tool], views: {}, flows: {} } : { error: "unauthorized" },
    )));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const status = await configureMcpCore({ transport: async () => "ok" });
    expect(status.failed).toEqual(["/mcp-tools.json", "/mcp-views.json", "/mcp-flows.json"]);
    authorized = true;
    expect(await executeTool("update_order", { order_id: "7" })).toBe("ok"); // retried, not cached as []
  });

  it.each([false, true])("rejects execution after reconfigure (cached tools: %s)", async (cached) => {
    let finishTools!: (response: Response) => void;
    const oldTransport = vi.fn(async () => "old");
    const newTransport = vi.fn(async () => "new");
    vi.stubGlobal("fetch", (url: string) => url.includes("tools")
      ? new Promise<Response>((resolve) => { finishTools = resolve; })
      : Promise.resolve(new Response(JSON.stringify({ tools: [], views: {}, flows: {} }))));
    const configured = configureMcpCore({ transport: oldTransport });
    if (cached) {
      finishTools(new Response(JSON.stringify({ tools: [tool] })));
      await configured;
    }

    const execution = executeTool("update_order", { order_id: "7" });
    const rejected = expect(execution).rejects.toThrow("configuration changed");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ tools: [], views: {}, flows: {} })));
    await configureMcpCore({ transport: newTransport });
    if (!cached) finishTools(new Response(JSON.stringify({ tools: [tool] })));
    await Promise.all([configured, rejected]);

    expect(oldTransport).not.toHaveBeenCalled();
    expect(newTransport).not.toHaveBeenCalled();
  });

  it("passes plain MCP tools (no _meta) through by name for tools/call routing", async () => {
    const plain: McpToolMeta = {
      name: "summarize",
      description: "",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
    };
    const calls: ToolRequest[] = [];
    vi.stubGlobal("fetch", async (url: string) => new Response(JSON.stringify({ tools: [plain], views: {}, flows: {} })));
    await configureMcpCore({ transport: async (req) => (calls.push(req), "ok") });
    await executeTool("summarize", { text: "hi", stray: 1 });
    expect(calls[0]).toMatchObject({ tool: "summarize", input: { text: "hi" }, method: "", path: "" });
  });

  it("accepts tool definitions inline, without fetching", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const calls: ToolRequest[] = [];
    const status = await configureMcpCore({ tools: [tool], views: {}, flows: {}, transport: async (req) => (calls.push(req), "ok") });
    expect(status).toEqual({ failed: [] });
    await executeTool("update_order", { order_id: "7" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(calls[0].path).toBe("/api/v1/orders/7");
  });

  it("keepResultsLocal withholds results from the model; LLM mode passes them through", async () => {
    const t = async () => null;
    await configureMcpCore({ tools: [], views: {}, flows: {}, transport: t });
    expect(resultForModel({ rows: [1] })).toEqual({ rows: [1] });
    await configureMcpCore({ tools: [], views: {}, flows: {}, transport: t, keepResultsLocal: true });
    expect(resultForModel({ rows: [1] })).toBeUndefined();
  });

  describe("abort or reconfiguration while authentication yields, with no auth function", () => {
    // Reading `status` queues the change as a microtask: it lands during the await on
    // authentication, after every earlier check and before the transport would run.
    const inputThat = (change: () => void) => ({
      order_id: "1",
      get status() {
        queueMicrotask(change);
        return "shipped";
      },
    });

    it("an abort stops the write before the transport sees it", async () => {
      const transport = vi.fn<Transport>(async () => "written");
      await configureMcpCore({ tools: [tool], views: {}, flows: {}, transport });
      const controller = new AbortController();
      await expect(executeTool("update_order", inputThat(() => controller.abort()), { signal: controller.signal }))
        .rejects.toThrow();
      expect(transport).not.toHaveBeenCalled();
    });

    it("a reconfiguration stops the write on both the old and the new transport", async () => {
      const before = vi.fn<Transport>(async () => "written");
      const after = vi.fn<Transport>(async () => "written");
      await configureMcpCore({ tools: [tool], views: {}, flows: {}, transport: before });
      const reconfigure = () => void configureMcpCore({ tools: [tool], views: {}, flows: {}, transport: after });
      await expect(executeTool("update_order", inputThat(reconfigure))).rejects.toThrow("configuration changed");
      expect(before).not.toHaveBeenCalled();
      expect(after).not.toHaveBeenCalled();
    });

    it("reauth() rejects an abort that lands while it re-authenticates", async () => {
      const controller = new AbortController();
      let resent = false;
      await configureMcpCore({
        tools: [tool], views: {}, flows: {},
        transport: async (_req, { reauth }) => {
          queueMicrotask(() => controller.abort());
          await reauth();
          resent = true; // a transport would resend here
          return "written";
        },
      });
      await expect(executeTool("update_order", { order_id: "1", status: "shipped" }, { signal: controller.signal })).rejects.toThrow();
      expect(resent).toBe(false);
    });
  });

  it("passes the idempotency key through to the transport", async () => {
    const calls = setup();
    await executeTool("update_order", { order_id: "7" }, { idempotencyKey: "k-1" });
    await executeTool("update_order", { order_id: "7" });
    expect(calls[0].idempotencyKey).toBe("k-1");
    expect(calls[1]).not.toHaveProperty("idempotencyKey");
  });
});
