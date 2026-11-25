import type { ToolViewProps } from "@zawmoelwin/mcp-view/react";

/** mcp-views.json picks this with `{ "when": "empty", "display": "empty" }`. */
export default function Empty(_props: ToolViewProps) {
  return <p className="muted">No results.</p>;
}
