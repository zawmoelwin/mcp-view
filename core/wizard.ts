/**
 * Framework-agnostic wizard state machine — a PURE reducer over flow data.
 *
 * No React, no executor, no async (it reads the loaded tool list to tell reads from writes). The UI/adapter runs tools (via core executeTool)
 * and feeds the result back through advanceWith(); this module only computes the
 * current step descriptor and the next state.
 *
 * "Submit → Next" lives entirely here: currentStep().action.terminal is true only on
 * the last step, so a standalone tool (a one-step flow) shows "Submit" and every
 * non-final wizard step shows "Next" — with no special-casing in the UI.
 */
import { getMcpToolByName, isReadOnlyTool } from "./config";
import { extractList } from "./display";
import type {
  FlowDef,
  FlowStep,
  StepContribution,
  StepDescriptor,
  WizardContext,
  WizardState,
} from "./types";

const PARAMS_KEY = "params";

export function createWizard(
  flow: FlowDef,
  initialParams: Record<string, unknown> = {},
): WizardState {
  if (flow.steps.length === 0) throw new Error(`Flow "${flow.label}" has no steps`);
  // Step ids key the context; a repeat would overwrite an earlier step's data,
  // and "params" would overwrite the flow's entry params.
  const seen = new Set([PARAMS_KEY]);
  for (const { id } of flow.steps) {
    if (seen.has(id)) {
      const why = id === PARAMS_KEY ? "is reserved" : "is used more than once";
      throw new Error(`Flow "${flow.label}": step id "${id}" ${why}`);
    }
    seen.add(id);
  }
  return {
    flow,
    stepIndex: 0,
    context: { [PARAMS_KEY]: { input: initialParams } },
    status: "active",
  };
}

/** Resolve a "$.step.field.path" reference against the context, else return the literal. */
export function resolveRef(ref: unknown, ctx: Record<string, unknown>): unknown {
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
  for (const [k, v] of Object.entries(step.inputs ?? {})) out[k] = resolveRef(v, ctx); // explicit wins
  return out;
}

/** Tools a step can run: none for a select, else its tool and its form's tool. */
export function stepTools(step: FlowStep): string[] {
  if (step.kind === "select") return [];
  return [step.tool, step.form?.tool].filter((t): t is string => !!t);
}

export function currentStep(state: WizardState): StepDescriptor {
  const step = state.flow.steps[state.stepIndex];
  const terminal = state.stepIndex >= state.flow.steps.length - 1;
  const readOnly = stepTools(step).every((t) => isReadOnlyTool(getMcpToolByName(t)));
  return {
    stepId: step.id,
    kind: step.kind,
    toolName: step.tool,
    viewKey: step.view,
    selectFrom:
      step.kind === "select" && step.from
        ? (extractList(resolveRef(step.from, state.context)) ?? undefined)
        : undefined,
    selectMode: step.selectMode ?? "single",
    inputs: resolveStepInputs(step, state.context),
    // A write never runs on render: StrictMode or a remount would run it twice, unseen.
    autoRun: (step.autoRun ?? false) && readOnly,
    readOnly,
    form: step.form,
    action: {
      label: terminal ? (step.submitLabel ?? "Submit") : (step.nextLabel ?? "Next"),
      terminal,
    },
  };
}

/**
 * Apply a step's contribution and move to the next step (or finish on the last).
 * Pass the `stepId` the contribution belongs to and apply it to the latest state (e.g. a
 * React functional update): if that step already advanced (a second completion of the
 * same step, a stale async result), this throws instead of skipping or overwriting a step.
 */
export function advanceWith(state: WizardState, contribution: StepContribution, stepId?: string): WizardState {
  if (state.status === "done") throw new Error("Cannot advance a completed wizard");
  const step = state.flow.steps[state.stepIndex];
  if (stepId !== undefined && stepId !== step.id) {
    throw new Error(`Step "${stepId}" is not the current step ("${step.id}"); it may have completed already`);
  }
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
