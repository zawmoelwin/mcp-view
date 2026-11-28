/**
 * MCP framework — agnostic core. Pure TS, no UI framework dependency.
 */
export {
  configureMcpCore,
  getCoreConfig,
  resultForModel,
  loadMcpTools,
  loadMcpViews,
  loadMcpFlows,
  getMcpToolByName,
  isReadOnlyTool,
  getFlow,
  getFlows,
  getViewEntry,
  getViewKey,
  __primeToolsForTest,
  __primeFlowsForTest,
  __primeViewsForTest,
} from "./config";
export { resolveView, matchWhen, extractList, isEmptyResult, safeStringify } from "./display";
export { executeTool } from "./executor";
export { createSubmission, newIdempotencyKey, SubmissionPendingError } from "./submission";
export type { SubmissionState } from "./submission";
export { dependsOn, missingDeps, loadOptions, schemaToFormSpec, sortByDependency, fieldComponentProps, sourceFilters, resolveSource, resolveSpec, missingFilters, toDateInput, fromDateInput } from "./form";
export { createRegistry } from "./registry";
export type { RegistryConfig } from "./registry";
export {
  flowToTool,
  getFlowsAsTools,
  isFlowTool,
  buildWizard,
  isFlowIntent,
} from "./dispatch";
export type { McpIntent, ProcedureStep } from "./dispatch";
export {
  createWizard,
  currentStep,
  advanceWith,
  resolveStepInputs,
  isDone,
} from "./wizard";
export type {
  ToolRequest,
  AuthProvider,
  AuthResult,
  Transport,
  TransportContext,
  XSource,
  FormOption,
  OptionSource,
  FormFieldSpec,
  FieldComponentProps,
  FormSpec,
  McpToolMeta,
  ViewEntry,
  StepKind,
  FlowStep,
  FlowDef,
  WizardContext,
  WizardState,
  StepContribution,
  StepDescriptor,
  CoreConfig,
  ViewSpec,
  ViewRule,
  ResolvedView,
} from "./types";
