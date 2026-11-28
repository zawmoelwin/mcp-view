/**
 * Framework-agnostic configuration + JSON config loaders.
 *
 * configureMcpCore() registers the JSON file locations/names and a transport once.
 * No HTTP client, no React — the transport is injected by the host app.
 */
import type { CoreConfig, FlowDef, McpToolMeta, Transport, ViewEntry } from "./types";

/** A loaded JSON file: the settled value, the in-flight load concurrent callers share,
 *  and whether the last load failed (served the fallback). */
type Slot<T> = { value: T | null; pending: Promise<T> | null; failed: boolean };

let _config: CoreConfig | null = null;
const _tools: Slot<McpToolMeta[]> = { value: null, pending: null, failed: false };
const _views: Slot<Record<string, ViewEntry>> = { value: null, pending: null, failed: false };
const _flows: Slot<Record<string, FlowDef>> = { value: null, pending: null, failed: false };
// Bumped on (re)configure/prime so a stale in-flight load can't overwrite newer data.
let _gen = 0;

type CoreInput = Partial<Omit<CoreConfig, "transport">> & { transport: Transport };

/**
 * Resolves once the JSON files are loaded; await it before using the sync getters.
 * `failed` lists the URLs that couldn't be loaded (their getters serve empty data and
 * retry on the next load). It resolves rather than rejects so un-awaited calls can't
 * cause an unhandled rejection.
 */
export function configureMcpCore(cfg: CoreInput): Promise<{ failed: string[] }> {
  _config = {
    tools: cfg.tools ?? "/mcp-tools.json",
    views: cfg.views ?? "/mcp-views.json",
    flows: cfg.flows ?? "/mcp-flows.json",
    groups: cfg.groups,
    fallbackView: cfg.fallbackView ?? "GenericListToolView",
    stripPathPrefix: cfg.stripPathPrefix ?? "",
    keepResultsLocal: cfg.keepResultsLocal ?? false,
    allowMidFlowWrites: cfg.allowMidFlowWrites ?? [],
    strictSources: cfg.strictSources ?? false,
    auth: cfg.auth,
    transport: cfg.transport,
  };
  for (const slot of [_tools, _views, _flows]) {
    slot.value = slot.pending = null;
    slot.failed = false;
  }
  _gen++;
  const config = _config;
  // Preload so synchronous getMcpToolByName()/getViewEntry() have data when rendering.
  return Promise.all([loadMcpTools(), loadMcpViews(), loadMcpFlows()]).then(() => {
    const sources = [[_tools, config.tools], [_views, config.views], [_flows, config.flows]] as const;
    return { failed: sources.flatMap(([slot, url]) => (slot.failed && typeof url === "string" ? [url] : [])) };
  });
}

/**
 * What to send back to the model for a tool result: the result itself in LLM mode,
 * undefined when keepResultsLocal is set (nothing goes into the chat history).
 */
export function resultForModel(result: unknown): unknown {
  return getCoreConfig().keepResultsLocal ? undefined : result;
}

export function getCoreConfig(): CoreConfig {
  if (!_config) {
    throw new Error("MCP core not configured — call configureMcpCore() before use.");
  }
  return _config;
}

/**
 * Load a JSON file into a slot once. On failure, resolve with the fallback but don't
 * cache it, so the next call retries instead of serving empty data forever.
 */
function load<T>(slot: Slot<T>, url: string | T, key: string, fallback: T): Promise<T> {
  if (slot.value) return Promise.resolve(slot.value);
  if (typeof url !== "string") return Promise.resolve((slot.value = url)); // given inline
  if (slot.pending) return slot.pending;
  const gen = _gen;
  slot.pending = (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      // A 200 without the key (e.g. a gateway's {"error":"unauthorized"}) is a failed load,
      // not an empty config: caching it would answer "Unknown tool" until reconfigured.
      if (data == null || typeof data !== "object" || !Object.hasOwn(data, key)) {
        throw new Error(`no "${key}" in response`);
      }
      const value = data[key] as T;
      if (gen === _gen) {
        slot.value = value;
        slot.failed = false;
      }
      return value;
    } catch (err) {
      console.warn(`[mcp-framework] failed to load ${url}`, err);
      if (gen === _gen) slot.failed = true;
      return fallback;
    } finally {
      if (gen === _gen) slot.pending = null;
    }
  })();
  return slot.pending;
}

/** Own-key lookup: names come from the LLM, and "constructor" must not find Object. */
function own<T>(map: Record<string, T> | null, key: string): T | undefined {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

export function loadMcpTools(): Promise<McpToolMeta[]> {
  return load(_tools, getCoreConfig().tools, "tools", []);
}

/** Whether only x-source links params to their source tools (no matching by name). */
export function strictSources(): boolean {
  return _config?.strictSources ?? false;
}

/** The tools loaded so far (sync); empty before configureMcpCore's load finishes. */
export function loadedMcpTools(): McpToolMeta[] {
  return _tools.value ?? [];
}

export function getMcpToolByName(name: string): McpToolMeta | undefined {
  return (_tools.value ?? []).find((t) => t.name === name);
}

/** Whether the host lets a model procedure run this writing tool before its last step. */
export function allowsMidFlowWrite(toolName: string): boolean {
  return _config?.allowMidFlowWrites.includes(toolName) ?? false;
}

/** True for GET tools or tools annotated readOnlyHint; unknown tools count as writes. */
export function isReadOnlyTool(tool: McpToolMeta | undefined): boolean {
  return tool?._meta?.method?.toUpperCase() === "GET" || tool?.annotations?.readOnlyHint === true;
}

export function loadMcpViews(): Promise<Record<string, ViewEntry>> {
  return load(_views, getCoreConfig().views, "views", {});
}

/** @deprecated Ignores `_default` and `rules`; use resolveView(toolName, result). */
export function getViewKey(toolName: string): string {
  return getViewEntry(toolName)?.component ?? getCoreConfig().fallbackView;
}

/** The raw mcp-views.json entry for a tool (used by resolveView). */
export function getViewEntry(toolName: string): ViewEntry | undefined {
  return own(_views.value, toolName);
}

export function loadMcpFlows(): Promise<Record<string, FlowDef>> {
  return load(_flows, getCoreConfig().flows, "flows", {});
}

export function getFlow(name: string): FlowDef | undefined {
  return own(_flows.value, name);
}

export function getFlows(): Record<string, FlowDef> {
  return _flows.value ?? {};
}

/** Test hook: seed tools without a network fetch. */
export function __primeToolsForTest(tools: McpToolMeta[]): void {
  _tools.value = tools;
  _gen++;
}

/** Test hook: seed flows without a network fetch. */
export function __primeFlowsForTest(flows: Record<string, FlowDef>): void {
  _flows.value = flows;
  _gen++;
}

/** Test hook: seed the views map without a network fetch. */
export function __primeViewsForTest(views: Record<string, ViewEntry>): void {
  _views.value = views;
  _gen++;
}
