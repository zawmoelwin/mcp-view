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

/** Reject once `signal` is aborted; AbortSignal.throwIfAborted is missing on some runtimes. */
function checkAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason ?? new Error("The call was aborted");
}

export async function executeTool(
  toolName: string,
  input: Record<string, unknown>,
  { idempotencyKey, signal }: { idempotencyKey?: string; signal?: AbortSignal } = {},
): Promise<unknown> {
  checkAborted(signal);
  const config = getCoreConfig();
  // Await the load so a call right after configureMcpCore() doesn't race the fetch.
  const tools = await loadMcpTools();
  if (config !== getCoreConfig()) throw new Error("MCP configuration changed during tool load; retry the call");
  checkAborted(signal);
  const tool = tools.find((t) => t.name === toolName);
  if (!tool) throw new Error(`Unknown tool: ${toolName}`);

  const { method = "", path = "" } = tool._meta ?? {};
  const { stripPathPrefix: prefix, transport } = config;
  // Strip only a whole leading segment: "/api/v1" must not eat "/api/v10/...".
  const stripped =
    prefix && (path === prefix || path.startsWith(prefix + "/")) ? path.slice(prefix.length) : path;
  const filledPath = fillPath(stripped, input);
  const { query } = separateParams(tool, input);
  const props = tool.inputSchema?.properties ?? {};
  const declared = Object.fromEntries(Object.entries(input).filter(([k]) => Object.hasOwn(props, k)));
  // Rebuilt for every auth run, so a signer that adds fields in place starts clean on reauth.
  const prepared = () => {
    const { body } = separateParams(tool, input);
    return Object.keys(body).length > 0 ? body : null;
  };

  const authenticate = async (): Promise<Pick<ToolRequest, "headers" | "body">> => {
    const userAuth = config.auth;
    if (!userAuth) return { body: prepared() };
    const result = await userAuth(prepared(), {
      tool: tool.name,
      method,
      path: filledPath,
      query,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!result || typeof result !== "object" || !Object.hasOwn(result, "header") || !Object.hasOwn(result, "payload")) {
      throw new Error("Auth must return { header, payload }");
    }
    if (config !== getCoreConfig()) throw new Error("MCP configuration changed during authentication; retry the call");
    checkAborted(signal);
    return { headers: result.header, body: result.payload };
  };

  const request: ToolRequest = {
    tool: tool.name,
    input: declared,
    method,
    path: filledPath,
    query,
    ...(await authenticate()),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
  const result = await transport(request, { reauth: authenticate, ...(signal ? { signal } : {}) });
  // A transport that ignores the signal still resolves; its result must not reach a caller
  // that gave up (a logged-out user, an unmounted wizard).
  checkAborted(signal);
  return result;
}
