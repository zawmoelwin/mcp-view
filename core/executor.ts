/**
 * Tool executor — derives a transport-neutral request from a tool's schema (and its
 * HTTP mapping in _meta, when present) and hands it to the injected transport.
 * No HTTP client here.
 */
import { getCoreConfig, loadMcpTools } from "./config";
import type { McpToolMeta, ToolRequest } from "./types";

function fillPath(path: string, input: Record<string, unknown>): string {
  // Values come from the LLM/user — encode so "../x" or "1?y=2" can't change the endpoint.
  return path.replace(/\{([^}]+)\}/g, (_, key) => {
    if (input[key] == null || input[key] === "") throw new Error(`Missing path param: ${key}`);
    const value = String(input[key]);
    // encodeURIComponent leaves dots alone, and URLs resolve "." / ".." segments:
    // /orders/{id}/cancel with id ".." would become /cancel.
    if (value === "." || value === "..") throw new Error(`Invalid path param ${key}: "${value}"`);
    return encodeURIComponent(value);
  });
}

function separateParams(tool: McpToolMeta, input: Record<string, unknown>) {
  const props = tool.inputSchema?.properties ?? {};
  const query: Record<string, unknown> = {};
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    // Only send params this tool declares — wizard auto-carry passes along the flow's
    // entry params, which must not leak into unrelated endpoints.
    if (!Object.hasOwn(props, k) || props[k]._in === "path") continue;
    if (props[k]._in === "body") body[k] = v;
    else query[k] = v;
  }
  return { query, body };
}

export async function executeTool(
  toolName: string,
  input: Record<string, unknown>,
  { idempotencyKey }: { idempotencyKey?: string } = {},
): Promise<unknown> {
  const config = getCoreConfig();
  // Await the load so a call right after configureMcpCore() doesn't race the fetch.
  const tools = await loadMcpTools();
  if (config !== getCoreConfig()) throw new Error("MCP configuration changed during tool load; retry the call");
  const tool = tools.find((t) => t.name === toolName);
  if (!tool) throw new Error(`Unknown tool: ${toolName}`);

  const { method = "", path = "" } = tool._meta ?? {};
  const { stripPathPrefix: prefix, transport } = config;
  // Strip only a whole leading segment: "/api/v1" must not eat "/api/v10/...".
  const stripped =
    prefix && (path === prefix || path.startsWith(prefix + "/")) ? path.slice(prefix.length) : path;
  const filledPath = fillPath(stripped, input);
  const { query, body } = separateParams(tool, input);
  const props = tool.inputSchema?.properties ?? {};
  const declared = Object.fromEntries(Object.entries(input).filter(([k]) => Object.hasOwn(props, k)));

  const request: ToolRequest = {
    tool: tool.name,
    input: declared,
    method,
    path: filledPath,
    query,
    body: Object.keys(body).length > 0 ? body : null,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
  const userAuth = config.auth;
  if (userAuth) {
    const authHook = async () => {
      const newPayload = await userAuth(request.body, {
        tool: tool.name,
        method,
        path: filledPath,
        query,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (!newPayload || typeof newPayload !== "object" ||
          !Object.hasOwn(newPayload, "header") || !Object.hasOwn(newPayload, "payload")) {
        throw new Error("Auth must return { header, payload }");
      }
      return { header: newPayload.header, payload: newPayload.payload };
    };
    const { header, payload } = await authHook();
    request.headers = header;
    request.body = payload;
  }
  if (config !== getCoreConfig()) throw new Error("MCP configuration changed during authentication; retry the call");
  return transport(request);
}
