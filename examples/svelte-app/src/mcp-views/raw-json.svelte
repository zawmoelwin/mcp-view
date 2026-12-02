<!-- The `_default` display in mcp-views.json: any result without a view of its own. -->
<script lang="ts">
  import type { ToolViewProps } from "../mcp/registry";
  let { result }: ToolViewProps = $props();
</script>

<pre>{JSON.stringify(result, null, 2)}</pre>
