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
  type Component,
  type PropType,
} from "vue";
import {
  createWizardController,
  previousPick,
  type McpIntent,
  type StepDescriptor,
  type WizardSnapshot,
  type WizardState,
  type WizardStepResult,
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

/**
 * The wizard's behaviour, for rendering it your own way; call it in setup().
 * createWizardController (core) bound to Vue: the safety rules live in core.
 */
export function useWizard(intent: McpIntent, { onDone }: { onDone?: (state: WizardState) => void } = {}): WizardController {
  const wizard = createWizardController(intent, { onDone: (state) => onDone?.(state) });
  const snapshot = shallowRef(wizard.get());
  const off = wizard.subscribe(() => (snapshot.value = wizard.get()));
  onMounted(() => wizard.start());
  onUnmounted(() => (wizard.stop(), off()));
  const field = <K extends keyof WizardSnapshot>(key: K) => computed(() => snapshot.value[key]);
  return reactive({
    error: snapshot.value.error,
    state: field("state"),
    step: field("step"),
    results: computed(() => snapshot.value.results.map(withView)),
    loading: field("loading"),
    loadError: field("loadError"),
    retry: wizard.retry,
    submit: wizard.submit,
    submitting: field("submitting"),
    pick: wizard.pick,
    canGoBack: field("canGoBack"),
    back: wizard.back,
    frozen: field("frozen"),
    done: field("done"),
  }) as WizardController;
}

/** A result with the view mcp-views.json (or the step's own `view`) picks for it. */
function withView({ view, ...entry }: WizardStepResult): WizardResult {
  const { Component, config } = view ? { Component: getViewByName(view), config: undefined } : getToolDisplay(entry.toolName, entry.result);
  return { ...entry, View: Component, config };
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
