<script setup lang="ts">
// Vue port of react/form/option-picker.tsx: searchable picker, inline options page
// locally, x-source options page remotely.
import { computed, onUnmounted, ref, watch } from "vue";
import {
  dependsOn,
  loadOptions,
  missingDeps,
  type FormFieldSpec,
  type FormOption,
} from "@zawmoelwin/mcp-view/core";

const PAGE_SIZE = 50;

const props = defineProps<{
  field: FormFieldSpec;
  value: unknown;
  values: Record<string, unknown>;
}>();
const emit = defineEmits<{ change: [value: unknown] }>();

const multiple = computed(() => props.field.type === "multiselect");
const source = props.field.source;

const search = ref("");
const loaded = ref<FormOption[]>([]);
const page = ref(1);
const hasMore = ref(false);
const loading = ref(false);
const error = ref<string | null>(null);
const shown = ref(PAGE_SIZE);

// Labels of chosen options stay readable after a search or page hides their rows.
const labels = new Map<unknown, string>(
  (props.field.options ?? []).map((option) => [option.value, option.label]),
);
let request = 0;
let inFlight: AbortController | null = null;

const missing = computed(() => missingDeps(props.field, props.values));
const queryKey = computed(() =>
  JSON.stringify([source, dependsOn(props.field).map((name) => props.values[name]), search.value]),
);

const fetchPage = async (nextPage: number) => {
  if (!source || missing.value.length > 0) return;
  const id = ++request;
  inFlight?.abort();
  const controller = new AbortController();
  inFlight = controller;
  loading.value = true;
  try {
    const result = await loadOptions(source, props.values, {
      search: search.value,
      page: nextPage,
      signal: controller.signal,
    });
    if (id !== request) return;
    for (const option of result.options) labels.set(option.value, option.label);
    loaded.value =
      nextPage === 1
        ? result.options
        : // offset paging over changing data can repeat rows; keep the first occurrence.
          [
            ...loaded.value,
            ...result.options.filter((option) => !loaded.value.some((seen) => seen.value === option.value)),
          ];
    hasMore.value = result.hasMore;
    page.value = nextPage;
    error.value = null;
  } catch (e) {
    if (id === request) error.value = String(e);
  } finally {
    if (id === request) loading.value = false;
  }
};

watch(
  queryKey,
  (key, previous, onCleanup) => {
    if (!source) return;
    void key;
    loaded.value = [];
    page.value = 1;
    hasMore.value = false;
    error.value = null;
    loading.value = missing.value.length === 0;
    const timer = setTimeout(() => void fetchPage(1), search.value ? 300 : 0);
    onCleanup(() => {
      clearTimeout(timer);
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

const filtered = computed(() =>
  (props.field.options ?? []).filter((option) =>
    option.label.toLowerCase().includes(search.value.toLowerCase()),
  ),
);
const visible = computed(() => (source ? loaded.value : filtered.value.slice(0, shown.value)));
const more = computed(() => (source ? hasMore.value : filtered.value.length > shown.value));
const loadMore = () => {
  if (source) void fetchPage(page.value + 1);
  else shown.value += PAGE_SIZE;
};

const chosen = computed<unknown[]>(() =>
  multiple.value
    ? Array.isArray(props.value)
      ? props.value
      : []
    : props.value == null
      ? []
      : [props.value],
);
const labelOf = (value: unknown) => labels.get(value) ?? String(value);
const toggle = (value: unknown) => {
  if (!multiple.value) {
    emit("change", value);
    return;
  }
  emit(
    "change",
    chosen.value.includes(value)
      ? chosen.value.filter((item) => item !== value)
      : [...chosen.value, value],
  );
};

const onSearch = (event: Event) => {
  search.value = (event.target as HTMLInputElement).value;
  shown.value = PAGE_SIZE;
};

const summary = computed(() => {
  if (missing.value.length > 0) return `Choose ${missing.value.join(", ")} first`;
  if (chosen.value.length > 0)
    return multiple.value ? `${chosen.value.length} selected` : labelOf(chosen.value[0]);
  return "Select…";
});
</script>

<template>
  <details>
    <summary :aria-disabled="missing.length > 0">{{ summary }}</summary>
    <div v-if="missing.length === 0">
      <input
        type="search"
        placeholder="Search…"
        :aria-label="`Search ${field.label ?? field.name}`"
        :value="search"
        @input="onSearch"
      />
      <ul>
        <li v-for="(option, index) in visible" :key="index">
          <label>
            <input
              :type="multiple ? 'checkbox' : 'radio'"
              :name="field.name"
              :checked="chosen.includes(option.value)"
              @change="toggle(option.value)"
            />
            {{ option.label }}
          </label>
        </li>
      </ul>
      <p v-if="!loading && visible.length === 0">No matches</p>
      <p v-if="loading">Loading…</p>
      <button v-if="more && !loading" type="button" @click="loadMore">Load more</button>
      <template v-if="error">
        <p role="alert">{{ error }}</p>
        <button v-if="!loading" type="button" @click="fetchPage(loaded.length === 0 ? 1 : page + 1)">
          Retry
        </button>
      </template>
    </div>
  </details>
  <ul v-if="multiple && chosen.length > 0" :aria-label="`Selected ${field.label ?? field.name}`">
    <li v-for="(value, index) in chosen" :key="index">
      {{ labelOf(value) }}
      <button type="button" :aria-label="`Remove ${labelOf(value)}`" @click="toggle(value)">×</button>
    </li>
  </ul>
</template>
