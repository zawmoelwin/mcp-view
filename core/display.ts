/**
 * Display resolution — framework-agnostic, pure.
 *
 * Given a tool name and the response it returned, decide which view spec to use:
 *   1. the tool's mcp-views.json entry (else the "_default" entry),
 *   2. if it has `rules`, the first whose `when` matches the response shape, else its `default`,
 *   3. otherwise the entry's own flat spec.
 *
 * Returns a ViewSpec ({ component? , display?, config? }). The UI adapter maps the
 * name to an actual component — this module knows nothing about React/components.
 */
import { getViewEntry } from "./config";
import type { ResolvedView, ViewSpec } from "./types";

const LIST_KEYS = ["items", "data", "results", "rows"] as const;

/** Return the array a result represents (itself, or a wrapped list), else null. */
export function extractList(result: unknown): unknown[] | null {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object") {
    const r = result as Record<string, unknown>;
    for (const k of LIST_KEYS) if (Array.isArray(r[k])) return r[k] as unknown[];
  }
  return null;
}

/** Resolve a "$.step.field.path" reference against the context, else return the literal. */
export function resolveRef(ref: unknown, ctx: Record<string, unknown>): unknown {
  if (typeof ref !== "string" || !ref.startsWith("$.")) return ref;
  let cur: unknown = ctx;
  for (const part of ref.slice(2).split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/**
 * JSON.stringify for display that can't throw: BigInt becomes a string and a circular
 * reference becomes "[Circular]". A value shared between branches (not a cycle) is
 * printed in full each time.
 */
export function safeStringify(value: unknown): string {
  const ancestors: unknown[] = [];
  const text = JSON.stringify(
    value,
    function (this: unknown, _key, current: unknown) {
      if (typeof current === "bigint") return current.toString();
      if (typeof current !== "object" || current === null) return current;
      // `this` is the object holding `current`; drop ancestors that aren't on this path.
      while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
      if (ancestors.includes(current)) return "[Circular]";
      ancestors.push(current);
      return current;
    },
    2,
  );
  return text ?? String(value); // undefined, functions, symbols
}

export function isEmptyResult(result: unknown): boolean {
  if (result == null || result === "") return true;
  const list = extractList(result);
  if (list) return list.length === 0;
  if (typeof result === "object") return Object.keys(result as object).length === 0;
  return false;
}

/** Evaluate one `when` shape predicate against a response. */
export function matchWhen(result: unknown, when: string): boolean {
  if (when.startsWith("has:")) {
    if (result == null || typeof result !== "object" || Array.isArray(result)) return false;
    const keys = when.slice(4).split(",").map((s) => s.trim()).filter(Boolean);
    // Own keys only: `in` would also find inherited ones, so "has:constructor" matched everything.
    return keys.every((k) => Object.hasOwn(result, k));
  }
  switch (when) {
    case "empty":
      return isEmptyResult(result);
    case "array":
      return extractList(result) !== null;
    case "object":
      return (
        result != null &&
        typeof result === "object" &&
        !Array.isArray(result) &&
        extractList(result) === null
      );
    case "primitive":
      return ["string", "number", "boolean"].includes(typeof result);
    default:
      return false;
  }
}

function flat(spec: ViewSpec): ResolvedView {
  return { component: spec.component, display: spec.display, config: spec.config };
}

/**
 * Resolve the view spec for a tool's response. Rules are evaluated in author order,
 * so put the most specific `when` first. Falls back to the "_default" registry entry.
 */
export function resolveView(toolName: string, result: unknown): ResolvedView {
  const entry = getViewEntry(toolName) ?? getViewEntry("_default");
  if (!entry) return {};
  if (entry.rules && entry.rules.length > 0) {
    for (const rule of entry.rules) {
      if (matchWhen(result, rule.when)) return flat(rule);
    }
    return entry.default ? flat(entry.default) : {};
  }
  return flat(entry);
}
