import { useEffect, useRef, useState } from "react";
import { dependsOn, type FieldComponentProps, type FormOption } from "@zawmoelwin/mcp-view/core";

/**
 * The host's own multiselect, registered in main.tsx for every multiselect field. The
 * library says what the source can do (canSearch, canPage, filters, searchRequired) and
 * which fields it still waits on (missing); `load` fetches one page.
 */
export default function TagPicker({ field, value, values, onChange, load, canSearch, canPage, searchRequired, filters, missing }: FieldComponentProps) {
  const chosen: unknown[] = Array.isArray(value) ? value : [];
  const [search, setSearch] = useState("");
  const [filterValues, setFilterValues] = useState<Record<string, unknown>>({});
  const [rows, setRows] = useState<FormOption[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const labels = useRef(new Map<unknown, string>());
  // Every page request, the first and each "Load more", goes through this guard: a newer
  // request aborts the one before, and a query change invalidates them all, so a late
  // page from an earlier customer or search can't land in the current list.
  const request = useRef<{ id: number; controller: AbortController | null }>({ id: 0, controller: null });

  const waiting = missing.length > 0 || (searchRequired && !search) ||
    filters.some((filter) => filter.required && filterValues[filter.name] == null);

  const fetchPage = async (next: number) => {
    request.current.controller?.abort();
    const controller = new AbortController();
    const id = ++request.current.id;
    request.current.controller = controller;
    setLoading(true);
    try {
      const result = await load!({ search, filters: filterValues, page: next, signal: controller.signal });
      if (id !== request.current.id) return; // a newer page or query replaced this one
      result.options.forEach((option) => labels.current.set(option.value, option.label));
      setRows((previous) => (next === 1 ? result.options : [...previous, ...result.options]));
      setHasMore(result.hasMore);
      setPage(next);
      setError(null);
    } catch (caught) {
      if (id === request.current.id) setError(String(caught));
    } finally {
      if (id === request.current.id) setLoading(false);
    }
  };

  // Reload when the search, a filter, or a field this one is scoped by changes.
  const query = JSON.stringify([search, filterValues, dependsOn(field).map((name) => values[name])]);
  useEffect(() => {
    setRows([]);
    setHasMore(false);
    if (!load || waiting) return;
    setLoading(true);
    const timer = setTimeout(() => void fetchPage(1), 250);
    return () => {
      clearTimeout(timer);
      // The query changed (or the picker unmounted): no page asked for before counts.
      request.current.id++;
      request.current.controller?.abort();
      setLoading(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, waiting]);

  const toggle = (item: unknown) => onChange(chosen.includes(item) ? chosen.filter((c) => c !== item) : [...chosen, item]);
  const setFilter = (name: string, next: string) => setFilterValues({ ...filterValues, [name]: next || undefined });
  // A source lists remotely; enum options are filtered here.
  const shown = load ? rows : (field.options ?? []).filter((o) => o.label.toLowerCase().includes(search.toLowerCase()));
  (field.options ?? []).forEach((option) => labels.current.set(option.value, option.label));

  return (
    <div className="tag-picker">
      <div className="tags">
        {chosen.map((item) => (
          <span className="tag" key={String(item)}>
            {labels.current.get(item) ?? String(item)}
            <button type="button" aria-label={`Remove ${labels.current.get(item) ?? item}`} onClick={() => toggle(item)}>×</button>
          </span>
        ))}
      </div>
      {missing.length > 0 ? (
        <p className="muted">Choose {missing.join(", ")} first</p>
      ) : (
        <>
          {filters.map((filter) => (
            <label className="filter" key={filter.name}>
              {filter.label ?? filter.name}{" "}
              {filter.options ? (
                <select value={String(filterValues[filter.name] ?? "")} onChange={(e) => setFilter(filter.name, e.target.value)}>
                  <option value="">any</option>
                  {filter.options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
                </select>
              ) : (
                <input type={filter.type === "date" ? "date" : "text"} value={String(filterValues[filter.name] ?? "")}
                  onChange={(e) => setFilter(filter.name, e.target.value)} />
              )}
            </label>
          ))}
          {canSearch && (
            <input type="search" placeholder={searchRequired ? "Type to search…" : "Search…"} value={search}
              onChange={(e) => setSearch(e.target.value)} />
          )}
          <ul>
            {shown.map((option) => (
              <li key={String(option.value)}>
                <label>
                  <input type="checkbox" checked={chosen.includes(option.value)} onChange={() => toggle(option.value)} /> {option.label}
                </label>
              </li>
            ))}
          </ul>
          {loading && <p className="muted">Loading…</p>}
          {!waiting && !loading && shown.length === 0 && <p className="muted">No matches</p>}
          {canPage && hasMore && !loading && <button type="button" onClick={() => void fetchPage(page + 1)}>Load more</button>}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
