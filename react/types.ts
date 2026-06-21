import type { ComponentType } from "react";

/** Props every tool-result view component receives. */
export type ToolViewProps = {
  toolName: string;
  input: Record<string, unknown>;
  result: unknown;
  /** Optional per-view options from mcp-views.json `config` (e.g. field mappings). */
  config?: Record<string, unknown>;
};

export type ViewComponent = ComponentType<ToolViewProps>;
