<script setup lang="ts">
// Vue port of react/form/inputs.tsx: the plain and JSON field renderers.
import { ref } from "vue";
import type { FormFieldSpec } from "@zawmoelwin/mcp-view/core";

const props = defineProps<{ field: FormFieldSpec; value: unknown }>();
const emit = defineEmits<{ change: [value: unknown] }>();

const name = () => props.field.label ?? props.field.name;
const numeric = () => props.field.type === "integer" || props.field.type === "number";

// Object/array values: the LLM filled them in, the user reviews them as JSON.
const raw = ref(props.value == null ? "" : JSON.stringify(props.value, null, 2));

const onText = (event: Event) => {
  const value = (event.target as HTMLInputElement).value;
  emit("change", value === "" ? undefined : numeric() ? Number(value) : value);
};

const onJson = (event: Event) => {
  const target = event.target as HTMLTextAreaElement;
  raw.value = target.value;
  try {
    emit("change", target.value.trim() ? JSON.parse(target.value) : undefined);
    target.setCustomValidity("");
  } catch {
    target.setCustomValidity("Invalid JSON");
  }
};
</script>

<template>
  <input
    v-if="field.type === 'boolean'"
    type="checkbox"
    :aria-label="name()"
    :checked="value === true"
    @change="emit('change', ($event.target as HTMLInputElement).checked)"
  />
  <textarea
    v-else-if="field.type === 'json'"
    :aria-label="name()"
    :rows="Math.min(12, raw.split('\n').length + 1)"
    :value="raw"
    @input="onJson"
  />
  <input
    v-else
    :aria-label="name()"
    :type="numeric() ? 'number' : 'text'"
    :step="field.type === 'integer' ? 1 : 'any'"
    :value="value == null ? '' : String(value)"
    @input="onText"
  />
</template>
