/**
 * Runs an LLM intent in place: a flow, a procedure, an LLM-built form or a single tool.
 * Each step shows a form when it needs input, a picker for a select, and the result's
 * view once its tool has run. Mount one per tool call; a new intent needs a new key.
 *
 * useWizard() is the behaviour with no markup; WizardRunner is its default look, whose
 * pieces (row picker, form, status, Back, frame) can be swapped per runner or app-wide.
 */
import {
  computed,
  defineComponent,
  h,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  shallowRef,
  watch,
  type Component,
  type PropType,
} from "vue";
import {
  advanceWith,
  buildWizard,
  claimWizard,
  currentStep,
  executeTool,
  goBack,
  isDone,
  previousPick,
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

/** Same fields as React's WizardController; reactive, so read them in templates or computed(). */
export type WizardController = {
  /** Why the intent can't run (e.g. a procedure that writes before its last step); nothing else is set. */
  readonly error: string | null;
  readonly state: WizardState | null;
  /** The step to show now; null once done. */
  readonly step: StepDescriptor | null;
  /** Every result so far, in step order. */
  readonly results: WizardResult[];
  /** An automatic read is running, or failed (`loadError`); `retry()` runs it again. */
  readonly loading: boolean;
  readonly loadError: string | null;
  retry: () => void;
  /** Form steps: run the step's tool with these values. Pass ToolForm's idempotency key. */
  submit: Submit;
  /** A form submit is running (Back waits for it). */
  readonly submitting: boolean;
  /** Select steps: the picked row, or rows for `selectMode: "multi"`. */
  pick: (selection: unknown) => void;
  readonly canGoBack: boolean;
  back: () => void;
  /** A newer wizard mounted: show this one closed. pick, submit and back then do nothing. */
  readonly frozen: boolean;
  readonly done: boolean;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The wizard's behaviour, for rendering it your own way; call it in setup(). It keeps the
 * safety rules: automatic reads run once and never a write; calls are cancelled on
 * unmount; a result only applies to the step it was for; Back never goes past a write or
 * while a submit runs; onDone fires once.
 */
export function useWizard(intent: McpIntent, { onDone }: { onDone?: (state: WizardState) => void } = {}): WizardController {
  // A procedure that writes mid-flow is refused here; report why instead of crashing.
  let startError: string | null = null;
  const state = shallowRef<WizardState | null>(null);
  try {
    state.value = buildWizard(intent);
  } catch (error) {
    startError = message(error);
  }
  const step = computed(() => (state.value && !isDone(state.value) ? currentStep(state.value) : null));
  const auto = ref<{ pending: boolean; error: string | null }>({ pending: false, error: null });
  // Form submits are cancelled on unmount (logout, user switch), so a late result can't land.
  const mounted = new AbortController();
  onUnmounted(() => mounted.abort());
  // A newer wizard means the user moved on: freeze this one if it's unfinished.
  const superseded = ref(false);
  let release = () => {};
  onMounted(() => {
    if (state.value) release = claimWizard(() => (superseded.value = true));
  });
  onUnmounted(() => release());
  // Form submits in flight. Back waits for them: leaving the step would unmount the
  // form's submission guard while its write runs, and coming back would allow a second
  // write (new idempotency key) and still accept the first one's late completion.
  const manual = ref(0);

  // Advances from the latest state, so a late result can't apply to a step it doesn't belong to.
  const advance = (contribution: StepContribution, stepId: string) => {
    const next = advanceWith(state.value!, contribution, stepId);
    state.value = next;
    if (isDone(next)) onDone?.(next);
  };
  const run = async (current: StepDescriptor, input: Values, { idempotencyKey, signal = mounted.signal }: { idempotencyKey?: string; signal?: AbortSignal } = {}) => {
    const result = await executeTool(current.toolName!, input, { idempotencyKey, signal });
    advance({ input, result }, current.stepId);
  };

  // The watcher's own signal aborts the run of a step we already left. autoRun is only ever true for reads.
  const retries = ref(0);
  watch(
    () => [step.value?.stepId, retries.value],
    (_next, _previous, onCleanup) => {
      const current = step.value;
      if (!current?.autoRun) return;
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      auto.value = { pending: true, error: null };
      run(current, current.inputs, { signal: controller.signal }).then(
        () => (auto.value = { pending: false, error: null }),
        (error) => !controller.signal.aborted && (auto.value = { pending: false, error: message(error) }),
      );
    },
    { immediate: true },
  );

  const frozen = computed(() => superseded.value && step.value !== null);
  return reactive({
    error: startError,
    state,
    step,
    results: computed<WizardResult[]>(() => {
      if (!state.value) return [];
      const { flow, context } = state.value;
      return flow.steps.flatMap(({ id, tool, view }) => {
        const entry = context[id];
        if (!tool || entry?.result === undefined) return [];
        const { Component, config } = view ? { Component: getViewByName(view), config: undefined } : getToolDisplay(tool, entry.result);
        return [{ stepId: id, toolName: tool, input: entry.input ?? {}, result: entry.result, View: Component, config }];
      });
    }),
    loading: computed(() => auto.value.pending),
    loadError: computed(() => auto.value.error),
    retry: () => void retries.value++,
    submit: async (values: Values, { idempotencyKey }: { idempotencyKey: string }) => {
      const current = step.value;
      if (!current?.toolName || superseded.value) return;
      manual.value++;
      try {
        await run(current, values, { idempotencyKey });
      } finally {
        manual.value--;
      }
    },
    submitting: computed(() => manual.value > 0),
    pick: (selection: unknown) => {
      const current = step.value;
      if (current?.kind !== "select" || superseded.value) return;
      advance({ selection }, current.stepId);
    },
    canGoBack: computed(() => !!step.value?.canGoBack && !auto.value.pending && manual.value === 0 && !frozen.value),
    back: () => {
      const current = step.value;
      if (!current?.canGoBack || manual.value > 0 || superseded.value) return;
      state.value = goBack(state.value!, current.stepId);
    },
    frozen,
    done: computed(() => !!state.value && isDone(state.value)),
  }) as WizardController;
}

/**
 * The pieces of WizardRunner's look; replace any of them (the `components` prop, or
 * configureMcpVue({ wizard }) app-wide). Each receives these props:
 *  - Frame: { frozen, busy, wizard } and a default slot; `wizard` is the whole controller
 *  - SelectStep: { step, onPick(selection) }; `step.selectLabels` has each row as text; remounted per step
 *  - Form: { step, spec, initial, submitLabel, onSubmit(values, { idempotencyKey }) }; default ToolForm
 *  - Status: { loading, error, onRetry() }
 *  - Back: { onBack() }
 */
export type WizardComponents = Record<"Frame" | "SelectStep" | "Form" | "Status" | "Back", Component>;

const Frame = defineComponent({
  props: { frozen: Boolean, busy: Boolean, wizard: Object },
  setup(props, { slots }) {
    // Frozen, not removed: what the user saw stays on screen. A request already in flight
    // still lands (aborting a write midway would leave its outcome unknown).
    return () =>
      h("fieldset", { disabled: props.frozen, "aria-busy": props.busy, style: { border: 0, margin: 0, padding: 0, minWidth: 0 } }, [
        props.frozen && h("p", { role: "status" }, "Closed: a newer request replaced this one."),
        slots.default?.(),
      ]);
  },
});

const Form = defineComponent({
  props: {
    spec: { type: Object, required: true },
    initial: Object,
    submitLabel: String,
    onSubmit: { type: Function, required: true },
  },
  setup(props) {
    return () => h(ToolForm, { spec: props.spec, initial: props.initial, submitLabel: props.submitLabel, onSubmit: props.onSubmit } as never);
  },
});

const Status = defineComponent({
  props: { loading: Boolean, error: String, onRetry: { type: Function as PropType<() => void>, required: true } },
  setup(props) {
    return () => [
      props.loading && h("p", { role: "status" }, "Loading…"),
      props.error && h("p", { role: "alert" }, props.error),
      props.error && h("button", { type: "button", onClick: () => props.onRetry() }, "Retry"),
    ];
  },
});

const Back = defineComponent({
  props: { onBack: { type: Function as PropType<() => void>, required: true } },
  setup(props) {
    return () => h("button", { type: "button", onClick: () => props.onBack() }, "Back");
  },
});

const SelectStep = defineComponent({
  props: {
    step: { type: Object as PropType<StepDescriptor>, required: true },
    onPick: { type: Function as PropType<(selection: unknown) => void>, required: true },
  },
  setup(props) {
    // Back to this step: start from the earlier pick (rows matched by content).
    const chosen = ref<number[]>(previousPick(props.step));
    return () => {
      const { step, onPick } = props;
      const items = step.selectFrom ?? [];
      const multiple = step.selectMode === "multi";
      const toggle = (index: number) =>
        (chosen.value = !multiple
          ? [index]
          : chosen.value.includes(index)
            ? chosen.value.filter((i) => i !== index)
            : [...chosen.value, index]);
      return h(
        "form",
        {
          onSubmit: (event: Event) => {
            event.preventDefault();
            onPick(multiple ? chosen.value.map((i) => items[i]) : items[chosen.value[0]]);
          },
        },
        [
          items.length === 0 && h("p", "Nothing to choose from"),
          h(
            "ul",
            items.map((_, index) =>
              h("li", { key: index }, [
                h("label", [
                  h("input", {
                    type: multiple ? "checkbox" : "radio",
                    name: step.stepId,
                    checked: chosen.value.includes(index),
                    onChange: () => toggle(index),
                  }),
                  step.selectLabels?.[index] ?? "",
                ]),
              ]),
            ),
          ),
          h("button", { type: "submit", disabled: chosen.value.length === 0 }, step.action.label),
        ],
      );
    };
  },
});

const DEFAULTS: WizardComponents = { Frame, SelectStep, Form, Status, Back };

export const WizardRunner = defineComponent({
  name: "McpWizardRunner",
  props: {
    intent: { type: Object as PropType<McpIntent>, required: true },
    /** `@done` or `:on-done`: called once when the last step completes, with every step's input and result. */
    onDone: Function as PropType<(state: WizardState) => void>,
    /** Replace pieces of the look for this runner; configureMcpVue({ wizard }) sets them app-wide. */
    components: Object as PropType<Partial<WizardComponents>>,
  },
  setup(props) {
    const wizard = useWizard(props.intent, { onDone: (state) => props.onDone?.(state) });
    return () => {
      if (wizard.error) return h("p", { role: "alert" }, wizard.error);
      const parts = { ...DEFAULTS, ...resolveWizardComponents(), ...props.components };
      const current = wizard.step;
      let active = null;
      if (current?.kind === "select") {
        active = h(parts.SelectStep, { key: current.stepId, step: current, onPick: wizard.pick });
      } else if (current?.autoRun) {
        active = h(parts.Status, { loading: wizard.loading, error: wizard.loadError ?? undefined, onRetry: wizard.retry });
      } else if (current?.form) {
        active = h(parts.Form, {
          key: current.stepId,
          step: current,
          spec: current.form,
          initial: { ...current.inputs, ...current.previous?.input },
          submitLabel: current.action.label,
          onSubmit: wizard.submit,
        });
      }
      return h(parts.Frame, { frozen: wizard.frozen, busy: wizard.loading, wizard }, () => [
        ...wizard.results.map(({ stepId, toolName, input, result, View, config }) =>
          h(View, { key: stepId, toolName, input, result, config }),
        ),
        active,
        wizard.canGoBack && h(parts.Back, { onBack: wizard.back }),
      ]);
    };
  },
});
