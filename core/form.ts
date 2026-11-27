/**
 * Form support, framework-agnostic. The LLM builds the FormSpec (reading x-source,
 * fetching options, choosing labels and value fields); this module only loads
 * options for fields that declare a `source` — lists too long or too dependent on
 * other fields for the LLM to inline.
 */
import { extractList, resolveRef } from "./display";
import { isReadOnlyTool, loadMcpTools } from "./config";
import { executeTool } from "./executor";
import type { FieldComponentProps, FormFieldSpec, FormOption, FormSpec, McpToolMeta, OptionSource } from "./types";

type ParamSchema = McpToolMeta["inputSchema"]["properties"][string];

const enumOptions = (values: unknown[]): FormOption[] => values.map((value) => ({ value, label: String(value) }));

/** One param's field: x-source → picker, enum → select, else by JSON type. */
function paramField(name: string, prop: ParamSchema, required: boolean): FormFieldSpec {
  const field: FormFieldSpec = { name, type: "text", required };
  if (typeof prop.title === "string") field.label = prop.title;
  if (prop.description) field.description = prop.description;
  if (prop.default !== undefined) field.default = prop.default;
  const isArray = prop.type === "array";
  const xs = prop["x-source"];
  const choices = isArray ? prop.items?.enum : prop.enum;
  if (xs?.tool) {
    field.type = isArray ? "multiselect" : "select";
    // Without the LLM to pick fields, assume rows carry `id`; set `label` in x-source
    // (a field or "{a} · {b}" template) to show something readable.
    const value = xs.value ?? "id";
    field.source = { tool: xs.tool, value, label: xs.label ?? value, search: xs.search, params: xs.params, list: xs.list, paging: xs.paging };
  } else if (Array.isArray(choices) && choices.length > 0) {
    field.type = isArray ? "multiselect" : "select";
    field.options = enumOptions(choices);
  } else if (prop.type === "integer" || prop.type === "number" || prop.type === "boolean") {
    field.type = prop.type;
  } else if (prop.type === "object" || isArray) {
    field.type = "json";
  }
  return field;
}

/**
 * Build a form for a tool straight from its inputSchema, no LLM needed: a plain
 * `{ tool_name }` call gets real fields, with lookups wherever a param has `x-source`.
 */
export function schemaToFormSpec(tool: McpToolMeta): FormSpec {
  const properties = tool.inputSchema?.properties ?? {};
  const required = new Set(tool.inputSchema?.required ?? []);
  return {
    tool: tool.name,
    fields: sortByDependency(
      Object.entries(properties).map(([name, prop]) => paramField(name, prop, required.has(name))),
    ),
  };
}

/**
 * Put each field after the fields its source reads ("$.order_id"), so the user picks
 * an order before its lines. Otherwise keeps the given order; a cycle stays as given.
 */
export function sortByDependency(fields: FormFieldSpec[]): FormFieldSpec[] {
  const byName = new Map(fields.map((field) => [field.name, field]));
  const sorted: FormFieldSpec[] = [];
  const seen = new Set<string>();
  const visit = (field: FormFieldSpec) => {
    if (seen.has(field.name)) return;
    seen.add(field.name);
    for (const name of dependsOn(field)) {
      const parent = byName.get(name);
      if (parent) visit(parent);
    }
    sorted.push(field);
  };
  fields.forEach(visit);
  return sorted;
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

/** What a host field component gets for `field`; both adapters render custom fields with it. */
export function fieldComponentProps(
  field: FormFieldSpec,
  values: Record<string, unknown>,
  onChange: (value: unknown) => void,
): FieldComponentProps {
  const source = field.source;
  return {
    field,
    value: values[field.name],
    values,
    onChange,
    missing: missingDeps(field, values),
    canSearch: source ? !!source.search : true,
    canPage: !!source?.paging,
    ...(source ? { load: (opts?: Parameters<typeof loadOptions>[2]) => loadOptions(source, values, opts) } : {}),
  };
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
  { search = "", page = 1, signal }: { search?: string; page?: number; signal?: AbortSignal } = {},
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

  const result = await executeTool(source.tool, input, { signal });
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
