<script setup lang="ts">
import type { ToolViewProps } from "@zawmoelwin/mcp-view/vue";

// The `_default` display in mcp-views.json: any result without a view of its own.
defineProps<ToolViewProps>();
</script>

<template>
  <pre>{{ JSON.stringify(result, null, 2) }}</pre>
</template>
