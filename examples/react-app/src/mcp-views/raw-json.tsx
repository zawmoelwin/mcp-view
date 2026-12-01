import type { ToolViewProps } from "@zawmoelwin/mcp-view/react";

/** The `_default` display in mcp-views.json: any result without a view of its own. */
export default function RawJson({ result }: ToolViewProps) {
  return <pre>{JSON.stringify(result, null, 2)}</pre>;
}
