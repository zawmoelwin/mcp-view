/**
 * MCP framework — React adapter. The only framework-specific layer: it renders
 * tool results using the agnostic core. The wizard *engine* lives in the core
 * (pure reducer) and is driven directly by the chat — no React hook needed.
 */
export { configureMcpReact } from "./registry";
export type { ReactViewConfig } from "./registry";
export { getToolView, getViewByName, getToolDisplay } from "./resolver";
export { ToolForm } from "./form";
export type { ToolFormProps } from "./form";
export type { ToolViewProps, ViewComponent } from "./types";
