/**
 * Runs an LLM intent in place: a flow, a procedure, an LLM-built form or a single tool.
 * Each step shows a form when it needs input, a picker for a select, and the result's
 * view once its tool has run. Mount one per tool call; a new intent needs a new key.
 */
import { useEffect, useRef, useState } from "react";
import {
  advanceWith,
  buildWizard,
  currentStep,
  executeTool,
  isDone,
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
  // Advance from the latest state, so a late result can't apply to a step it doesn't belong to.
  const latest = useRef(state);
  const done = useRef(onDone);
  done.current = onDone;
  const [auto, setAuto] = useState<{ pending: boolean; error: string | null }>({ pending: false, error: null });
  const ran = useRef<string | null>(null);
  const step = isDone(state) ? null : currentStep(state);

  const advance = (contribution: StepContribution, stepId: string) => {
    const next = advanceWith(latest.current, contribution, stepId);
    latest.current = next;
    setState(next);
    if (isDone(next)) done.current?.(next);
  };

  const run = async (current: StepDescriptor, input: Record<string, unknown>, idempotencyKey?: string) => {
    const result = await executeTool(current.toolName!, input, { idempotencyKey });
    advance({ input, result }, current.stepId);
  };

  const runAuto = (current: StepDescriptor) => {
    setAuto({ pending: true, error: null });
    run(current, current.inputs).then(
      () => setAuto({ pending: false, error: null }),
      (error) => setAuto({ pending: false, error: message(error) }),
    );
  };

  useEffect(() => {
    // Once per step: StrictMode runs effects twice. autoRun is only ever true for reads.
    if (!step?.autoRun || ran.current === step.stepId) return;
    ran.current = step.stepId;
    runAuto(step);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step?.stepId]);

  return (
    <div aria-busy={auto.pending}>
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
              <button type="button" onClick={() => runAuto(step)}>
                Retry
              </button>
            </>
          )}
        </>
      ) : step?.form ? (
        <ToolForm
          key={step.stepId}
          spec={step.form}
          initial={step.inputs}
          submitLabel={step.action.label}
          onSubmit={(values, { idempotencyKey }) => run(step, values, idempotencyKey)}
        />
      ) : null}
    </div>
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
  const [chosen, setChosen] = useState<number[]>([]);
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
