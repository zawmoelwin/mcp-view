/**
 * Runs an LLM intent in place: a flow, a procedure, an LLM-built form or a single tool.
 * Each step shows a form when it needs input, a picker for a select, and the result's
 * view once its tool has run. Mount one per tool call; a new intent needs a new key.
 *
 * useWizard() is the behaviour with no markup; WizardRunner is its default look, whose
 * pieces (row picker, form, status, Back, frame) can be swapped per runner or app-wide.
 */
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  advanceWith,
  buildWizard,
  claimWizard,
  currentStep,
  executeTool,
  goBack,
  isDone,
  previousPick,
  type FormSpec,
  type McpIntent,
  type StepContribution,
  type StepDescriptor,
  type WizardState,
} from "../core";
import { ToolForm } from "./form";
import { resolveWizardComponents } from "./registry";
import { getToolDisplay, getViewByName } from "./resolver";
import type { ViewComponent } from "./types";

type Values = Record<string, unknown>;
type Submit = (values: Values, submit: { idempotencyKey: string }) => Promise<void>;

/** A step's result, with the view mcp-views.json (or the step's `view`) picks for it. */
export type WizardResult = {
  stepId: string;
  toolName: string;
  input: Values;
  result: unknown;
  View: ViewComponent;
  config?: Record<string, unknown>;
};

export type WizardController = {
  /** Why the intent can't run (e.g. a procedure that writes before its last step); nothing else is set. */
  error: string | null;
  state: WizardState | null;
  /** The step to show now; null once done. */
  step: StepDescriptor | null;
  /** Every result so far, in step order. */
  results: WizardResult[];
  /** An automatic read is running, or failed (`loadError`); `retry()` runs it again. */
  loading: boolean;
  loadError: string | null;
  retry: () => void;
  /** Form steps: run the step's tool with these values. Pass ToolForm's idempotency key. */
  submit: Submit;
  /** A form submit is running (Back waits for it). */
  submitting: boolean;
  /** Select steps: the picked row, or rows for `selectMode: "multi"`. */
  pick: (selection: unknown) => void;
  canGoBack: boolean;
  back: () => void;
  /** A newer wizard mounted: show this one closed. pick, submit and back then do nothing. */
  frozen: boolean;
  done: boolean;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The wizard's behaviour, for rendering it your own way. It keeps the safety rules:
 * automatic reads run once (StrictMode's double mount included) and never a write;
 * calls are cancelled on unmount; a result only applies to the step it was for; Back
 * never goes past a write or while a submit runs; onDone fires once.
 */
export function useWizard(intent: McpIntent, { onDone }: { onDone?: (state: WizardState) => void } = {}): WizardController {
  // A procedure that writes mid-flow is refused here; report why instead of crashing.
  const [start] = useState(() => {
    try {
      return { state: buildWizard(intent), error: null };
    } catch (error) {
      return { state: null, error: message(error) };
    }
  });
  const [state, setState] = useState<WizardState | null>(start.state);
  // Advance from the latest state, so a late result can't apply to a step it doesn't belong to.
  const latest = useRef(state);
  const done = useRef(onDone);
  done.current = onDone;
  const [superseded, setSuperseded] = useState(false);
  const supersededRef = useRef(false);
  // A newer wizard means the user moved on: freeze this one if it's unfinished.
  useEffect(
    () => (start.state ? claimWizard(() => ((supersededRef.current = true), setSuperseded(true))) : undefined),
    [start.state],
  );
  const [auto, setAuto] = useState<{ pending: boolean; error: string | null }>({ pending: false, error: null });
  // Form submits are cancelled on unmount (logout, user switch), so a late result can't land.
  const mounted = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    mounted.current = controller;
    return () => controller.abort();
  }, []);
  // Form submits in flight. Back waits for them: leaving the step would unmount the
  // form's submission guard while its write runs, and coming back would allow a second
  // write (new idempotency key) and still accept the first one's late completion.
  const [manual, setManual] = useState(0);
  const manualRef = useRef(0);

  const step = state && !isDone(state) ? currentStep(state) : null;
  const frozen = superseded && step !== null;

  const set = (next: WizardState) => {
    latest.current = next;
    setState(next);
  };
  const advance = (contribution: StepContribution, stepId: string) => {
    const next = advanceWith(latest.current!, contribution, stepId);
    set(next);
    if (isDone(next)) done.current?.(next);
  };
  const run = async (current: StepDescriptor, input: Values, { idempotencyKey, signal = mounted.current.signal }: { idempotencyKey?: string; signal?: AbortSignal } = {}) => {
    const result = await executeTool(current.toolName!, input, { idempotencyKey, signal });
    advance({ input, result }, current.stepId);
  };

  // The effect's own signal: StrictMode's extra mount aborts the first run and starts
  // another, so only one result advances. autoRun is only ever true for reads.
  const [retries, setRetries] = useState(0);
  useEffect(() => {
    if (!step?.autoRun) return;
    const controller = new AbortController();
    setAuto({ pending: true, error: null });
    run(step, step.inputs, { signal: controller.signal }).then(
      () => setAuto({ pending: false, error: null }),
      (error) => !controller.signal.aborted && setAuto({ pending: false, error: message(error) }),
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step?.stepId, retries]);

  const results: WizardResult[] = state
    ? state.flow.steps.flatMap(({ id, tool, view }) => {
        const entry = state.context[id];
        if (!tool || entry?.result === undefined) return [];
        const { Component, config } = view ? { Component: getViewByName(view), config: undefined } : getToolDisplay(tool, entry.result);
        return [{ stepId: id, toolName: tool, input: entry.input ?? {}, result: entry.result, View: Component, config }];
      })
    : [];

  return {
    error: start.error,
    state,
    step,
    results,
    loading: auto.pending,
    loadError: auto.error,
    retry: () => setRetries((count) => count + 1),
    submit: async (values, { idempotencyKey }) => {
      const current = latest.current && !isDone(latest.current) ? currentStep(latest.current) : null;
      if (!current?.toolName || supersededRef.current) return;
      manualRef.current++;
      setManual((count) => count + 1);
      try {
        await run(current, values, { idempotencyKey });
      } finally {
        manualRef.current--;
        setManual((count) => count - 1);
      }
    },
    submitting: manual > 0,
    pick: (selection) => {
      const current = latest.current && !isDone(latest.current) ? currentStep(latest.current) : null;
      if (current?.kind !== "select" || supersededRef.current) return;
      advance({ selection }, current.stepId);
    },
    canGoBack: !!step?.canGoBack && !auto.pending && manual === 0 && !frozen,
    back: () => {
      const current = latest.current && !isDone(latest.current) ? currentStep(latest.current) : null;
      if (!current?.canGoBack || manualRef.current > 0 || supersededRef.current) return;
      set(goBack(latest.current!, current.stepId));
    },
    frozen,
    done: !!state && isDone(state),
  };
}

/** The pieces of WizardRunner's look; replace any of them (see WizardRunnerProps.components). */
export type WizardComponents = {
  /**
   * Around everything; `frozen` when a newer wizard replaced this one, `busy` while a read
   * runs. `wizard` is the whole controller, e.g. for a "Step 2 of 4" header.
   */
  Frame: ComponentType<{ frozen: boolean; busy: boolean; wizard: WizardController; children: ReactNode }>;
  /** A select step's row picker; `step.selectLabels` has each row as text. Remounted per step. */
  SelectStep: ComponentType<{ step: StepDescriptor; onPick: (selection: unknown) => void }>;
  /** A form step. The default is ToolForm, which uses your registered field components. */
  Form: ComponentType<{ step: StepDescriptor; spec: FormSpec; initial: Values; submitLabel: string; onSubmit: Submit }>;
  /** An automatic read: loading, or its error with a retry. */
  Status: ComponentType<{ loading: boolean; error: string | null; onRetry: () => void }>;
  /** Shown when Back is allowed. */
  Back: ComponentType<{ onBack: () => void }>;
};

export type WizardRunnerProps = {
  intent: McpIntent;
  /** Called once when the last step completes, with every step's input and result. */
  onDone?: (state: WizardState) => void;
  /** Replace pieces of the look for this runner; configureMcpReact({ wizard }) sets them app-wide. */
  components?: Partial<WizardComponents>;
};

export function WizardRunner({ intent, onDone, components }: WizardRunnerProps) {
  const wizard = useWizard(intent, { onDone });
  const { Frame, SelectStep, Form, Status, Back } = { ...DEFAULTS, ...resolveWizardComponents(), ...components };
  if (wizard.error) return <p role="alert">{wizard.error}</p>;
  const { step } = wizard;
  return (
    <Frame frozen={wizard.frozen} busy={wizard.loading} wizard={wizard}>
      {wizard.results.map(({ stepId, toolName, input, result, View, config }) => (
        <View key={stepId} toolName={toolName} input={input} result={result} config={config} />
      ))}
      {step?.kind === "select" ? (
        <SelectStep key={step.stepId} step={step} onPick={wizard.pick} />
      ) : step?.autoRun ? (
        <Status loading={wizard.loading} error={wizard.loadError} onRetry={wizard.retry} />
      ) : step?.form ? (
        <Form
          key={step.stepId}
          step={step}
          spec={step.form}
          initial={{ ...step.inputs, ...step.previous?.input }}
          submitLabel={step.action.label}
          onSubmit={wizard.submit}
        />
      ) : null}
      {wizard.canGoBack && <Back onBack={wizard.back} />}
    </Frame>
  );
}

const DEFAULTS: WizardComponents = {
  // Frozen, not removed: what the user saw stays on screen. A request already in flight
  // still lands (aborting a write midway would leave its outcome unknown).
  Frame: ({ frozen, busy, children }) => (
    <fieldset disabled={frozen} aria-busy={busy} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      {frozen && <p role="status">Closed: a newer request replaced this one.</p>}
      {children}
    </fieldset>
  ),
  SelectStep: DefaultSelectStep,
  Form: ({ spec, initial, submitLabel, onSubmit }) => (
    <ToolForm spec={spec} initial={initial} submitLabel={submitLabel} onSubmit={onSubmit} />
  ),
  Status: ({ loading, error, onRetry }) => (
    <>
      {loading && <p role="status">Loading…</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </>
      )}
    </>
  ),
  Back: ({ onBack }) => (
    <button type="button" onClick={onBack}>
      Back
    </button>
  ),
};

function DefaultSelectStep({ step, onPick }: { step: StepDescriptor; onPick: (selection: unknown) => void }) {
  const items = step.selectFrom ?? [];
  const multiple = step.selectMode === "multi";
  // Back to this step: start from the earlier pick (rows matched by content).
  const [chosen, setChosen] = useState<number[]>(() => previousPick(step));
  const toggle = (index: number) =>
    setChosen((previous) =>
      !multiple ? [index] : previous.includes(index) ? previous.filter((i) => i !== index) : [...previous, index],
    );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onPick(multiple ? chosen.map((i) => items[i]) : items[chosen[0]]);
      }}
    >
      {items.length === 0 && <p>Nothing to choose from</p>}
      <ul>
        {items.map((_, index) => (
          <li key={index}>
            <label>
              <input
                type={multiple ? "checkbox" : "radio"}
                name={step.stepId}
                checked={chosen.includes(index)}
                onChange={() => toggle(index)}
              />
              {step.selectLabels?.[index]}
            </label>
          </li>
        ))}
      </ul>
      <button type="submit" disabled={chosen.length === 0}>
        {step.action.label}
      </button>
    </form>
  );
}
