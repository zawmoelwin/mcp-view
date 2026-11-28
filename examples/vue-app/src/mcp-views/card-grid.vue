<script setup lang="ts">
import { extractList } from "@zawmoelwin/mcp-view/core";
import type { ToolViewProps } from "@zawmoelwin/mcp-view/vue";

// Filename has to match the `display` name in mcp-views.json: "card-grid".
const { toolName, result } = defineProps<ToolViewProps>();

// A list, or the first list in an object like { rates: [...] }.
const rows = (extractList(result) ?? Object.values(result ?? {}).find(Array.isArray) ?? []) as Record<string, unknown>[];
const flat = (row: Record<string, unknown>) =>
  Object.entries(row).filter(([, value]) => !Array.isArray(value));
</script>

<template>
  <ul class="grid">
    <li v-for="(row, i) in rows" :key="i" class="card">
      <p v-for="[key, value] in flat(row)" :key="key">
        <b>{{ key }}</b> {{ String(value) }}
      </p>
    </li>
    <li class="muted">via {{ toolName }}</li>
  </ul>
</template>
