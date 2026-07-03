/**
 * MCP framework — agnostic core. Pure TS, no UI framework dependency.
 */
export {
  configureMcpCore,
  getCoreConfig,
  loadMcpTools,
  loadMcpViews,
  loadMcpFlows,
  getMcpToolByName,
  getViewKey,
  getFlow,
  getFlows,
  getViewEntry,
  __primeToolsForTest,
  __primeFlowsForTest,
  __primeViewsForTest,
} from "./config";
export { resolveView, matchWhen, extractList, isEmptyResult } from "./display";
export { executeTool } from "./executor";
export {
  flowToTool,
  getFlowsAsTools,
  isFlowTool,
  isFlowIntent,
  buildWizard,
} from "./dispatch";
export type { McpIntent, ProcedureStep } from "./dispatch";
export {
  createWizard,
  currentStep,
  advanceWith,
  resolveStepInputs,
  prefillInputsForStep,
  isDone,
} from "./wizard";
export type {
  ToolRequest,
  Transport,
  McpToolMeta,
  ViewEntry,
  StepKind,
  FlowStep,
  FlowDef,
  WizardPrefill,
  WizardContext,
  WizardState,
  StepContribution,
  StepDescriptor,
  CoreConfig,
  ViewSpec,
  ViewRule,
  ResolvedView,
} from "./types";
