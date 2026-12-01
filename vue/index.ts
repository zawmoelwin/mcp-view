/**
 * MCP framework — Vue adapter. The only framework-specific layer: it renders
 * tool results using the agnostic core. The wizard *engine* lives in the core
 * (pure reducer); WizardRunner renders it, or drive it yourself.
 */
export { configureMcpVue } from "./registry";
export type { VueViewConfig, FieldComponent } from "./registry";
export { getToolView, getViewByName, getToolDisplay } from "./resolver";
export { useSubmission } from "./submission";
export { ToolForm } from "./form";
export type { ToolFormProps } from "./form";
export { WizardRunner, useWizard } from "./wizard";
export type { WizardController, WizardComponents, WizardResult } from "./wizard";
export { McpView } from "./plugin";
export type { ToolViewProps, ViewComponent } from "./types";
