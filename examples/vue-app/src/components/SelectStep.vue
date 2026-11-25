<script setup lang="ts">
// Vue port of the SelectStep half of react/wizard.tsx.
import { computed, ref } from "vue";
import { safeStringify, type StepDescriptor } from "@zawmoelwin/mcp-view/core";

const props = defineProps<{ step: StepDescriptor }>();
const emit = defineEmits<{ pick: [selection: unknown] }>();

const items = computed(() => props.step.selectFrom ?? []);
const multiple = computed(() => props.step.selectMode === "multi");
const chosen = ref<number[]>([]);
const toggle = (index: number) =>
  chosen.value = multiple.value
    ? chosen.value.includes(index)
      ? chosen.value.filter((i) => i !== index)
      : [...chosen.value, index]
    : [index];

// ponytail: guesses a row's label from common keys; add a label template to select steps
// when this guesses wrong.
const itemLabel = (item: unknown): string => {
  if (item == null || typeof item !== "object") return String(item);
  const row = item as Record<string, unknown>;
  const key = ["label", "name", "title", "sku", "id"].find((k) => row[k] != null);
  return key ? String(row[key]) : safeStringify(item);
};

const onSubmit = (event: Event) => {
  event.preventDefault();
  emit(
    "pick",
    multiple.value
      ? chosen.value.map((i) => items.value[i])
      : items.value[chosen.value[0]],
  );
};
</script>

<template>
  <form @submit="onSubmit">
    <p v-if="items.length === 0">Nothing to choose from</p>
    <ul>
      <li v-for="(item, index) in items" :key="index">
        <label>
          <input
            :type="multiple ? 'checkbox' : 'radio'"
            :name="step.stepId"
            :checked="chosen.includes(index)"
            @change="toggle(index)"
          />
          {{ itemLabel(item) }}
        </label>
      </li>
    </ul>
    <button type="submit" :disabled="chosen.length === 0">{{ step.action.label }}</button>
  </form>
</template>
