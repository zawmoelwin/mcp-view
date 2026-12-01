/**
 * Dependency graph over every loaded tool: which tool supplies each param's value.
 * An `x-source` is taken as written; otherwise an id-like param (`customer_id`,
 * `customerIds`) is matched to a read-only tool listing that entity (`list_customers`,
 * `searchCustomers`, `GET /customers`). Forms use it to give such params a picker and to
 * ask for what a picker's tool needs first (business → customer → order).
 * `configureMcpCore({ strictSources: true })` turns name matching off: x-source only.
 */
import { isReadOnlyTool, loadedMcpTools, strictSources } from "./config";
import type { McpToolMeta, OptionSource } from "./types";

type ParamSchema = McpToolMeta["inputSchema"]["properties"][string];

export type ToolDependency = {
  /** the param on the dependent tool */
  param: string;
  /** where its value comes from */
  source: OptionSource;
  /** true when matched by name rather than declared with x-source */
  inferred: boolean;
};

const ID_PARAM = /^(.+?)(?:[_-]ids?|Ids?|IDs?)$/;
const LIST_PREFIXES = ["", "list", "get", "search", "find", "fetch", "all"];
const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function plurals(entity: string): string[] {
  const e = flat(entity);
  return [e + "s", e + "es", e.replace(/y$/, "ies"), e];
}

/** The read-only tool listing `entity`'s rows: by tool name first, then by GET path. */
function listToolFor(entity: string, param: string, except: string, tools: McpToolMeta[]): McpToolMeta | undefined {
  const names = new Set(plurals(entity).flatMap((p) => LIST_PREFIXES.map((prefix) => prefix + p)));
  // Not a single-row get: that takes the id itself, or ends its path in {id}.
  const candidates = tools.filter((t) =>
    t.name !== except && isReadOnlyTool(t) && !t.inputSchema?.properties?.[param] && !/\}\/?$/.test(t._meta?.path ?? ""));
  const lastSegment = (t: McpToolMeta) => flat(t._meta?.path?.split("?")[0].split("/").filter(Boolean).at(-1) ?? "");
  return (
    candidates.find((t) => names.has(flat(t.name))) ??
    candidates.find((t) => plurals(entity).slice(0, 3).includes(lastSegment(t)))
  );
}

/** Where `param` of `toolName` gets its value, or undefined if nothing supplies it. */
export function paramSource(toolName: string, param: string, prop: ParamSchema, tools = loadedMcpTools()): ToolDependency | undefined {
  const xs = prop["x-source"];
  if (xs?.tool) {
    const value = xs.value ?? "id";
    return {
      param,
      inferred: false,
      source: {
        tool: xs.tool, value, label: xs.label ?? value,
        search: xs.search, params: xs.params, list: xs.list, paging: xs.paging, filters: xs.filters,
      },
    };
  }
  if (strictSources()) return undefined;
  const entity = ID_PARAM.exec(param)?.[1];
  const isScalar = prop.type === "array" ? prop.items?.type !== "object" : prop.type !== "object" && prop.type !== "boolean";
  if (!entity || !isScalar || prop.enum) return undefined;
  const tool = listToolFor(entity, param, toolName, tools);
  // No label known: loadOptions falls back to name/title/label… on each row.
  return tool && { param, inferred: true, source: { tool: tool.name, value: "id", label: "" } };
}

/** Every tool's dependencies, keyed by tool name: the whole graph, e.g. to show or debug it. */
export function dependencyGraph(tools = loadedMcpTools()): Record<string, ToolDependency[]> {
  return Object.fromEntries(
    tools.map((tool) => [
      tool.name,
      Object.entries(tool.inputSchema?.properties ?? {}).flatMap(([param, prop]) => {
        const dep = paramSource(tool.name, param, prop, tools);
        return dep ? [dep] : [];
      }),
    ]),
  );
}
