/**
 * Runs an LLM intent in place: a flow, a procedure, an LLM-built form or a single tool.
 * Each step shows a form when it needs input, a picker for a select, and the result's
 * view once its tool has run. Mount one per tool call; a new intent needs a new key.
 */
import { useEffect, useRef, useState } from "react";
import {
  advanceWith,
  buildWizard,
  claimWizard,
  currentStep,
  executeTool,
  goBack,
  isDone,
  previousPick,
  safeStringify,
  type McpIntent,
  type StepContribution,
  type StepDescriptor,
  type WizardState,
} from "../core";
import { ToolForm } from "./form";
import { getToolDisplay, getViewByName } from "./resolver";

export type WizardRunnerProps = {
  intent: McpIntent;
  /** Called once when the last step completes, with every step's input and result. */
  onDone?: (state: WizardState) => void;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function WizardRunner({ intent, onDone }: WizardRunnerProps) {
  // A procedure that writes mid-flow is refused here; show why instead of crashing.
  const [start] = useState(() => {
    try {
      return { state: buildWizard(intent), error: null };
    } catch (error) {
      return { state: null, error: message(error) };
    }
  });
  if (!start.state) return <p role="alert">{start.error}</p>;
  return <Runner initial={start.state} onDone={onDone} />;
}

function Runner({ initial, onDone }: { initial: WizardState; onDone?: (state: WizardState) => void }) {
  const [state, setState] = useState(initial);
  const [superseded, setSuperseded] = useState(false);
  // A newer runner means the user moved on: freeze this one if it's unfinished.
  useEffect(() => claimWizard(() => setSuperseded(true)), []);
  // Advance from the latest state, so a late result can't apply to a step it doesn't belong to.
  const latest = useRef(state);
  const done = useRef(onDone);
  done.current = onDone;
  const [auto, setAuto] = useState<{ pending: boolean; error: string | null }>({ pending: false, error: null });
  // Form submits are cancelled on unmount (logout, user switch), so a late result can't land.
  const mounted = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    mounted.current = controller;
    return () => controller.abort();
  }, []);
  const step = isDone(state) ? null : currentStep(state);

  const advance = (contribution: StepContribution, stepId: string) => {
    const next = advanceWith(latest.current, contribution, stepId);
    latest.current = next;
    setState(next);
    if (isDone(next)) done.current?.(next);
  };

  // Form submits in flight. Back waits for them: leaving the step would unmount the
  // form's submission guard while its write runs, and coming back would allow a second
  // write (new idempotency key) and still accept the first one's late completion.
  const [manual, setManual] = useState(0);
  const manualRef = useRef(0);

  const back = (stepId: string) => {
    if (manualRef.current > 0) return;
    const next = goBack(latest.current, stepId);
    latest.current = next;
    setState(next);
  };

  const run = async (
    current: StepDescriptor,
    input: Record<string, unknown>,
    { idempotencyKey, signal = mounted.current.signal }: { idempotencyKey?: string; signal?: AbortSignal } = {},
  ) => {
    const result = await executeTool(current.toolName!, input, { idempotencyKey, signal });
    advance({ input, result }, current.stepId);
  };

  const runAuto = (current: StepDescriptor, signal: AbortSignal) => {
    setAuto({ pending: true, error: null });
    run(current, current.inputs, { signal }).then(
      () => setAuto({ pending: false, error: null }),
      (error) => !signal.aborted && setAuto({ pending: false, error: message(error) }),
    );
  };

  // The effect's own signal: StrictMode's extra mount aborts the first run and starts
  // another, so only one result advances. autoRun is only ever true for reads.
  const [retries, setRetries] = useState(0);
  useEffect(() => {
    if (!step?.autoRun) return;
    const controller = new AbortController();
    runAuto(step, controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step?.stepId, retries]);

  // Frozen, not removed: what the user saw stays on screen. A request already in flight
  // still lands (aborting a write midway would leave its outcome unknown).
  const frozen = superseded && step !== null;
  return (
    <fieldset disabled={frozen} aria-busy={auto.pending} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      {frozen && <p role="status">Closed: a newer request replaced this one.</p>}
      {state.flow.steps.map(({ id, tool, view }) => {
        const entry = state.context[id];
        if (!tool || entry?.result === undefined) return null;
        const { Component, config } = view
          ? { Component: getViewByName(view), config: undefined }
          : getToolDisplay(tool, entry.result);
        return <Component key={id} toolName={tool} input={entry.input ?? {}} result={entry.result} config={config} />;
      })}
      {step?.kind === "select" ? (
        <SelectStep key={step.stepId} step={step} onPick={(selection) => advance({ selection }, step.stepId)} />
      ) : step?.autoRun ? (
        <>
          {auto.pending && <p role="status">Loading…</p>}
          {auto.error && (
            <>
              <p role="alert">{auto.error}</p>
              <button type="button" onClick={() => setRetries((count) => count + 1)}>
                Retry
              </button>
            </>
          )}
        </>
      ) : step?.form ? (
        <ToolForm
          key={step.stepId}
          spec={step.form}
          initial={{ ...step.inputs, ...step.previous?.input }}
          submitLabel={step.action.label}
          onSubmit={async (values, { idempotencyKey }) => {
            manualRef.current++;
            setManual((count) => count + 1);
            try {
              await run(step, values, { idempotencyKey });
            } finally {
              manualRef.current--;
              setManual((count) => count - 1);
            }
          }}
        />
      ) : null}
      {step?.canGoBack && !auto.pending && manual === 0 && (
        <button type="button" onClick={() => back(step.stepId)}>
          Back
        </button>
      )}
    </fieldset>
  );
}

// ponytail: guesses a row's label from common keys; add a label template to select steps
// when this guesses wrong.
function itemLabel(item: unknown): string {
  if (item == null || typeof item !== "object") return String(item);
  const row = item as Record<string, unknown>;
  const key = ["label", "name", "title", "sku", "id"].find((k) => row[k] != null);
  return key ? String(row[key]) : safeStringify(item);
}

function SelectStep({ step, onPick }: { step: StepDescriptor; onPick: (selection: unknown) => void }) {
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
        {items.map((item, index) => (
          <li key={index}>
            <label>
              <input
                type={multiple ? "checkbox" : "radio"}
                name={step.stepId}
                checked={chosen.includes(index)}
                onChange={() => toggle(index)}
              />
              {itemLabel(item)}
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
