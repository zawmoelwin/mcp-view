import { afterEach, describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import { executeTool } from "../core/executor";
import { loadOptions } from "../core/form";
import type { McpToolMeta, ToolRequest } from "../core/types";

const tool: McpToolMeta = {
  name: "list_customers",
  description: "List customers",
  inputSchema: { type: "object", properties: {} },
  _meta: { method: "GET", path: "/api/customers" },
};

function mockConfig() {
  vi.stubGlobal("fetch", async (url: string) =>
    new Response(JSON.stringify(url.includes("tools") ? { tools: [tool] } : {})),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("request authentication", () => {
  it.each([false, true])("passes fresh opaque auth to tools and lookups (async: %s)", async (asyncAuth) => {
    mockConfig();
    let credentials = { accessKey: "first", signature: "signature-1", method: "custom-auth-field" };
    const first = credentials;
    const transport = vi.fn(async (_request: ToolRequest) => [{ id: 1, name: "Acme" }]);
    const auth = vi.fn(() => asyncAuth ? Promise.resolve(credentials) : credentials);
    await configureMcpCore({ auth, transport });
    expect(auth).not.toHaveBeenCalled();

    await executeTool(tool.name, {});
    credentials = { accessKey: "second", signature: "signature-2", method: "another-auth-field" };
    await loadOptions({ tool: tool.name, value: "id", label: "name" }, {});

    expect(transport.mock.calls[0][0]).toEqual({
      method: "GET", path: "/api/customers", query: {}, body: null, auth: first,
    });
    expect(transport.mock.calls[0][0].auth).toBe(first);
    expect(transport.mock.calls[1][0].auth).toBe(credentials);
    expect(auth).toHaveBeenCalledTimes(2);
    expect(auth).toHaveBeenLastCalledWith({ method: "GET", path: "/api/customers" });
  });

  it.each(["opaque-token", null, 0])("passes scalar auth unchanged: %j", async (credentials) => {
    mockConfig();
    const transport = vi.fn(async (_request: ToolRequest) => null);
    await configureMcpCore({ auth: () => credentials, transport });
    await executeTool(tool.name, {});
    expect(transport.mock.calls[0][0].auth).toBe(credentials);
  });

  it.each([false, true])("stops the call when auth fails (async: %s)", async (asyncAuth) => {
    mockConfig();
    const transport = vi.fn(async () => null);
    await configureMcpCore({
      auth: () => {
        const error = new Error("Session expired");
        if (asyncAuth) return Promise.reject(error);
        throw error;
      },
      transport,
    });
    await expect(executeTool(tool.name, {})).rejects.toThrow("Session expired");
    expect(transport).not.toHaveBeenCalled();
  });

  it("rejects reconfiguration while awaiting authentication", async () => {
    mockConfig();
    let finishAuth!: (auth: unknown) => void;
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
    finishAuth("old-token");
    await rejected;
    expect(oldTransport).not.toHaveBeenCalled();
    expect(newTransport).not.toHaveBeenCalled();
  });
});
