<!--
  Searchable single/multi picker, built on core's loadOptions, sourceFilters, missingDeps,
  missingFilters and searchRequired (the same helpers React's and Vue's pickers use).
  Inline options page locally; sources page remotely. `nested` pickers (filters that are
  pickers themselves) get no filters, so two sources filtering by each other can't recurse.
-->
<script lang="ts">
  import {
    dependsOn,
    loadOptions,
    missingDeps,
    missingFilters,
    searchRequired,
    sourceFilters,
    type FormFieldSpec,
    type FormOption,
  } from "@zawmoelwin/mcp-view/core";
  import { untrack } from "svelte";
  import Input from "./Input.svelte";
  import Self from "./OptionPicker.svelte";

  type Props = {
    field: FormFieldSpec;
    value: unknown;
    values: Record<string, unknown>;
    onChange: (value: unknown) => void;
    nested?: boolean;
  };
  let { field, value, values, onChange, nested = false }: Props = $props();

  const PAGE_SIZE = 50;
  const name = $derived(field.label ?? field.name);
  const multiple = $derived(field.type === "multiselect");
  const filters = $derived(field.source && !nested ? sourceFilters(field.source) : []);
  let filterValues = $state<Record<string, unknown>>({});
  let search = $state("");
  let loaded = $state.raw<FormOption[]>([]);
  let page = $state(1);
  let hasMore = $state(false);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let shown = $state(PAGE_SIZE);
  // Keep labels for selected options after searching or paging hides their rows.
  const labels = new Map<unknown, string>();
  $effect.pre(() => field.options?.forEach((option) => labels.set(option.value, option.label)));

  const missing = $derived(missingDeps(field, values));
  // e.g. the business to list customers of, when the form doesn't already say
  const asking = $derived(missingFilters(filters, filterValues));
  const typeFirst = $derived(!!field.source && searchRequired(field.source) && !search.trim());
  const blocked = $derived(asking.length > 0 || typeFirst);

  let request = 0;
  // Cancels the in-flight page when a newer search, a parent change or unmount replaces it.
  let inFlight: AbortController | null = null;

  async function fetchPage(nextPage: number) {
    const source = field.source;
    if (!source || missing.length > 0 || blocked) return;
    const id = ++request;
    inFlight?.abort();
    const controller = new AbortController();
    inFlight = controller;
    loading = true;
    try {
      const result = await loadOptions(source, values, { search, page: nextPage, filters: filterValues, signal: controller.signal });
      if (id !== request) return;
      for (const option of result.options) labels.set(option.value, option.label);
      // Rows can shift between pages (offset paging over changing data): keep the first one.
      const seen = new Set(loaded.map((option) => option.value));
      loaded = nextPage === 1 ? result.options : [...loaded, ...result.options.filter((option) => !seen.has(option.value))];
      hasMore = result.hasMore;
      page = nextPage;
      error = null;
    } catch (caught) {
      if (id === request) error = String(caught);
    } finally {
      if (id === request) loading = false;
    }
  }

  // Refetch page 1 when the source, the values it reads, the search or the filters change.
  const queryKey = $derived(JSON.stringify([field.source, dependsOn(field).map((dep) => values[dep]), search, filterValues]));
  // Only the key is tracked: other values (the form's, `missing`) change on every edit.
  $effect(() => {
    void queryKey;
    const timer = untrack(() => {
      if (!field.source) return undefined;
      loaded = [];
      page = 1;
      hasMore = false;
      error = null;
      loading = missing.length === 0 && !blocked;
      // ponytail: fixed 300ms search debounce, like the other adapters.
      const typed = search || Object.values(filterValues).some((v) => v !== undefined);
      return setTimeout(() => void fetchPage(1), typed ? 300 : 0);
    });
    return () => {
      clearTimeout(timer);
      // Invalidate immediately, including the gap before the next debounced fetch.
      request++;
      inFlight?.abort();
    };
  });

  const filtered = $derived((field.options ?? []).filter((option) => option.label.toLowerCase().includes(search.toLowerCase())));
  const visible = $derived(field.source ? loaded : filtered.slice(0, shown));
  const more = $derived(field.source ? hasMore : filtered.length > shown);
  const chosen = $derived<unknown[]>(multiple ? (Array.isArray(value) ? value : []) : value == null ? [] : [value]);
  const labelOf = (item: unknown) => labels.get(item) ?? String(item);
  const toggle = (item: unknown) =>
    onChange(!multiple ? item : chosen.includes(item) ? chosen.filter((c) => c !== item) : [...chosen, item]);
  const summary = $derived(
    missing.length > 0
      ? `Choose ${missing.join(", ")} first`
      : chosen.length > 0
        ? multiple
          ? `${chosen.length} selected`
          : labelOf(chosen[0])
        : "Select…",
  );
</script>

<details>
  <summary aria-disabled={missing.length > 0}>{summary}</summary>
  {#if missing.length === 0}
    <div>
      {#if filters.length > 0}
        <fieldset aria-label="Filter {name}">
          {#each filters as filter (filter.name)}
            {@const set = (next: unknown) => (filterValues = { ...filterValues, [filter.name]: next })}
            <div>
              {filter.label ?? filter.name}
              {#if filter.type === "select" || filter.type === "multiselect"}
                <Self field={filter} value={filterValues[filter.name]} values={filterValues} onChange={set} nested />
              {:else}
                <Input field={filter} value={filterValues[filter.name]} onChange={set} />
              {/if}
            </div>
          {/each}
        </fieldset>
      {/if}
      {#if asking.length > 0}
        <p>Choose {asking.map((f) => f.label ?? f.name).join(", ")} to list options</p>
      {/if}
      {#if !field.source || field.source.search}
        <input
          type="search"
          placeholder="Search…"
          aria-label="Search {name}"
          value={search}
          oninput={(e) => {
            search = e.currentTarget.value;
            shown = PAGE_SIZE;
          }}
        />
      {/if}
      <ul>
        {#each visible as option, index (index)}
          <li>
            <label>
              <input
                type={multiple ? "checkbox" : "radio"}
                name={field.name}
                checked={chosen.includes(option.value)}
                onchange={() => toggle(option.value)}
              />
              {option.label}
            </label>
          </li>
        {/each}
      </ul>
      {#if typeFirst && asking.length === 0}<p>Type to search</p>{/if}
      {#if !loading && !blocked && visible.length === 0}<p>No matches</p>{/if}
      {#if loading}<p>Loading…</p>{/if}
      {#if more && !loading}
        <button type="button" onclick={() => (field.source ? void fetchPage(page + 1) : (shown += PAGE_SIZE))}>Load more</button>
      {/if}
      {#if error}
        <p role="alert">{error}</p>
        {#if !loading}
          <!-- e.g. after a 401 and a token refresh: the page that failed, without editing the search -->
          <button type="button" onclick={() => void fetchPage(loaded.length === 0 ? 1 : page + 1)}>Retry</button>
        {/if}
      {/if}
    </div>
  {/if}
</details>
<!-- A radio can only pick another option; an optional single select also needs a way back to unset. -->
{#if !multiple && !field.required && chosen.length > 0 && missing.length === 0}
  <button type="button" aria-label="Clear {name}" onclick={() => onChange(undefined)}>Clear</button>
{/if}
{#if multiple && chosen.length > 0}
  <ul aria-label="Selected {name}">
    {#each chosen as item, index (index)}
      <li>
        {labelOf(item)}
        <button type="button" aria-label="Remove {labelOf(item)}" onclick={() => toggle(item)}>×</button>
      </li>
    {/each}
  </ul>
{/if}
