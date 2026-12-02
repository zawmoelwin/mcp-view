/**
 * Form support, framework-agnostic. The LLM builds the FormSpec (reading x-source,
 * fetching options, choosing labels and value fields); this module only loads
 * options for fields that declare a `source` — lists too long or too dependent on
 * other fields for the LLM to inline.
 */
import { extractList, resolveRef } from "./display";
import { getMcpToolByName, isReadOnlyTool, loadMcpTools } from "./config";
import { executeTool } from "./executor";
import { paramSource } from "./graph";
import type { FieldComponentProps, FormFieldSpec, FormOption, FormSpec, McpToolMeta, OptionSource } from "./types";

type ParamSchema = McpToolMeta["inputSchema"]["properties"][string];

const enumOptions = (values: unknown[]): FormOption[] => values.map((value) => ({ value, label: String(value) }));

/**
 * One param of `owner`'s: a picker when something supplies it (x-source, or a list tool
 * the dependency graph matches by name), enum → select, else by JSON type.
 */
function paramField(owner: string, name: string, prop: ParamSchema, required: boolean): FormFieldSpec {
  const field: FormFieldSpec = { name, type: "text", required };
  if (typeof prop.title === "string") field.label = prop.title;
  if (prop.description) field.description = prop.description;
  if (prop.default !== undefined) field.default = prop.default;
  Object.assign(field, limits(prop));
  const isArray = prop.type === "array";
  const choices = isArray ? prop.items?.enum : prop.enum;
  const supplied = paramSource(owner, name, prop);
  if (supplied) {
    field.type = isArray ? "multiselect" : "select";
    // Without the LLM to pick fields, assume rows carry `id`; set `label` in x-source
    // (a field or "{a} · {b}" template) to show something readable.
    field.source = supplied.source;
  } else if (Array.isArray(choices) && choices.length > 0) {
    field.type = isArray ? "multiselect" : "select";
    field.options = enumOptions(choices);
  } else if (prop.type === "integer" || prop.type === "number" || prop.type === "boolean") {
    field.type = prop.type;
  } else if (prop.format === "date" || prop.format === "date-time") {
    field.type = prop.format === "date" ? "date" : "datetime";
  } else if (prop.type === "object" || isArray) {
    field.type = "json";
  }
  return field;
}

/** The validation limits a param's schema sets. */
function limits(prop: ParamSchema): Pick<FormFieldSpec, "minimum" | "maximum" | "minLength" | "maxLength" | "pattern"> {
  const found: Record<string, unknown> = {};
  for (const key of ["minimum", "maximum", "minLength", "maxLength"]) if (typeof prop[key] === "number") found[key] = prop[key];
  if (typeof prop.pattern === "string") found.pattern = prop.pattern;
  return found;
}

const isEmpty = (value: unknown) => value == null || value === "" || (Array.isArray(value) && value.length === 0);

/**
 * A form's starting values: field defaults, then `initial`. A required checkbox starts
 * false, so leaving it unticked submits false instead of reporting it missing.
 */
export function initialValues(spec: FormSpec, initial: Record<string, unknown> = {}): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of spec.fields) {
    if (field.default !== undefined) values[field.name] = field.default;
    else if (field.type === "boolean" && field.required) values[field.name] = false;
  }
  return { ...values, ...initial };
}

// Field types that can hold each JSON Schema type; a picker's values come from its rows.
const HOLDS: Record<string, FormFieldSpec["type"][]> = {
  integer: ["integer", "select"],
  number: ["number", "integer", "select"],
  boolean: ["boolean", "select"],
  string: ["text", "date", "datetime", "select"],
  array: ["multiselect", "json"],
  object: ["json"],
};

/**
 * Line the spec up with the tool's schema before the form renders, so every value the
 * user can enter also passes validateValues:
 *  - a field whose type can't hold the param's (an integer relabeled as text) gets the
 *    schema's field type; its label and description stay;
 *  - a param the schema requires is required in the form too (a required checkbox then
 *    starts false);
 *  - a required param with no field, and no value in `initial` (null and "" count as
 *    none), gets a field, so the user can fill it in.
 */
export function withRequiredFields(spec: FormSpec, initial: Record<string, unknown> = {}): FormSpec {
  const tool = getMcpToolByName(spec.tool);
  const props = tool?.inputSchema?.properties ?? {};
  const required = new Set(tool?.inputSchema?.required ?? []);
  let changed = false;
  const fields = spec.fields.map((field) => {
    if (!Object.hasOwn(props, field.name)) return field;
    const prop = props[field.name];
    const fits = typeof prop.type !== "string" || !HOLDS[prop.type] || HOLDS[prop.type].includes(field.type);
    const mustFill = required.has(field.name) && !field.required;
    if (fits && !mustFill) return field;
    changed = true;
    if (fits) return { ...field, required: true };
    const { type, options, source } = paramField(spec.tool, field.name, prop, true);
    return { ...field, type, options, source, required: field.required || required.has(field.name) };
  });
  const added = [...required]
    .filter((name) => Object.hasOwn(props, name) && !fields.some((field) => field.name === name) && isEmpty(initial[name]))
    .map((name) => paramField(spec.tool, name, props[name], true));
  return changed || added.length > 0 ? { ...spec, fields: [...fields, ...added] } : spec;
}

// The JSON type a field holds when the tool's schema doesn't say.
const FIELD_TYPES: Partial<Record<FormFieldSpec["type"], string>> = {
  integer: "integer", number: "number", boolean: "boolean", text: "string", date: "string", datetime: "string", multiselect: "array",
};

function typeProblem(type: string | undefined, value: unknown): string | null {
  switch (type) {
    case "integer": return typeof value === "number" && Number.isInteger(value) ? null : "must be a whole number";
    case "number": return typeof value === "number" && Number.isFinite(value) ? null : "must be a number";
    case "string": return typeof value === "string" ? null : "must be text";
    case "boolean": return typeof value === "boolean" ? null : "must be yes or no";
    case "array": return Array.isArray(value) ? null : "must be a list";
    case "object": return value !== null && typeof value === "object" && !Array.isArray(value) ? null : "must be an object";
    default: return null;
  }
}

/**
 * Why these values can't be submitted, or null. Checks every value that will be sent,
 * hidden prefills included, against the tool's own schema: its required list, then each
 * param's type, then `minimum`, `maximum`, `minLength`, `maxLength` and `pattern`. The
 * schema wins over the spec, so a model-built spec can't relabel an integer as text or
 * drop a limit; spec limits apply only where the schema has none. Absent (undefined)
 * optional values are skipped, but an empty string or list that will be sent is checked.
 * Run before confirming; custom field components get no native validation, so this is
 * what covers them.
 */
export function validateValues(spec: FormSpec, values: Record<string, unknown>): string | null {
  const tool = getMcpToolByName(spec.tool);
  const props = tool?.inputSchema?.properties ?? {};
  const fields = new Map(spec.fields.map((field) => [field.name, field]));
  const label = (name: string) => fields.get(name)?.label ?? name;
  const required = new Set([...(tool?.inputSchema?.required ?? []), ...spec.fields.filter((f) => f.required).map((f) => f.name)]);
  const names = [...new Set([...fields.keys(), ...Object.keys(props)])];
  const missing = names.filter((name) => required.has(name) && isEmpty(values[name]));
  if (missing.length > 0) return `Required: ${missing.map(label).join(", ")}`;
  for (const name of names) {
    const value = values[name];
    if (value === undefined) continue;
    const prop = Object.hasOwn(props, name) ? props[name] : undefined;
    const field = fields.get(name);
    const rule = { ...(field && limits(field as ParamSchema)), ...(prop && limits(prop)) };
    const type = typeof prop?.type === "string" ? prop.type : field && FIELD_TYPES[field.type];
    const problem = typeProblem(type, value) ?? limitProblem(rule, value);
    if (problem) return `${label(name)} ${problem}`;
  }
  return null;
}

function limitProblem(rule: ReturnType<typeof limits>, value: unknown): string | null {
  if (typeof value === "number") {
    if (rule.minimum !== undefined && value < rule.minimum) return `must be at least ${rule.minimum}`;
    if (rule.maximum !== undefined && value > rule.maximum) return `must be at most ${rule.maximum}`;
  }
  if (typeof value === "string") {
    const length = [...value].length;
    if (rule.minLength !== undefined && length < rule.minLength) return `must be at least ${rule.minLength} characters`;
    if (rule.maxLength !== undefined && length > rule.maxLength) return `must be at most ${rule.maxLength} characters`;
    if (rule.pattern !== undefined && !matches(rule.pattern, value)) return "is not in the expected format";
  }
  return null;
}

// A pattern JavaScript can't compile is left to the backend, not a form that never submits.
function matches(pattern: string, value: string): boolean {
  try {
    return new RegExp(pattern, "u").test(value);
  } catch {
    return true;
  }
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
      Object.entries(properties).map(([name, prop]) => paramField(tool.name, name, prop, required.has(name))),
    ),
  };
}

/**
 * The filters a picker offers for `source`, read from the source tool's own inputSchema:
 * an enum becomes a select, `format: "date"` a date input, an x-source param a picker,
 * so a lookup into orders can be narrowed by status or date without anyone listing them.
 * `source.filters` picks params by name, or `false` turns filters off.
 */
export function sourceFilters(source: OptionSource): FormFieldSpec[] {
  const own = ownFilters(source);
  if (!own.some((filter) => filter.source)) return own;
  // A filter can itself be a picker over another tool (customer_id over list_customers).
  // Resolve it like a form field: infer its search and paging, and add the params its
  // tool requires (business_id) as filters too, wired by "$.name" to the filter values the
  // nested picker gets. Added ones only narrow that picker, so this list doesn't wait for
  // them. No recursion: resolveSpec doesn't build filters, and nested pickers get none.
  const required = new Set(own.filter((filter) => filter.required).map((filter) => filter.name));
  return resolveSpec({ tool: source.tool, fields: own }).fields
    .map((filter) => ({ ...filter, required: required.has(filter.name) }))
    .sort((a, b) => Number(!!b.required) - Number(!!a.required));
}

/** The source tool's params a user can narrow the list by, unresolved. */
function ownFilters(source: OptionSource): FormFieldSpec[] {
  const tool = getMcpToolByName(source.tool);
  if (!tool || source.filters === false) return [];
  const explicit = source.filters;
  // Already driven by the picker or wired to another field.
  const paging = source.paging || undefined;
  const taken = new Set([source.search, paging?.param, paging?.sizeParam, ...Object.keys(source.params ?? {})]);
  const required = new Set(tool.inputSchema?.required ?? []);
  return Object.entries(tool.inputSchema?.properties ?? {})
    .filter(([name]) => (explicit ? explicit.includes(name) : !taken.has(name)))
    .map(([name, prop]) => paramField(source.tool, name, prop, required.has(name)))
    // A JSON box is no way to narrow a list; name such a param in `filters` to show it anyway.
    .filter((field) => explicit || field.required || field.type !== "json")
    // Required ones (an unwired business_id…) first: the list waits for them.
    .sort((a, b) => Number(!!b.required) - Number(!!a.required));
}

// Common names for a list tool's search and paging params (snake, camel, kebab alike).
const SEARCH = /^(q|query|search|keywords?|term|search_?term|searchterm)$/i;
const PAGE = /^(page|page_?no|page_?number|pagenumber)$/i;
const OFFSET = /^(offset|skip|start)$/i;
const SIZE = /^(limit|size|per_?page|perpage|page_?size|pagesize|take|count|max_?results)$/i;
const ID_LIKE = /(_id|Id|ID)$/;

/**
 * Fill in what `source` leaves out, from its tool's inputSchema:
 *  - `search`: a string param named q/query/search/keyword/term;
 *  - `paging`: page (or offset/skip) plus limit/per_page/page_size, at its default size or 50;
 *  - `params`: the tool's required or `*_id` params that `scope` (the form's fields and
 *    prefilled values) already holds, so customers listed in a business form are that
 *    business's customers. Required params left unwired become required filters.
 * `search: false` / `paging: false` turn detection off; explicit values always win.
 */
export function resolveSource(source: OptionSource, scope: string[] = [], self?: string): OptionSource {
  const props = getMcpToolByName(source.tool)?.inputSchema?.properties;
  if (!props) return source;
  const names = Object.keys(props);
  const find = (re: RegExp, ok: (p: ParamSchema) => boolean) => names.find((n) => re.test(n) && ok(props[n]));
  const isString = (p: ParamSchema) => !p.type || p.type === "string";
  const isNumber = (p: ParamSchema) => !p.type || p.type === "integer" || p.type === "number";
  const out: OptionSource = { ...source };

  if (out.search === undefined) out.search = find(SEARCH, isString);
  if (out.paging === undefined) {
    const sizeParam = find(SIZE, isNumber);
    const sizeProp = sizeParam ? props[sizeParam] : undefined;
    const max = typeof sizeProp?.maximum === "number" ? sizeProp.maximum : Infinity;
    const size = sizeParam ? Math.min(typeof sizeProp?.default === "number" ? sizeProp.default : 50, max) : undefined;
    const page = find(PAGE, isNumber);
    const offset = find(OFFSET, isNumber);
    if (page) out.paging = { param: page, ...(sizeParam ? { sizeParam, size } : {}) };
    // Offset paging can't step without a size.
    else if (offset && sizeParam) out.paging = { param: offset, style: "offset", sizeParam, size };
  }

  const required = new Set(getMcpToolByName(source.tool)?.inputSchema?.required ?? []);
  const taken = new Set([out.search, out.paging && out.paging.param, out.paging && out.paging.sizeParam]);
  for (const name of names) {
    if (name === self || taken.has(name) || out.params?.[name] !== undefined) continue;
    if ((required.has(name) || ID_LIKE.test(name)) && scope.includes(name)) {
      out.params = { ...out.params, [name]: `$.${name}` };
    }
  }
  return out;
}

/**
 * `spec` arranged by the dependency graph; adapters call this. A picker whose tool
 * requires a param the form doesn't hold gets that param as a field of its own, placed
 * above it, and so on up the chain: a refund's order picker over `list_orders(customer_id)`
 * over `list_customers(business_id)` asks business, then customer, then order. Each
 * source is then resolved against the form (see resolveSource).
 */
export function resolveSpec(spec: FormSpec, initial: Record<string, unknown> = {}): FormSpec {
  if (!spec.fields.some((field) => field.source)) return spec;
  const all = [...spec.fields];
  const held = (name: string) => all.some((field) => field.name === name) || Object.hasOwn(initial, name);
  // `all` grows while walked, so ancestors' own requirements are added too; `held` stops cycles.
  for (let i = 0; i < all.length; i++) {
    const { source, name: self, label } = all[i];
    const tool = source && getMcpToolByName(source.tool);
    if (!source || !tool) continue;
    const own = resolveSource(source, [], self); // search/paging params are the picker's own
    const taken = new Set([own.search, own.paging && own.paging.param, own.paging && own.paging.sizeParam]);
    for (const name of tool.inputSchema?.required ?? []) {
      const prop = tool.inputSchema.properties?.[name];
      if (!prop || name === self || taken.has(name) || source.params?.[name] !== undefined || held(name)) continue;
      all.push({ ...paramField(source.tool, name, prop, true), description: `Needed to list ${label ?? self}` });
    }
  }
  const scope = [...all.map((field) => field.name), ...Object.keys(initial)];
  const fields = all.map((field) =>
    field.source ? { ...field, source: resolveSource(field.source, scope, field.name) } : field,
  );
  return { ...spec, fields: sortByDependency(fields) };
}

/** True when `source`'s tool requires its search param: nothing lists until the user types. */
export function searchRequired(source: OptionSource): boolean {
  return !!source.search && !!getMcpToolByName(source.tool)?.inputSchema?.required?.includes(source.search);
}

/** Required filters still blank: the picker asks for these before listing anything. */
export function missingFilters(filters: FormFieldSpec[], filterValues: Record<string, unknown>): FormFieldSpec[] {
  return filters.filter((filter) => filter.required && isBlank(filterValues[filter.name]));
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
    searchRequired: source ? searchRequired(source) : false,
    filters: source ? sourceFilters(source) : [],
    ...(source ? { load: (opts?: Parameters<typeof loadOptions>[2]) => loadOptions(source, values, opts) } : {}),
  };
}

const isBlank = (value: unknown) => value == null || value === "" || (Array.isArray(value) && value.length === 0);

/** A date/datetime field's value as the browser input shows it: datetimes in local time. */
export function toDateInput(type: FormFieldSpec["type"], value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  if (type !== "datetime") return value.slice(0, 10);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** The browser input's value as the field's: a datetime becomes an ISO timestamp (UTC). */
export function fromDateInput(type: FormFieldSpec["type"], raw: string): string | undefined {
  if (!raw) return undefined;
  return type === "datetime" ? new Date(raw).toISOString() : raw;
}

/** Read a dotted path ("customer.name") from a value; undefined if any step is missing. */
function get(value: unknown, path: string): unknown {
  return resolveRef(`$.${path}`, value as Record<string, unknown>);
}

// ponytail: guesses a row's label from common keys when the source names none; set `label` when it guesses wrong.
const LABEL_KEYS = ["label", "name", "title", "display_name", "full_name", "email", "number", "code", "sku", "id"];
function rowLabel(row: Record<string, unknown>): string {
  const key = LABEL_KEYS.find((k) => row[k] != null && row[k] !== "");
  return key ? String(row[key]) : JSON.stringify(row);
}

/** "name" → row.name; "{sku} · {customer.name}" → filled template. */
/**
 * How a row reads in a list: the `label` template ("{name} · {email}", or one field's
 * path), else the first of a few common keys (label, name, title, …, id).
 */
export function itemLabel(item: unknown, label?: string): string {
  if (item == null || typeof item !== "object") return String(item);
  const row = item as Record<string, unknown>;
  return (label && formatLabel(label, row)) || rowLabel(row);
}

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
  {
    search = "",
    page = 1,
    filters = {},
    signal,
  }: { search?: string; page?: number; filters?: Record<string, unknown>; signal?: AbortSignal } = {},
): Promise<{ options: FormOption[]; hasMore: boolean }> {
  // Options load as soon as a form renders, with no click. The FormSpec comes from the
  // LLM, so a prompt-injected spec must not be able to trigger a write this way.
  const tool = (await loadMcpTools()).find((t) => t.name === source.tool);
  if (tool && !isReadOnlyTool(tool)) {
    throw new Error(`${source.tool} is not read-only; option sources must be GET or readOnlyHint tools`);
  }

  const input: Record<string, unknown> = {};
  // Empty filters are left out, so clearing one widens the list again.
  for (const [k, v] of Object.entries(filters)) if (!isBlank(v)) input[k] = v;
  for (const [k, v] of Object.entries(source.params ?? {})) input[k] = resolveRef(v, values);
  if (source.search && search) input[source.search] = search;

  const paging = source.paging || undefined;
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
    return { value: get(row, source.value), label: (source.label && formatLabel(source.label, row)) || rowLabel(row) };
  });
  const hasMore = !!paging && (paging.size ? list.length >= paging.size : list.length > 0);
  return { options, hasMore };
}
