<script setup lang="ts">
import type { ToolViewProps } from "@zawmoelwin/mcp-view/vue";

// mcp-views.json picks this with `{ "when": "empty", "display": "empty" }`.
defineProps<ToolViewProps>();
</script>

<template>
  <p class="muted">No results.</p>
</template>
