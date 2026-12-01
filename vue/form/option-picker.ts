import { computed, defineComponent, getCurrentInstance, h, onUnmounted, ref, watch, type Component, type PropType } from "vue";
import { dependsOn, loadOptions, missingDeps, missingFilters, searchRequired, sourceFilters } from "../../core/form";
import type { FormOption } from "../../core/types";
import { fieldProps, JsonInput, PlainInput } from "./inputs";

const PAGE_SIZE = 50;

/**
 * Searchable single/multi picker; inline options page locally, sources page remotely.
 * A source's filters (status, dates…) narrow the list; `nested` pickers, i.e. filters
 * themselves, get none, so two sources filtering by each other can't recurse.
 */
export const OptionPicker = defineComponent({
  name: "McpOptionPicker",
  props: {
    ...fieldProps,
    values: { type: Object as PropType<Record<string, unknown>>, required: true },
    nested: { type: Boolean, default: false },
  },
  setup(props) {
    const self = getCurrentInstance()!.type as Component;
    const filterValues = ref<Record<string, unknown>>({});
    const filters = computed(() => (props.field.source && !props.nested ? sourceFilters(props.field.source) : []));
    const multiple = computed(() => props.field.type === "multiselect");
    const search = ref("");
    const loaded = ref<FormOption[]>([]);
    const page = ref(1);
    const hasMore = ref(false);
    const loading = ref(false);
    const error = ref<string | null>(null);
    const shown = ref(PAGE_SIZE);
    // Keep labels for selected options after searching or paging hides their rows.
    const labels = new Map<unknown, string>(props.field.options?.map((option) => [option.value, option.label]));
    let request = 0;
    // Cancels the in-flight page when a newer search, a parent change or unmount replaces it.
    let inFlight: AbortController | null = null;
    const missing = computed(() => missingDeps(props.field, props.values));
    // e.g. the business to list customers of, when the form doesn't already say
    const asking = computed(() => missingFilters(filters.value, filterValues.value));
    const typeFirst = computed(() => !!props.field.source && searchRequired(props.field.source) && !search.value.trim());
    const blocked = computed(() => asking.value.length > 0 || typeFirst.value);

    const fetchPage = async (nextPage: number) => {
      const source = props.field.source;
      if (!source || missing.value.length > 0 || blocked.value) return;
      const id = ++request;
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      loading.value = true;
      try {
        const result = await loadOptions(source, props.values, {
          search: search.value,
          page: nextPage,
          filters: filterValues.value,
          signal: controller.signal,
        });
        if (id !== request) return;
        for (const option of result.options) labels.set(option.value, option.label);
        // Rows can shift between page requests (offset paging over changing data), so a
        // later page may repeat an option already listed; keep the first occurrence.
        const seen = new Set(loaded.value.map((option) => option.value));
        loaded.value = nextPage === 1 ? result.options : [...loaded.value, ...result.options.filter((option) => !seen.has(option.value))];
        hasMore.value = result.hasMore;
        page.value = nextPage;
        error.value = null;
      } catch (caught) {
        if (id === request) error.value = String(caught);
      } finally {
        if (id === request) loading.value = false;
      }
    };

    // Tracks the source, its referenced values, and search by JSON content.
    const queryKey = computed(() =>
      JSON.stringify([
        props.field.source,
        dependsOn(props.field).map((name) => props.values[name]),
        search.value,
        filterValues.value,
      ]),
    );
    watch(
      queryKey,
      (_key, _previous, onCleanup) => {
        if (!props.field.source) return;
        loaded.value = [];
        page.value = 1;
        hasMore.value = false;
        error.value = null;
        loading.value = missing.value.length === 0 && !blocked.value;
        // shortcut: fixed 300ms search debounce; expose it only if a host needs tuning.
        const hasFilter = Object.values(filterValues.value).some((v) => v !== undefined);
        const timer = setTimeout(() => void fetchPage(1), search.value || hasFilter ? 300 : 0);
        onCleanup(() => {
          clearTimeout(timer);
          // Invalidate immediately, including the gap before the next debounced fetch.
          request++;
          inFlight?.abort();
        });
      },
      { immediate: true },
    );
    onUnmounted(() => {
      request++;
      inFlight?.abort();
    });

    return () => {
      const { field, value, onChange } = props;
      const source = field.source;
      const name = field.label ?? field.name;
      const filtered = (field.options ?? []).filter((option) => option.label.toLowerCase().includes(search.value.toLowerCase()));
      const visible = source ? loaded.value : filtered.slice(0, shown.value);
      const more = source ? hasMore.value : filtered.length > shown.value;
      const loadMore = () => (source ? void fetchPage(page.value + 1) : (shown.value += PAGE_SIZE));

      const chosen: unknown[] = multiple.value ? (Array.isArray(value) ? value : []) : value == null ? [] : [value];
      const labelOf = (item: unknown) => labels.get(item) ?? String(item);
      const toggle = (item: unknown) =>
        onChange(!multiple.value ? item : chosen.includes(item) ? chosen.filter((c) => c !== item) : [...chosen, item]);

      let summary = "Select…";
      if (missing.value.length > 0) summary = `Choose ${missing.value.join(", ")} first`;
      else if (chosen.length > 0) summary = multiple.value ? `${chosen.length} selected` : labelOf(chosen[0]);

      return [
        h("details", [
          h("summary", { "aria-disabled": missing.value.length > 0 }, summary),
          missing.value.length === 0 &&
            h("div", [
              filters.value.length > 0 &&
                h(
                  "fieldset",
                  { "aria-label": `Filter ${name}` },
                  filters.value.map((filter) => {
                    const input = {
                      field: filter,
                      value: filterValues.value[filter.name],
                      onChange: (next: unknown) => (filterValues.value = { ...filterValues.value, [filter.name]: next }),
                    };
                    return h("div", { key: filter.name }, [
                      `${filter.label ?? filter.name} `,
                      filter.type === "select" || filter.type === "multiselect"
                        ? h(self, { ...input, values: filterValues.value, nested: true })
                        : h(filter.type === "json" ? JsonInput : PlainInput, input),
                    ]);
                  }),
                ),
              asking.value.length > 0 && h("p", `Choose ${asking.value.map((f) => f.label ?? f.name).join(", ")} to list options`),
              (!source || source.search) &&
                h("input", {
                  type: "search",
                  placeholder: "Search…",
                  "aria-label": `Search ${name}`,
                  value: search.value,
                  onInput: (event: Event) => {
                    search.value = (event.target as HTMLInputElement).value;
                    shown.value = PAGE_SIZE;
                  },
                }),
              h(
                "ul",
                visible.map((option, index) =>
                  h("li", { key: index }, [
                    h("label", [
                      h("input", {
                        type: multiple.value ? "checkbox" : "radio",
                        name: field.name,
                        checked: chosen.includes(option.value),
                        onChange: () => toggle(option.value),
                      }),
                      option.label,
                    ]),
                  ]),
                ),
              ),
              typeFirst.value && asking.value.length === 0 && h("p", "Type to search"),
              !loading.value && !blocked.value && visible.length === 0 && h("p", "No matches"),
              loading.value && h("p", "Loading…"),
              more && !loading.value && h("button", { type: "button", onClick: loadMore }, "Load more"),
              error.value && h("p", { role: "alert" }, error.value),
              // e.g. after a 401 and a token refresh: the page that failed, without editing the search
              error.value && !loading.value &&
                h("button", { type: "button", onClick: () => void fetchPage(loaded.value.length === 0 ? 1 : page.value + 1) }, "Retry"),
            ]),
        ]),
        // A radio can only pick another option; an optional single select also needs a way
        // back to unset, e.g. a status filter back to the unfiltered list.
        !multiple.value && !field.required && chosen.length > 0 && missing.value.length === 0 &&
          h("button", { type: "button", "aria-label": `Clear ${name}`, onClick: () => onChange(undefined) }, "Clear"),
        multiple.value && chosen.length > 0 &&
          h(
            "ul",
            { "aria-label": `Selected ${name}` },
            chosen.map((item, index) =>
              h("li", { key: index }, [
                `${labelOf(item)} `,
                h("button", { type: "button", "aria-label": `Remove ${labelOf(item)}`, onClick: () => toggle(item) }, "×"),
              ]),
            ),
          ),
      ];
    };
  },
});
