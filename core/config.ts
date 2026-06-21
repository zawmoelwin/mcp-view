/**
 * Framework-agnostic configuration + JSON config loaders.
 *
 * configureMcpCore() registers the JSON file locations/names and a transport once.
 * No HTTP client, no React — the transport is injected by the host app.
 */
import type { CoreConfig, FlowDef, McpToolMeta, Transport, ViewEntry } from "./types";

let _config: CoreConfig | null = null;
let _tools: McpToolMeta[] | null = null;
let _views: Record<string, ViewEntry> | null = null;
let _flows: Record<string, FlowDef> | null = null;

type CoreInput = Partial<Omit<CoreConfig, "transport">> & { transport: Transport };

export function configureMcpCore(cfg: CoreInput): void {
  _config = {
    tools: cfg.tools ?? "/mcp-tools.json",
    views: cfg.views ?? "/mcp-views.json",
    flows: cfg.flows ?? "/mcp-flows.json",
    groups: cfg.groups ?? "/mcp-tool-groups.json",
    fallbackView: cfg.fallbackView ?? "GenericListToolView",
    transport: cfg.transport,
  };
  _tools = null;
  _views = null;
  _flows = null;
  // Preload so synchronous getViewKey()/getMcpToolByName() have data when rendering.
  void loadMcpTools();
  void loadMcpViews();
  void loadMcpFlows();
}

export function getCoreConfig(): CoreConfig {
  if (!_config) {
    throw new Error("MCP core not configured — call configureMcpCore() before use.");
  }
  return _config;
}

async function loadJson<T>(url: string, key: string, fallback: T): Promise<T> {
  try {
    const res = await fetch(url);
    const data = await res.json();
    return (data[key] ?? fallback) as T;
  } catch (err) {
    console.warn(`[mcp-framework] failed to load ${url}`, err);
    return fallback;
  }
}

export async function loadMcpTools(): Promise<McpToolMeta[]> {
  if (_tools) return _tools;
  _tools = await loadJson<McpToolMeta[]>(getCoreConfig().tools, "tools", []);
  return _tools;
}

export function getMcpToolByName(name: string): McpToolMeta | undefined {
  return (_tools ?? []).find((t) => t.name === name);
}

export async function loadMcpViews(): Promise<Record<string, ViewEntry>> {
  if (_views) return _views;
  _views = await loadJson<Record<string, ViewEntry>>(getCoreConfig().views, "views", {});
  return _views;
}

/** Resolve a tool name to its view component NAME (string), or the fallback name.
 *  Shape-unaware (back-compat); use resolveView() for the full rule-based resolution. */
export function getViewKey(toolName: string): string {
  const entry = (_views ?? {})[toolName];
  return entry?.component ?? getCoreConfig().fallbackView;
}

/** The raw mcp-views.json entry for a tool (used by resolveView). */
export function getViewEntry(toolName: string): ViewEntry | undefined {
  return (_views ?? {})[toolName];
}

export async function loadMcpFlows(): Promise<Record<string, FlowDef>> {
  if (_flows) return _flows;
  _flows = await loadJson<Record<string, FlowDef>>(getCoreConfig().flows, "flows", {});
  return _flows;
}

export function getFlow(name: string): FlowDef | undefined {
  return (_flows ?? {})[name];
}

export function getFlows(): Record<string, FlowDef> {
  return _flows ?? {};
}

/** Test hook: seed tools without a network fetch. */
export function __primeToolsForTest(tools: McpToolMeta[]): void {
  _tools = tools;
}

/** Test hook: seed flows without a network fetch. */
export function __primeFlowsForTest(flows: Record<string, FlowDef>): void {
  _flows = flows;
}

/** Test hook: seed the views map without a network fetch. */
export function __primeViewsForTest(views: Record<string, ViewEntry>): void {
  _views = views;
}
