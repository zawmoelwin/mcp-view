/**
 * The wizard's behaviour with no UI framework: what useWizard (React) and useWizard (Vue)
 * wrap, and what an adapter for any other framework, or plain JavaScript, wraps too.
 *
 *   const wizard = createWizardController(intent, { onDone });
 *   const off = wizard.subscribe(() => render(wizard.get()));
 *   wizard.start();     // on mount: claims the screen, runs automatic reads
 *   ...wizard.pick(row) / wizard.submit(values, { idempotencyKey }) / wizard.back()
 *   wizard.stop(); off(); // on unmount: cancels calls, releases the claim
 *
 * The safety rules live here, so every adapter gets them: automatic reads run once and
 * never a write; calls are cancelled on stop; a result only applies to the step it was
 * for; Back never goes past a write or while a submit runs; onDone fires once; an older
 * unfinished wizard freezes when a newer one starts.
 */
import { buildWizard, type McpIntent } from "./dispatch";
import { executeTool } from "./executor";
import type { StepContribution, StepDescriptor, WizardState } from "./types";
import { advanceWith, claimWizard, currentStep, goBack, isDone } from "./wizard";

type Values = Record<string, unknown>;

/** A step's result; `view` is the step's own view name, if it sets one. */
export type WizardStepResult = { stepId: string; toolName: string; input: Values; result: unknown; view?: string };

/** What to render now. A new object after every change, so it can be compared by identity. */
export type WizardSnapshot = {
  /** Why the intent can't run (e.g. a procedure that writes before its last step); nothing else is set. */
  error: string | null;
  state: WizardState | null;
  /** The step to show now; null once done. */
  step: StepDescriptor | null;
  /** Every result so far, in step order. */
  results: WizardStepResult[];
  /** An automatic read is running, or failed (`loadError`); `retry()` runs it again. */
  loading: boolean;
  loadError: string | null;
  /** A form submit is running (Back waits for it). */
  submitting: boolean;
  canGoBack: boolean;
  /** A newer wizard started: show this one closed. pick, submit and back then do nothing. */
  frozen: boolean;
  done: boolean;
};

export type WizardControllerCore = {
  get(): WizardSnapshot;
  /** Called after every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Mount: claim the screen and run the current automatic read. Safe to call again after stop(). */
  start(): void;
  /** Unmount: cancel calls in flight and release the claim. start() can resume. */
  stop(): void;
  retry(): void;
  /** Form steps: run the step's tool with these values. Pass the form's idempotency key. */
  submit(values: Values, submit: { idempotencyKey: string }): Promise<void>;
  /** Select steps: the picked row, or rows for `selectMode: "multi"`. */
  pick(selection: unknown): void;
  back(): void;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createWizardController(
  intent: McpIntent,
  { onDone }: { onDone?: (state: WizardState) => void } = {},
): WizardControllerCore {
  // A procedure that writes mid-flow is refused here; report why instead of crashing.
  let state: WizardState | null = null;
  let error: string | null = null;
  try {
    state = buildWizard(intent);
  } catch (caught) {
    error = message(caught);
  }

  const listeners = new Set<() => void>();
  let started = false;
  let superseded = false;
  let release = () => {};
  // Form submits are cancelled on stop (logout, user switch), so a late result can't land.
  let mounted = new AbortController();
  // The automatic read in flight: which step it is for, and its own signal.
  let auto: { stepId: string; controller: AbortController } | null = null;
  let loading = false;
  let loadError: string | null = null;
  // Form submits in flight. Back waits for them: leaving the step would unmount the form's
  // submission guard while its write runs, and coming back would allow a second write
  // (new idempotency key) and still accept the first one's late completion.
  let manual = 0;

  const step = () => (state && !isDone(state) ? currentStep(state) : null);
  const snapshot = (): WizardSnapshot => {
    const current = step();
    const frozen = superseded && current !== null;
    return {
      error,
      state,
      step: current,
      results: state
        ? state.flow.steps.flatMap(({ id, tool, view }) => {
            const entry = state!.context[id];
            if (!tool || entry?.result === undefined) return [];
            return [{ stepId: id, toolName: tool, input: entry.input ?? {}, result: entry.result, ...(view ? { view } : {}) }];
          })
        : [],
      loading,
      loadError,
      submitting: manual > 0,
      canGoBack: !!current?.canGoBack && !loading && manual === 0 && !frozen,
      frozen,
      done: !!state && isDone(state),
    };
  };
  let current = snapshot();
  const changed = () => {
    current = snapshot();
    listeners.forEach((listener) => listener());
  };

  const set = (next: WizardState) => {
    state = next;
    if (isDone(next)) onDone?.(next);
    runAuto();
    changed();
  };
  // Advances from the latest state, so a late result can't apply to a step it doesn't belong to.
  const advance = (contribution: StepContribution, stepId: string) => set(advanceWith(state!, contribution, stepId));
  const run = async (descriptor: StepDescriptor, input: Values, options: { idempotencyKey?: string; signal: AbortSignal }) => {
    const result = await executeTool(descriptor.toolName!, input, options);
    advance({ input, result }, descriptor.stepId);
  };

  // Start the current step's automatic read, unless it's already running. autoRun is only
  // ever true for reads.
  const runAuto = (force = false) => {
    const descriptor = step();
    if (!force && auto && auto.stepId === descriptor?.stepId) return;
    auto?.controller.abort();
    auto = null;
    loading = false;
    loadError = null;
    if (!started || !descriptor?.autoRun) return;
    const controller = new AbortController();
    const mine = { stepId: descriptor.stepId, controller };
    auto = mine;
    loading = true;
    run(descriptor, descriptor.inputs, { signal: controller.signal }).then(
      () => {
        if (auto === mine) auto = null;
      },
      (caught) => {
        if (controller.signal.aborted) return;
        loading = false;
        loadError = message(caught);
        changed();
      },
    );
  };

  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start() {
      if (started) return;
      started = true;
      mounted = new AbortController();
      // A newer wizard means the user moved on: freeze this one if it's unfinished.
      if (state) release = claimWizard(() => ((superseded = true), changed()));
      runAuto(true);
      changed();
    },
    stop() {
      if (!started) return;
      started = false;
      mounted.abort();
      release();
      release = () => {};
      auto?.controller.abort();
      auto = null;
      loading = false;
    },
    retry() {
      runAuto(true);
      changed();
    },
    async submit(values, { idempotencyKey }) {
      const descriptor = step();
      if (!descriptor?.toolName || superseded) return;
      manual++;
      changed();
      try {
        await run(descriptor, values, { idempotencyKey, signal: mounted.signal });
      } finally {
        manual--;
        changed();
      }
    },
    pick(selection) {
      const descriptor = step();
      if (descriptor?.kind !== "select" || superseded) return;
      advance({ selection }, descriptor.stepId);
    },
    back() {
      const descriptor = step();
      if (!descriptor?.canGoBack || manual > 0 || superseded) return;
      set(goBack(state!, descriptor.stepId));
    },
  };
}
