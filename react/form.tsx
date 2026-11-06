/**
 * ToolForm — renders a FormSpec the LLM built for one tool call.
 *
 * The LLM decides field types, labels and choices (after reading x-source data);
 * this component only draws them. select/multiselect fields use a searchable,
 * paginated picker: inline `options` are filtered and paged locally, `source`
 * options are fetched page by page (and refetched when fields they depend on
 * change). Unstyled native elements, so the host app styles it. The host runs
 * the tool in onSubmit.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { dependsOn, loadOptions, missingDeps } from "../core";
import type { FormFieldSpec, FormOption, FormSpec } from "../core";

type Values = Record<string, unknown>;

export type ToolFormProps = {
  spec: FormSpec;
  /** prefill over the spec's defaults, e.g. currentStep(state).inputs */
  initial?: Values;
  submitLabel?: string;
  onSubmit: (values: Values) => void | Promise<void>;
};

const PAGE_SIZE = 50; // inline options shown per "Load more"

const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);

export function ToolForm({ spec, initial = {}, submitLabel, onSubmit }: ToolFormProps) {
  const [values, setValues] = useState<Values>(() => {
    const defaults: Values = {};
    for (const f of spec.fields) if (f.default !== undefined) defaults[f.name] = f.default;
    return { ...defaults, ...initial };
  });
  const [error, setError] = useState<string | null>(null);

  const set = (name: string, value: unknown) =>
    setValues((prev) => {
      const next = { ...prev, [name]: value };
      // A field whose options depended on this one now holds a stale choice; clear it.
      for (const f of spec.fields) if (dependsOn(f).includes(name)) delete next[f.name];
      return next;
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Native validation still runs first (it blocks invalid JSON); pickers can't use
    // `required`, so required fields are checked here.
    const missing = spec.fields.filter((f) => f.required && isEmpty(values[f.name]));
    if (missing.length > 0) {
      setError(`Required: ${missing.map((f) => f.label ?? f.name).join(", ")}`);
      return;
    }
    setError(null);
    void onSubmit(values);
  };

  return (
    <form onSubmit={submit}>
      {spec.fields.map((f) => {
        const props = { field: f, value: values[f.name], onChange: (v: unknown) => set(f.name, v) };
        return (
          <fieldset key={f.name} title={f.description}>
            <legend>
              {f.label ?? f.name}
              {f.required && " *"}
            </legend>
            {f.type === "select" || f.type === "multiselect" ? (
              <OptionPicker {...props} values={values} />
            ) : f.type === "json" ? (
              <JsonInput {...props} />
            ) : (
              <PlainInput {...props} />
            )}
          </fieldset>
        );
      })}
      {error && <p role="alert">{error}</p>}
      <button type="submit">{submitLabel ?? spec.submitLabel ?? "Submit"}</button>
    </form>
  );
}

type FieldProps = { field: FormFieldSpec; value: unknown; onChange: (value: unknown) => void };

/** Searchable, paginated single/multi picker in a native <details> dropdown. */
function OptionPicker({ field, value, onChange, values }: FieldProps & { values: Values }) {
  const multiple = field.type === "multiselect";
  const source = field.source;
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState<FormOption[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Labels of every option seen, so chosen items keep their label after search/paging hides them.
  const labels = useRef(new Map<unknown, string>(field.options?.map((o) => [o.value, o.label])));
  const request = useRef(0);
  const missing = missingDeps(field, values);
  const deps = JSON.stringify(dependsOn(field).map((d) => values[d]));

  const fetchPage = (p: number) => {
    if (!source || missing.length > 0) return;
    const id = ++request.current; // only the latest request may update state
    setLoading(true);
    loadOptions(source, values, { search, page: p }).then(
      (r) => {
        if (id !== request.current) return;
        for (const o of r.options) labels.current.set(o.value, o.label);
        setLoaded((prev) => (p === 1 ? r.options : [...prev, ...r.options]));
        setHasMore(r.hasMore);
        setPage(p);
        setError(null);
        setLoading(false);
      },
      (e) => {
        if (id !== request.current) return;
        setError(String(e));
        setLoading(false);
      },
    );
  };

  useEffect(() => {
    if (!source) return;
    setLoaded([]);
    // ponytail: fixed 300ms debounce on search; make it a prop if it needs tuning.
    const timer = setTimeout(() => fetchPage(1), search ? 300 : 0);
    return () => clearTimeout(timer);
    // `values` is only read through the deps it references, tracked by `deps`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps, search]);

  // Inline options: filter and page locally.
  const [shown, setShown] = useState(PAGE_SIZE);
  const filtered = (field.options ?? []).filter((o) => o.label.toLowerCase().includes(search.toLowerCase()));
  const visible = source ? loaded : filtered.slice(0, shown);
  const more = source ? hasMore : filtered.length > shown;
  const loadMore = () => (source ? fetchPage(page + 1) : setShown((n) => n + PAGE_SIZE));

  const chosen: unknown[] = multiple ? (Array.isArray(value) ? value : []) : value == null ? [] : [value];
  const labelOf = (v: unknown) => labels.current.get(v) ?? String(v);
  const toggle = (v: unknown) =>
    multiple
      ? onChange(chosen.includes(v) ? chosen.filter((c) => c !== v) : [...chosen, v])
      : onChange(v);

  const summary =
    missing.length > 0
      ? `Choose ${missing.join(", ")} first`
      : chosen.length === 0
        ? "Select…"
        : multiple
          ? `${chosen.length} selected`
          : labelOf(chosen[0]);

  return (
    <>
      <details>
        <summary aria-disabled={missing.length > 0}>{summary}</summary>
        {missing.length === 0 && (
          <div>
            <input
              type="search"
              placeholder="Search…"
              aria-label={`Search ${field.label ?? field.name}`}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setShown(PAGE_SIZE);
              }}
            />
            <ul>
              {visible.map((o, i) => (
                <li key={i}>
                  <label>
                    <input
                      type={multiple ? "checkbox" : "radio"}
                      name={field.name}
                      checked={chosen.includes(o.value)}
                      onChange={() => toggle(o.value)}
                    />
                    {o.label}
                  </label>
                </li>
              ))}
            </ul>
            {!loading && visible.length === 0 && <p>No matches</p>}
            {loading && <p>Loading…</p>}
            {more && !loading && (
              <button type="button" onClick={loadMore}>
                Load more
              </button>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        )}
      </details>
      {multiple && chosen.length > 0 && (
        <ul aria-label={`Selected ${field.label ?? field.name}`}>
          {chosen.map((v, i) => (
            <li key={i}>
              {labelOf(v)}{" "}
              <button type="button" aria-label={`Remove ${labelOf(v)}`} onClick={() => toggle(v)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Object values: the LLM fills them; the user reviews/edits as JSON. */
function JsonInput({ field, value, onChange }: FieldProps) {
  const [raw, setRaw] = useState(value == null ? "" : JSON.stringify(value, null, 2));
  return (
    <textarea
      aria-label={field.label ?? field.name}
      rows={Math.min(12, raw.split("\n").length + 1)}
      value={raw}
      onChange={(e) => {
        setRaw(e.target.value);
        try {
          onChange(e.target.value.trim() ? JSON.parse(e.target.value) : undefined);
          e.target.setCustomValidity("");
        } catch {
          e.target.setCustomValidity("Invalid JSON");
        }
      }}
    />
  );
}

function PlainInput({ field, value, onChange }: FieldProps) {
  const name = field.label ?? field.name;
  if (field.type === "boolean") {
    return (
      <input type="checkbox" aria-label={name} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
    );
  }
  const numeric = field.type === "integer" || field.type === "number";
  return (
    <input
      aria-label={name}
      type={numeric ? "number" : "text"}
      step={field.type === "integer" ? 1 : "any"}
      value={value == null ? "" : String(value)}
      onChange={(e) => {
        const raw = e.target.value;
        onChange(raw === "" ? undefined : numeric ? Number(raw) : raw);
      }}
    />
  );
}
