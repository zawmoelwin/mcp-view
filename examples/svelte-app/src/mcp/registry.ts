/**
 * View names → Svelte components: the Svelte side of core's createRegistry. Same lookup
 * order as React's getToolDisplay: the step's own view, the entry's component, its
 * display, then raw JSON so a missing view never breaks the wizard.
 */
import { createRegistry, resolveView, type RegistryConfig } from "@zawmoelwin/mcp-view/core";
import type { Component } from "svelte";
import RawJson from "../mcp-views/raw-json.svelte";

/** What every view gets, as React's and Vue's ToolViewProps. */
export type ToolViewProps = { toolName: string; input: Record<string, unknown>; result: unknown; config?: Record<string, unknown> };
type View = Component<ToolViewProps>;

const registry = createRegistry<View>();
export const configureMcpSvelte = (config: RegistryConfig<View>) => registry.configure(config);

export function viewFor(toolName: string, result: unknown, view?: string): { View: View; config?: Record<string, unknown> } {
  if (view) return { View: registry.resolve(view) ?? RawJson };
  const spec = resolveView(toolName, result);
  return { View: registry.resolve(spec.component) ?? registry.resolve(spec.display) ?? RawJson, config: spec.config };
}
