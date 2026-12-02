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
export { executeTool, fromMcpResult } from "./executor";
export { createSubmission, newIdempotencyKey, SubmissionPendingError } from "./submission";
export type { SubmissionState } from "./submission";
export { itemLabel, initialValues, validateValues, withRequiredFields, dependsOn, missingDeps, loadOptions, schemaToFormSpec, sortByDependency, fieldComponentProps, sourceFilters, resolveSource, resolveSpec, missingFilters, searchRequired, toDateInput, fromDateInput } from "./form";
export { createRegistry } from "./registry";
export { dependencyGraph, paramSource } from "./graph";
export type { ToolDependency } from "./graph";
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
  goBack,
  previousPick,
  claimWizard,
  resolveStepInputs,
  isDone,
} from "./wizard";
export { createWizardController } from "./wizard-controller";
export { createFormController, createFormGuard } from "./form-controller";
export type { FormControllerCore, FormGuard, FormSnapshot, FormSubmit } from "./form-controller";
export type { WizardControllerCore, WizardSnapshot, WizardStepResult } from "./wizard-controller";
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
