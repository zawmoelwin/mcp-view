/**
 * MCP framework — React adapter. The only framework-specific layer: it renders
 * tool results using the agnostic core. The wizard *engine* lives in the core
 * (pure reducer); WizardRunner renders it, or drive it yourself.
 */
export { configureMcpReact } from "./registry";
export type { ReactViewConfig, FieldComponent } from "./registry";
export { getToolView, getViewByName, getToolDisplay } from "./resolver";
export { ToolForm } from "./form";
export type { ToolFormProps } from "./form";
export { useSubmission } from "./submission";
export { WizardRunner, useWizard } from "./wizard";
export type { WizardRunnerProps, WizardController, WizardComponents, WizardResult } from "./wizard";
export type { ToolViewProps, ViewComponent } from "./types";
