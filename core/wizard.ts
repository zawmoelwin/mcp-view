/**
 * Framework-agnostic wizard state machine — a PURE reducer over flow data.
 *
 * No React, no executor, no async. The UI/adapter runs tools (via core executeTool)
 * and feeds the result back through advanceWith(); this module only computes the
 * current step descriptor and the next state.
 *
 * "Submit → Next" lives entirely here: currentStep().action.terminal is true only on
 * the last step, so a standalone tool (a one-step flow) shows "Submit" and every
 * non-final wizard step shows "Next" — with no special-casing in the UI.
 */
import type {
  FlowDef,
  FlowStep,
  StepContribution,
  StepDescriptor,
  WizardContext,
  WizardPrefill,
  WizardState,
} from "./types";

const PARAMS_KEY = "params";

export function createWizard(
  flow: FlowDef,
  initialParams: Record<string, unknown> = {},
  prefill: WizardPrefill | null = null,
): WizardState {
  const params = { ...(prefill?.params ?? {}), ...initialParams };
  return {
    flow,
    stepIndex: 0,
    context: { [PARAMS_KEY]: { input: params, ...(prefill ? { prefill } : {}) } },
    status: flow.steps.length > 0 ? "active" : "done",
  };
}

/** Resolve a "$.step.field.path" reference against the context, else return the literal. */
function resolveRef(ref: unknown, ctx: WizardContext): unknown {
  if (typeof ref !== "string" || !ref.startsWith("$.")) return ref;
  let cur: unknown = ctx;
  for (const part of ref.slice(2).split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/**
 * Resolve a step's inputs: explicit refs/literals win, then auto-carry by name from
 * the flow's initial params for any key not explicitly mapped.
 */
export function resolveStepInputs(step: FlowStep, ctx: WizardContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const initial = ctx[PARAMS_KEY]?.input ?? {};
  for (const [k, v] of Object.entries(initial)) out[k] = v; // auto-carry baseline
  for (const [k, v] of Object.entries(prefillInputsForStep(step, ctx))) out[k] = v; // mapper defaults
  for (const [k, v] of Object.entries(step.inputs ?? {})) out[k] = resolveRef(v, ctx); // explicit wins
  return out;
}

export function prefillInputsForStep(step: FlowStep, ctx: WizardContext): Record<string, unknown> {
  const prefill = ctx[PARAMS_KEY]?.prefill;
  // prefill.params is already merged into the entry params (baseline auto-carry),
  // so it is intentionally NOT re-added here — only the step/tool-specific overlays are.
  return {
    ...(step.tool ? (prefill?.tools?.[step.tool] ?? {}) : {}),
    ...(prefill?.steps?.[step.id] ?? {}),
  };
}

export function currentStep(state: WizardState): StepDescriptor {
  const step = state.flow.steps[state.stepIndex];
  const terminal = state.stepIndex >= state.flow.steps.length - 1;
  const wiredInputKeys = Object.keys(step.inputs ?? {});
  // Keys wired by the flow (step.inputs refs) always override prefill, so they are
  // neither in effect nor mapper-editable — exclude them from the reviewable set.
  const prefillInputs = Object.fromEntries(
    Object.entries(prefillInputsForStep(step, state.context)).filter(
      ([k]) => !wiredInputKeys.includes(k),
    ),
  );
  return {
    stepId: step.id,
    kind: step.kind,
    toolName: step.tool,
    viewKey: step.view,
    selectFrom:
      step.kind === "select" && step.from
        ? (resolveRef(step.from, state.context) as unknown[] | undefined)
        : undefined,
    selectMode: step.selectMode ?? "single",
    inputs: resolveStepInputs(step, state.context),
    prefillInputs,
    wiredInputKeys,
    hasPrefill: Object.keys(prefillInputs).length > 0,
    autoRun: step.autoRun ?? false,
    action: {
      label: terminal ? (step.submitLabel ?? "Submit") : (step.nextLabel ?? "Next"),
      terminal,
    },
  };
}

/** Apply a step's contribution and move to the next step (or finish on the last). */
export function advanceWith(state: WizardState, contribution: StepContribution): WizardState {
  const step = state.flow.steps[state.stepIndex];
  const prev = state.context[step.id] ?? {};
  const context: WizardContext = { ...state.context, [step.id]: { ...prev, ...contribution } };
  const isLast = state.stepIndex >= state.flow.steps.length - 1;
  return {
    ...state,
    context,
    stepIndex: isLast ? state.stepIndex : state.stepIndex + 1,
    status: isLast ? "done" : "active",
  };
}

export function isDone(state: WizardState): boolean {
  return state.status === "done";
}
