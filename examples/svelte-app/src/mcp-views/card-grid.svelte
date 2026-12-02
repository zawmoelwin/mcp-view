<!-- File name = the `display` name in mcp-views.json: "card-grid". -->
<script lang="ts">
  import { extractList } from "@zawmoelwin/mcp-view/core";
  import type { ToolViewProps } from "../mcp/registry";

  let { toolName, result }: ToolViewProps = $props();
  // A list, or the first list in an object like { rates: [...] }.
  const rows = $derived(
    (extractList(result) ?? Object.values(result ?? {}).find(Array.isArray) ?? []) as Record<string, unknown>[],
  );
</script>

<ul class="grid">
  {#each rows as row, i (i)}
    <li class="card">
      {#each Object.entries(row) as [key, value] (key)}
        {#if !Array.isArray(value)}<p><b>{key}</b> {String(value)}</p>{/if}
      {/each}
    </li>
  {/each}
  <li class="muted">via {toolName}</li>
</ul>
