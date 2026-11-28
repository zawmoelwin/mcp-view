import { extractList } from "@zawmoelwin/mcp-view/core";
import type { ToolViewProps } from "@zawmoelwin/mcp-view/react";

/** Filename has to match the `display` name in mcp-views.json: "card-grid". */
export default function CardGrid({ toolName, result }: ToolViewProps) {
  // A list, or the first list in an object like { rates: [...] }.
  const rows = (extractList(result) ?? Object.values(result ?? {}).find(Array.isArray) ?? []) as Record<string, unknown>[];
  return (
    <ul className="grid">
      {rows.map((row, i) => (
        <li key={i} className="card">
          {Object.entries(row).map(([k, v]) =>
            Array.isArray(v) ? null : (
              <p key={k}>
                <b>{k}</b> {String(v)}
              </p>
            ),
          )}
        </li>
      ))}
      <li className="muted">via {toolName}</li>
    </ul>
  );
}
