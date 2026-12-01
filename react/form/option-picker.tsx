import { useEffect, useMemo, useRef, useState } from "react";
import { dependsOn, loadOptions, missingDeps, missingFilters, searchRequired, sourceFilters } from "../../core/form";
import type { FormOption } from "../../core/types";
import { JsonInput, PlainInput, type FieldProps } from "./inputs";

const PAGE_SIZE = 50;

/**
 * Searchable single/multi picker; inline options page locally, sources page remotely.
 * A source's filters (status, dates…) narrow the list; `nested` pickers, i.e. filters
 * themselves, get none, so two sources filtering by each other can't recurse.
 */
export function OptionPicker({
  field,
  value,
  onChange,
  values,
  nested = false,
}: FieldProps & { values: Record<string, unknown>; nested?: boolean }) {
  const multiple = field.type === "multiselect";
  const source = field.source;
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState<FormOption[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [filterValues, setFilterValues] = useState<Record<string, unknown>>({});
  const filters = useMemo(
    () => (source && !nested ? sourceFilters(source) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(source), nested],
  );
  // Keep labels for selected options after searching or paging hides their rows.
  const labels = useRef(new Map<unknown, string>(field.options?.map((option) => [option.value, option.label])));
  const request = useRef(0);
  // Cancels the in-flight page when a newer search, a parent change or unmount replaces it.
  const inFlight = useRef<AbortController | null>(null);
  const missing = missingDeps(field, values);
  const queryKey = JSON.stringify([source, dependsOn(field).map((name) => values[name]), search, filterValues]);
  const hasFilter = Object.values(filterValues).some((v) => v !== undefined);
  // e.g. the business to list customers of, when the form doesn't already say
  const asking = missingFilters(filters, filterValues);
  const typeFirst = !!source && searchRequired(source) && !search.trim();
  const blocked = asking.length > 0 || typeFirst;

  const fetchPage = async (nextPage: number) => {
    if (!source || missing.length > 0 || blocked) return;
    const id = ++request.current;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    try {
      const result = await loadOptions(source, values, {
        search,
        page: nextPage,
        filters: filterValues,
        signal: controller.signal,
      });
      if (id !== request.current) return;
      for (const option of result.options) labels.current.set(option.value, option.label);
      setLoaded((previous) => {
        if (nextPage === 1) return result.options;
        // Rows can shift between page requests (offset paging over changing data), so a
        // later page may repeat an option already listed; keep the first occurrence.
        const seen = new Set(previous.map((option) => option.value));
        return [...previous, ...result.options.filter((option) => !seen.has(option.value))];
      });
      setHasMore(result.hasMore);
      setPage(nextPage);
      setError(null);
    } catch (error) {
      if (id === request.current) setError(String(error));
    } finally {
      if (id === request.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!source) return;
    setLoaded([]);
    setPage(1);
    setHasMore(false);
    setError(null);
    setLoading(missing.length === 0 && !blocked);
    // shortcut: fixed 300ms search debounce; expose it only if a host needs tuning.
    const timer = setTimeout(() => void fetchPage(1), search || hasFilter ? 300 : 0);
    return () => {
      clearTimeout(timer);
      // Invalidate immediately, including the gap before the next debounced fetch.
      request.current++;
      inFlight.current?.abort();
    };
    // queryKey tracks the source, its referenced values, and search by JSON content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  const filtered = (field.options ?? []).filter((option) => option.label.toLowerCase().includes(search.toLowerCase()));
  const visible = source ? loaded : filtered.slice(0, shown);
  const more = source ? hasMore : filtered.length > shown;
  const loadMore = () => source ? void fetchPage(page + 1) : setShown((count) => count + PAGE_SIZE);

  const chosen: unknown[] = multiple ? (Array.isArray(value) ? value : []) : value == null ? [] : [value];
  const labelOf = (value: unknown) => labels.current.get(value) ?? String(value);
  const toggle = (value: unknown) => {
    if (!multiple) {
      onChange(value);
      return;
    }
    onChange(chosen.includes(value) ? chosen.filter((item) => item !== value) : [...chosen, value]);
  };

  let summary = "Select…";
  if (missing.length > 0) summary = `Choose ${missing.join(", ")} first`;
  else if (chosen.length > 0) summary = multiple ? `${chosen.length} selected` : labelOf(chosen[0]);

  return (
    <>
      <details>
        <summary aria-disabled={missing.length > 0}>{summary}</summary>
        {missing.length === 0 && (
          <div>
            {filters.length > 0 && (
              <fieldset aria-label={`Filter ${field.label ?? field.name}`}>
                {filters.map((filter) => {
                  const props = {
                    field: filter,
                    value: filterValues[filter.name],
                    onChange: (next: unknown) => setFilterValues((previous) => ({ ...previous, [filter.name]: next })),
                  };
                  return (
                    <div key={filter.name}>
                      {filter.label ?? filter.name}{" "}
                      {filter.type === "select" || filter.type === "multiselect" ? (
                        <OptionPicker {...props} values={filterValues} nested />
                      ) : filter.type === "json" ? (
                        <JsonInput {...props} />
                      ) : (
                        <PlainInput {...props} />
                      )}
                    </div>
                  );
                })}
              </fieldset>
            )}
            {asking.length > 0 && <p>Choose {asking.map((f) => f.label ?? f.name).join(", ")} to list options</p>}
            {(!source || source.search) && (
              <input
                type="search"
                placeholder="Search…"
                aria-label={`Search ${field.label ?? field.name}`}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setShown(PAGE_SIZE);
                }}
              />
            )}
            <ul>
              {visible.map((option, index) => (
                <li key={index}>
                  <label>
                    <input
                      type={multiple ? "checkbox" : "radio"}
                      name={field.name}
                      checked={chosen.includes(option.value)}
                      onChange={() => toggle(option.value)}
                    />
                    {option.label}
                  </label>
                </li>
              ))}
            </ul>
            {typeFirst && asking.length === 0 && <p>Type to search</p>}
            {!loading && !blocked && visible.length === 0 && <p>No matches</p>}
            {loading && <p>Loading…</p>}
            {more && !loading && (
              <button type="button" onClick={loadMore}>
                Load more
              </button>
            )}
            {error && (
              <>
                <p role="alert">{error}</p>
                {/* e.g. after a 401 and a token refresh: the page that failed, without editing the search */}
                {!loading && (
                  <button type="button" onClick={() => void fetchPage(loaded.length === 0 ? 1 : page + 1)}>
                    Retry
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </details>
      {/* A radio can only pick another option; an optional single select also needs a way
          back to unset, e.g. a status filter back to the unfiltered list. */}
      {!multiple && !field.required && chosen.length > 0 && missing.length === 0 && (
        <button type="button" aria-label={`Clear ${field.label ?? field.name}`} onClick={() => onChange(undefined)}>
          Clear
        </button>
      )}
      {multiple && chosen.length > 0 && (
        <ul aria-label={`Selected ${field.label ?? field.name}`}>
          {chosen.map((value, index) => (
            <li key={index}>
              {labelOf(value)}{" "}
              <button type="button" aria-label={`Remove ${labelOf(value)}`} onClick={() => toggle(value)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
