import { afterEach, describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import { executeTool } from "../core/executor";
import { loadOptions } from "../core/form";
import type { AuthProvider, AuthResult, McpToolMeta, ToolRequest } from "../core/types";

const tool: McpToolMeta = {
  name: "list_customers",
  description: "List customers",
  inputSchema: { type: "object", properties: {} },
  _meta: { method: "GET", path: "/api/customers" },
};

function mockConfig(tools = [tool]) {
  vi.stubGlobal("fetch", async (url: string) =>
    new Response(JSON.stringify({ tools, views: {}, flows: {} })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("request authentication", () => {
  it.each([false, true])("applies fresh headers to tools and lookups (async: %s)", async (asyncAuth) => {
    mockConfig();
    let token = "first";
    const transport = vi.fn(async (_request: ToolRequest) => [{ id: 1, name: "Acme" }]);
    const auth = vi.fn((payload: ToolRequest["body"]) => {
      const result = { header: { "X-Custom-Token": token }, payload };
      return asyncAuth ? Promise.resolve(result) : result;
    });
    await configureMcpCore({ auth, transport });
    expect(auth).not.toHaveBeenCalled();

    await executeTool(tool.name, {});
    token = "second";
    await loadOptions({ tool: tool.name, value: "id", label: "name" }, {});

    expect(transport.mock.calls[0][0]).toEqual({
      tool: tool.name, input: {}, method: "GET", path: "/api/customers", query: {}, body: null, headers: { "X-Custom-Token": "first" },
    });
    expect(transport.mock.calls[1][0].headers).toEqual({ "X-Custom-Token": "second" });
    expect(auth).toHaveBeenCalledTimes(2);
    expect(auth).toHaveBeenLastCalledWith(null, { tool: tool.name, method: "GET", path: "/api/customers", query: {} });
  });

  it("passes the routed request to auth and preserves its serialized payload exactly", async () => {
    const update: McpToolMeta = {
      name: "update_order",
      description: "Update order",
      inputSchema: { type: "object", properties: {
        order_id: { _in: "path" }, verbose: { _in: "query" }, payload: { _in: "body" },
      } },
      _meta: { method: "PATCH", path: "/api/v1/orders/{order_id}" },
    };
    mockConfig([update]);
    const serialized = '{"timestamp":123,"payload":{"lines":[1,2]}}';
    const headers = { "X-Signature": "signed-exact-payload" };
    const auth = vi.fn(async (_payload: ToolRequest["body"], _request: Pick<ToolRequest, "method" | "path" | "query">) =>
      ({ header: headers, payload: serialized }));
    const transport = vi.fn(async (_request: ToolRequest) => null);
    await configureMcpCore({ auth, transport, stripPathPrefix: "/api/v1" });

    await executeTool(update.name, { order_id: "a/b", verbose: false, payload: { lines: [1, 2] }, unrelated: "drop" });

    expect(auth).toHaveBeenCalledWith(
      { payload: { lines: [1, 2] } },
      { tool: "update_order", method: "PATCH", path: "/orders/a%2Fb", query: { verbose: false } },
    );
    expect(transport).toHaveBeenCalledWith({
      tool: "update_order", input: { order_id: "a/b", verbose: false, payload: { lines: [1, 2] } },
      method: "PATCH", path: "/orders/a%2Fb", query: { verbose: false }, body: serialized, headers,
    }, { reauth: expect.any(Function) });
    expect(transport.mock.calls[0][0].headers).toBe(headers);
    expect(auth.mock.calls[0][0]).toEqual({ payload: { lines: [1, 2] } });
  });

  it.each([null, "", { timestamp: 123, extra: "added-by-auth" }])("preserves the returned payload: %j", async (payload) => {
    mockConfig();
    const transport = vi.fn(async (_request: ToolRequest) => null);
    await configureMcpCore({ auth: () => ({ header: {}, payload }), transport });
    await executeTool(tool.name, {});
    expect(transport.mock.calls[0][0].body).toBe(payload);
  });

  it.each([
    { header: new Map([["X-Signature", "signed"]]), payload: new Uint8Array([1, 2, 3]) },
    { header: [["X-Custom", "value"]], payload: [1, 2, 3] },
    { header: null, payload: undefined },
  ])("forwards client-specific header and payload values unchanged: %#", async (result) => {
    mockConfig();
    const transport = vi.fn(async (_request: ToolRequest) => null);
    await configureMcpCore({ auth: () => result, transport });
    await executeTool(tool.name, {});
    expect(transport.mock.calls[0][0].headers).toBe(result.header);
    expect(transport.mock.calls[0][0].body).toBe(result.payload);
  });

  it("tells auth the tool and the idempotency key, so a signer can include or skip them", async () => {
    const plain: McpToolMeta = { name: "summarize", description: "", inputSchema: { type: "object", properties: {} } };
    mockConfig([tool, plain]);
    const auth = vi.fn<AuthProvider>((payload) => ({ header: {}, payload }));
    await configureMcpCore({ auth, transport: async () => null });

    await executeTool(tool.name, {}, { idempotencyKey: "key-1" });
    await executeTool("summarize", {});
    expect(auth.mock.calls[0][1]).toEqual({ tool: tool.name, method: "GET", path: "/api/customers", query: {}, idempotencyKey: "key-1" });
    expect(auth.mock.calls[1][1]).toEqual({ tool: "summarize", method: "", path: "", query: {} });
  });

  it("lets the transport re-run auth after a 401, on a payload the first run didn't touch", async () => {
    const update: McpToolMeta = {
      name: "save", description: "", _meta: { method: "POST", path: "/save" },
      inputSchema: { type: "object", properties: { note: { type: "string", _in: "body" } } },
    };
    mockConfig([update]);
    let token = "expired";
    const auth = vi.fn<AuthProvider>((payload) => {
      (payload as Record<string, unknown>).signedWith = token; // a signer that writes in place
      return { header: { Authorization: `Bearer ${token}` }, payload };
    });
    const sent: ToolRequest[] = [];
    await configureMcpCore({
      auth,
      transport: async (req, { reauth }) => {
        sent.push(req);
        if ((req.headers as Record<string, string>).Authorization === "Bearer expired") {
          token = "fresh"; // the host's refresh
          const retry = { ...req, ...(await reauth()) };
          sent.push(retry);
          return "saved";
        }
        return "unexpected";
      },
    });

    expect(await executeTool("save", { note: "hi" })).toBe("saved");
    expect(auth).toHaveBeenCalledTimes(2);
    expect(auth.mock.calls[1][0]).toEqual({ note: "hi", signedWith: "fresh" });
    expect(sent.map((r) => [r.headers, r.body])).toEqual([
      [{ Authorization: "Bearer expired" }, { note: "hi", signedWith: "expired" }],
      [{ Authorization: "Bearer fresh" }, { note: "hi", signedWith: "fresh" }],
    ]);
  });

  it("gives every auth run its own deep copy, so a nested in-place signer can't leak into the next", async () => {
    const save: McpToolMeta = {
      name: "save", description: "", _meta: { method: "POST", path: "/save" },
      inputSchema: { type: "object", properties: {
        note: { type: "object", _in: "body" }, tags: { type: "array", _in: "body" },
        due: { type: "string", _in: "body" }, file: { type: "object", _in: "body" },
      } },
    };
    mockConfig([save]);
    const due = new Date("2026-12-01T00:00:00Z");
    const file = new Blob(["x"]);
    const input = { note: { text: "hi", meta: { by: "ada" } }, tags: ["a"], due, file };
    const seen: unknown[] = [];
    const auth = vi.fn<AuthProvider>((payload) => {
      const body = payload as typeof input;
      seen.push(structuredClone({ note: body.note, tags: body.tags }));
      expect(body.due).toBeInstanceOf(Date);
      expect(body.due).not.toBe(due);
      expect(body.file).toBe(file); // a Blob is kept as is
      body.note.meta.by = "signer"; // nested, in place
      body.tags.push("signed");
      return { header: {}, payload };
    });
    await configureMcpCore({
      auth,
      transport: async (req, { reauth }) => ((await reauth()), "ok"),
    });

    expect(await executeTool("save", input)).toBe("ok");
    expect(seen).toEqual([
      { note: { text: "hi", meta: { by: "ada" } }, tags: ["a"] },
      { note: { text: "hi", meta: { by: "ada" } }, tags: ["a"] },
    ]);
    expect(input).toEqual({ note: { text: "hi", meta: { by: "ada" } }, tags: ["a"], due, file });
  });

  it("awaits user authentication before invoking the transport", async () => {
    mockConfig();
    let finishAuth!: (result: AuthResult) => void;
    let authStarted!: () => void;
    const started = new Promise<void>((resolve) => { authStarted = resolve; });
    const transport = vi.fn(async (_request: ToolRequest) => null);
    await configureMcpCore({
      auth: () => {
        authStarted();
        return new Promise((resolve) => { finishAuth = resolve; });
      },
      transport,
    });
    const execution = executeTool(tool.name, {});
    await started;
    expect(transport).not.toHaveBeenCalled();
    const result = { header: { signature: "ready" }, payload: "final-bytes" };
    finishAuth(result);
    await execution;
    expect(transport.mock.calls[0][0]).toMatchObject({ headers: result.header, body: result.payload });
  });

  it.each([undefined, null, "old-opaque-token", {}, { header: {} }, { payload: null }])("rejects an invalid auth result: %j", async (result) => {
    mockConfig();
    const transport = vi.fn(async () => null);
    await configureMcpCore({ auth: (() => result) as unknown as AuthProvider, transport });
    await expect(executeTool(tool.name, {})).rejects.toThrow("Auth must return");
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([false, true])("stops the call when auth fails (async: %s)", async (asyncAuth) => {
    mockConfig();
    const transport = vi.fn(async () => null);
    await configureMcpCore({
      auth: () => {
        const error = new Error("Authentication failed");
        if (asyncAuth) return Promise.reject(error);
        throw error;
      },
      transport,
    });
    await expect(executeTool(tool.name, {})).rejects.toThrow("Authentication failed");
    expect(transport).not.toHaveBeenCalled();
  });

  it("rejects reconfiguration while awaiting authentication", async () => {
    mockConfig();
    let finishAuth!: (auth: AuthResult) => void;
    let authStarted!: () => void;
    const started = new Promise<void>((resolve) => { authStarted = resolve; });
    const oldTransport = vi.fn(async () => null);
    const newTransport = vi.fn(async () => null);
    await configureMcpCore({
      auth: () => {
        authStarted();
        return new Promise((resolve) => { finishAuth = resolve; });
      },
      transport: oldTransport,
    });

    const execution = executeTool(tool.name, {});
    const rejected = expect(execution).rejects.toThrow("configuration changed");
    await started;
    await configureMcpCore({ transport: newTransport });
    finishAuth({ header: {}, payload: null });
    await rejected;
    expect(oldTransport).not.toHaveBeenCalled();
    expect(newTransport).not.toHaveBeenCalled();
  });
});
