/**
 * Form support, framework-agnostic. The LLM builds the FormSpec (reading x-source,
 * fetching options, choosing labels and value fields); this module only loads
 * options for fields that declare a `source` — lists too long or too dependent on
 * other fields for the LLM to inline.
 */
import { extractList } from "./display";
import { loadMcpTools } from "./config";
import { executeTool } from "./executor";
import { resolveRef } from "./wizard";
import type { FormFieldSpec, FormOption, McpToolMeta, OptionSource } from "./types";

/** True for GET tools or tools annotated readOnlyHint; unknown tools count as writes. */
export function isReadOnlyTool(tool: McpToolMeta | undefined): boolean {
  return tool?._meta?.method?.toUpperCase() === "GET" || tool?.annotations?.readOnlyHint === true;
}

/** Fields a source's `params` reference ("$.order_id" → "order_id"). */
export function dependsOn(field: FormFieldSpec): string[] {
  return Object.values(field.source?.params ?? {})
    .filter((v): v is string => typeof v === "string" && v.startsWith("$."))
    .map((v) => v.slice(2).split(".")[0]);
}

/** Fields this field still waits on; empty means its options can be loaded. */
export function missingDeps(field: FormFieldSpec, values: Record<string, unknown>): string[] {
  return dependsOn(field).filter((d) => values[d] == null || values[d] === "");
}

/** Read a dotted path ("customer.name") from a value; undefined if any step is missing. */
function get(value: unknown, path: string): unknown {
  return resolveRef(`$.${path}`, value as Record<string, unknown>);
}

/** "name" → row.name; "{sku} · {customer.name}" → filled template. */
function formatLabel(label: string, row: Record<string, unknown>): string {
  if (!label.includes("{")) return String(get(row, label) ?? "");
  return label.replace(/\{([^}]+)\}/g, (_, k: string) => String(get(row, k) ?? ""));
}

/**
 * Load one page of a source's options. `page` is 1-based. `hasMore` is true while
 * pages come back full (or non-empty, when no page size is set).
 */
export async function loadOptions(
  source: OptionSource,
  values: Record<string, unknown>,
  { search = "", page = 1 }: { search?: string; page?: number } = {},
): Promise<{ options: FormOption[]; hasMore: boolean }> {
  // Options load as soon as a form renders, with no click. The FormSpec comes from the
  // LLM, so a prompt-injected spec must not be able to trigger a write this way.
  const tool = (await loadMcpTools()).find((t) => t.name === source.tool);
  if (tool && !isReadOnlyTool(tool)) {
    throw new Error(`${source.tool} is not read-only; option sources must be GET or readOnlyHint tools`);
  }

  const input: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source.params ?? {})) input[k] = resolveRef(v, values);
  if (source.search && search) input[source.search] = search;

  const paging = source.paging;
  if (paging) {
    const size = paging.size;
    if (paging.style === "offset" && !size) throw new Error(`${source.tool}: offset paging needs a size`);
    if (paging.sizeParam && size) input[paging.sizeParam] = size;
    // ponytail: page/offset only; add a cursor style if a source tool needs one.
    input[paging.param] = paging.style === "offset" ? (page - 1) * (size ?? 0) : page;
  }

  const result = await executeTool(source.tool, input);
  const found = source.list ? get(result, source.list) : extractList(result);
  // An explicit path that misses is a spec/backend mismatch; say so instead of showing nothing.
  if (source.list && !Array.isArray(found)) throw new Error(`${source.tool}: no list at "${source.list}"`);
  const list = (found as unknown[] | null) ?? [];
  const options = list.map((item) => {
    if (item == null || typeof item !== "object") return { value: item, label: String(item) };
    const row = item as Record<string, unknown>;
    return { value: get(row, source.value), label: formatLabel(source.label, row) };
  });
  const hasMore = !!paging && (paging.size ? list.length >= paging.size : list.length > 0);
  return { options, hasMore };
}
