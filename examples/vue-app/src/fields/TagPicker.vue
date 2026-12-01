<script setup lang="ts">
// The host's own multiselect, registered in main.ts for every multiselect field. The
// library says what the source can do (canSearch, canPage, filters, searchRequired) and
// which fields it still waits on (missing); `load` fetches one page.
import { computed, ref, watch } from "vue";
import { dependsOn, type FieldComponentProps, type FormOption } from "@zawmoelwin/mcp-view/core";

const props = defineProps<FieldComponentProps>();

const search = ref("");
const filterValues = ref<Record<string, unknown>>({});
const rows = ref<FormOption[]>([]);
const page = ref(1);
const hasMore = ref(false);
const error = ref<string | null>(null);
const loading = ref(false);
const labels = new Map<unknown, string>(props.field.options?.map((o) => [o.value, o.label]));

const chosen = computed<unknown[]>(() => (Array.isArray(props.value) ? props.value : []));
const waiting = computed(() =>
  props.missing.length > 0 || (props.searchRequired && !search.value) ||
  props.filters.some((filter) => filter.required && filterValues.value[filter.name] == null));
// A source lists remotely; enum options are filtered here.
const shown = computed(() =>
  props.load ? rows.value : (props.field.options ?? []).filter((o) => o.label.toLowerCase().includes(search.value.toLowerCase())));

// Every page request, the first and each "Load more", goes through this guard: a newer
// request aborts the one before, and a query change invalidates them all, so a late page
// from an earlier customer or search can't land in the current list.
const request: { id: number; controller: AbortController | null } = { id: 0, controller: null };

async function fetchPage(next: number) {
  request.controller?.abort();
  const controller = new AbortController();
  const id = ++request.id;
  request.controller = controller;
  loading.value = true;
  try {
    const result = await props.load!({ search: search.value, filters: filterValues.value, page: next, signal: controller.signal });
    if (id !== request.id) return; // a newer page or query replaced this one
    result.options.forEach((option) => labels.set(option.value, option.label));
    rows.value = next === 1 ? result.options : [...rows.value, ...result.options];
    hasMore.value = result.hasMore;
    page.value = next;
    error.value = null;
  } catch (caught) {
    if (id === request.id) error.value = String(caught);
  } finally {
    if (id === request.id) loading.value = false;
  }
}

// Reload when the search, a filter, or a field this one is scoped by changes.
watch(
  () => JSON.stringify([search.value, filterValues.value, dependsOn(props.field).map((name) => props.values[name]), waiting.value]),
  (_key, _old, onCleanup) => {
    rows.value = [];
    hasMore.value = false;
    if (!props.load || waiting.value) return;
    loading.value = true;
    const timer = setTimeout(() => void fetchPage(1), 250);
    onCleanup(() => {
      clearTimeout(timer);
      // The query changed (or the picker unmounted): no page asked for before counts.
      request.id++;
      request.controller?.abort();
      loading.value = false;
    });
  },
  { immediate: true },
);

const toggle = (item: unknown) =>
  props.onChange(chosen.value.includes(item) ? chosen.value.filter((c) => c !== item) : [...chosen.value, item]);
const setFilter = (name: string, next: string) => (filterValues.value = { ...filterValues.value, [name]: next || undefined });
const labelOf = (item: unknown) => labels.get(item) ?? String(item);
</script>

<template>
  <div class="tag-picker">
    <div class="tags">
      <span v-for="item in chosen" :key="String(item)" class="tag">
        {{ labelOf(item) }}
        <button type="button" :aria-label="`Remove ${labelOf(item)}`" @click="toggle(item)">×</button>
      </span>
    </div>
    <p v-if="missing.length > 0" class="muted">Choose {{ missing.join(", ") }} first</p>
    <template v-else>
      <label v-for="filter in filters" :key="filter.name" class="filter">
        {{ filter.label ?? filter.name }}
        <select v-if="filter.options" :value="String(filterValues[filter.name] ?? '')"
          @change="setFilter(filter.name, ($event.target as HTMLSelectElement).value)">
          <option value="">any</option>
          <option v-for="o in filter.options" :key="String(o.value)" :value="String(o.value)">{{ o.label }}</option>
        </select>
        <input v-else :type="filter.type === 'date' ? 'date' : 'text'" :value="String(filterValues[filter.name] ?? '')"
          @input="setFilter(filter.name, ($event.target as HTMLInputElement).value)" />
      </label>
      <input v-if="canSearch" v-model="search" type="search" :placeholder="searchRequired ? 'Type to search…' : 'Search…'" />
      <ul>
        <li v-for="option in shown" :key="String(option.value)">
          <label>
            <input type="checkbox" :checked="chosen.includes(option.value)" @change="toggle(option.value)" />
            {{ option.label }}
          </label>
        </li>
      </ul>
      <p v-if="loading" class="muted">Loading…</p>
      <p v-if="!waiting && !loading && shown.length === 0" class="muted">No matches</p>
      <button v-if="canPage && hasMore && !loading" type="button" @click="fetchPage(page + 1)">Load more</button>
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
  </div>
</template>
