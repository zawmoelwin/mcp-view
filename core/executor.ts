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

/**
 * A copy of a routed payload that a signer can change in place: plain objects and arrays
 * are copied all the way down and Dates are copied; other values (File, Blob, class
 * instances) are kept as they are, so their types survive. Not structuredClone: some
 * mobile JavaScript runtimes don't have it, and it would turn class instances into
 * plain objects.
 */
function copyPayload<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value) as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) copy.push(copyPayload(item, seen));
    return copy as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const copy = Object.create(proto) as Record<string, unknown>;
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) copy[key] = copyPayload(item, seen);
  return copy as T;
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
  // A fresh deep copy for every auth run: a signer that changes the payload in place,
  // nested fields included, can't touch the caller's input or the next (reauth) run.
  const prepared = () => {
    const { body } = separateParams(tool, input);
    return Object.keys(body).length > 0 ? copyPayload(body) : null;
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
    return { headers: result.header, body: result.payload };
  };
  // Authentication yields (even with no auth function, `await` does), and the caller can
  // abort or the host reconfigure meanwhile. Check right before the transport runs, or a
  // write goes out after cancellation, or on the old configuration.
  const beforeTransport = () => {
    if (config !== getCoreConfig()) throw new Error("MCP configuration changed during authentication; retry the call");
    checkAborted(signal);
  };
  const reauth = async () => {
    const again = await authenticate();
    beforeTransport();
    return again;
  };

  const authenticated = await authenticate();
  beforeTransport();
  const request: ToolRequest = {
    tool: tool.name,
    input: declared,
    method,
    path: filledPath,
    query,
    ...authenticated,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
  const result = await transport(request, { reauth, ...(signal ? { signal } : {}) });
  // A transport that ignores the signal still resolves; its result must not reach a caller
  // that gave up (a logged-out user, an unmounted wizard).
  checkAborted(signal);
  return result;
}

/**
 * A standard MCP CallToolResult ({ content, structuredContent?, isError? }) as the data
 * views and pickers read. Use it in a transport that calls an MCP server:
 * `mcpClient.callTool(...).then(fromMcpResult)`.
 *  - `isError: true` throws, with the result's text as the message, so the step fails
 *    instead of advancing;
 *  - otherwise `structuredContent`, else the text content parsed as JSON, else the text,
 *    else `content` itself.
 * Not applied automatically: a REST response can have a `content` array of its own.
 */
export function fromMcpResult(result: unknown): unknown {
  const { content, structuredContent, isError } = (result ?? {}) as {
    content?: { type: string; text?: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  };
  const text = Array.isArray(content)
    ? content.filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n")
    : "";
  if (isError) throw new Error(text || "The tool reported an error");
  if (structuredContent !== undefined) return structuredContent;
  if (!text) return content;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
