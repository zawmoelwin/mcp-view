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
import { extractList, resolveRef, safeStringify } from "./display";
import { itemLabel, schemaToFormSpec, sortByDependency } from "./form";
import type {
  FlowDef,
  FlowStep,
  FormSpec,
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
  for (const { id, tool, form } of flow.steps) {
    if (seen.has(id)) {
      const why = id === PARAMS_KEY ? "is reserved" : "is used more than once";
      throw new Error(`Flow "${flow.label}": step id "${id}" ${why}`);
    }
    seen.add(id);
    // The runners execute the step's tool with the form's values, and ToolForm shows (and
    // decides whether to confirm) by the form's tool: they must be the same tool, or a
    // form for a read could submit a write without confirmation.
    if (form && form.tool !== tool) {
      throw new Error(
        `Flow "${flow.label}": step "${id}" runs ${tool ?? "no tool"} but its form is for ${form.tool}; they must match`,
      );
    }
  }
  return {
    flow,
    stepIndex: 0,
    context: { [PARAMS_KEY]: { input: initialParams } },
    status: "active",
  };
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

/**
 * The form a step shows, or undefined when it shows none (a select, or an auto-run).
 * Uses the step's own form, else one built from the tool's schema. Fields wired to an
 * earlier step ("$.order.result.id") are left out once they have a value: it is fixed,
 * and the form lists it read-only. Values the caller or model gave stay editable.
 */
function stepForm(step: FlowStep, inputs: Record<string, unknown>, autoRun: boolean): FormSpec | undefined {
  if (step.kind === "select" || autoRun || !step.tool) return step.form;
  const tool = getMcpToolByName(step.tool);
  const form = step.form ?? (tool ? schemaToFormSpec(tool) : { tool: step.tool, fields: [] });
  const wired = new Set(
    // A ref that found nothing (an earlier step returned no id) stays a field to fill in.
    Object.entries(step.inputs ?? {}).flatMap(([k, v]) =>
      typeof v === "string" && v.startsWith("$.") && inputs[k] != null ? [k] : [],
    ),
  );
  return { ...form, fields: sortByDependency(form.fields.filter((field) => !wired.has(field.name))) };
}

const isReadOnlyStep = (step: FlowStep) => stepTools(step).every((t) => isReadOnlyTool(getMcpToolByName(t)));

/** Whether step `index` runs without the user, given the context so far. */
function runsItself(state: WizardState, index: number): boolean {
  const step = state.flow.steps[index];
  const inputs = resolveStepInputs(step, state.context);
  const required = step.tool ? (getMcpToolByName(step.tool)?.inputSchema?.required ?? []) : [];
  const complete = required.every((k) => inputs[k] != null && inputs[k] !== "");
  // A write never runs on render: StrictMode or a remount would run it twice, unseen.
  // A read missing a required input asks for it instead of failing.
  return step.kind === "tool" && (step.autoRun ?? false) && isReadOnlyStep(step) && complete;
}

/**
 * The step Back returns to: the latest earlier step the user answered (auto-run reads
 * are passed over; they run again on the way forward). None once a write has run:
 * it can't be taken back, and redoing it would repeat it.
 */
function backTarget(state: WizardState): number | null {
  if (state.status === "done") return null;
  for (let i = state.stepIndex - 1; i >= 0; i--) {
    if (!isReadOnlyStep(state.flow.steps[i])) return null;
    if (!runsItself(state, i)) return i;
  }
  return null;
}

/**
 * Go back to the previous step the user answered, keeping its answer to prefill
 * (`StepDescriptor.previous`). Later steps' data is dropped: their reads run again with
 * whatever the user changes. Like advanceWith, pass the current `stepId` so a stale
 * click can't move a wizard that already moved.
 */
export function goBack(state: WizardState, stepId?: string): WizardState {
  const step = state.flow.steps[state.stepIndex];
  if (stepId !== undefined && stepId !== step.id) {
    throw new Error(`Step "${stepId}" is not the current step ("${step.id}"); it may have moved already`);
  }
  const target = backTarget(state);
  if (target === null) throw new Error("Cannot go back from this step");
  const later = new Set(state.flow.steps.slice(target + 1).map((s) => s.id));
  const context = Object.fromEntries(Object.entries(state.context).filter(([id]) => !later.has(id)));
  // The answer stays to prefill; its result goes, so no stale view shows while it's redone.
  const { input, selection } = context[state.flow.steps[target].id] ?? {};
  context[state.flow.steps[target].id] = { input, selection };
  return { ...state, context, stepIndex: target };
}

export function currentStep(state: WizardState): StepDescriptor {
  const step = state.flow.steps[state.stepIndex];
  const terminal = state.stepIndex >= state.flow.steps.length - 1;
  const readOnly = isReadOnlyStep(step);
  const inputs = resolveStepInputs(step, state.context);
  const autoRun = runsItself(state, state.stepIndex);
  const answered = state.context[step.id];
  const selectFrom =
    step.kind === "select" && step.from ? (extractList(resolveRef(step.from, state.context)) ?? undefined) : undefined;
  return {
    stepId: step.id,
    kind: step.kind,
    toolName: step.tool,
    viewKey: step.view,
    selectFrom,
    ...(selectFrom ? { selectLabels: selectFrom.map((item) => itemLabel(item, step.label)) } : {}),
    selectMode: step.selectMode ?? "single",
    inputs,
    autoRun,
    readOnly,
    form: stepForm(step, inputs, autoRun),
    canGoBack: backTarget(state) !== null,
    ...(answered ? { previous: { input: answered.input, selection: answered.selection } } : {}),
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

/** Select steps, after going back: indexes in `selectFrom` of the earlier pick (matched by content). */
export function previousPick(step: StepDescriptor): number[] {
  const before = step.previous?.selection;
  if (before === undefined) return [];
  const picks = Array.isArray(before) && step.selectMode === "multi" ? before : [before];
  const picked = new Set(picks.map((v) => safeStringify(v)));
  return (step.selectFrom ?? []).flatMap((item, index) => (picked.has(safeStringify(item)) ? [index] : []));
}

// Newest wizard wins: in a chat, a new tool call means the user moved on, so a runner
// that mounts freezes the older unfinished ones. Hosts need no code for it.
let newestWizard = 0;
const claimListeners = new Set<(ticket: number) => void>();

/**
 * For WizardRunner implementations: claim the newest ticket when a runner mounts, and
 * call `onSuperseded` once a newer runner claims one. Returns the unsubscribe function.
 */
export function claimWizard(onSuperseded: () => void): () => void {
  const ticket = ++newestWizard;
  claimListeners.forEach((listener) => listener(ticket));
  const listener = (newer: number) => newer > ticket && onSuperseded();
  claimListeners.add(listener);
  return () => void claimListeners.delete(listener);
}
