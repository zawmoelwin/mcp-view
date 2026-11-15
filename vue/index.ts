/**
 * MCP framework — Vue adapter. The only framework-specific layer: it renders
 * tool results using the agnostic core. The wizard *engine* lives in the core
 * (pure reducer) and is driven directly by the chat — no Vue composable needed.
 */
export { configureMcpVue } from "./registry";
export type { VueViewConfig } from "./registry";
export { getToolView, getViewByName, getToolDisplay } from "./resolver";
export { useSubmission } from "./submission";
export type { ToolViewProps, ViewComponent } from "./types";
