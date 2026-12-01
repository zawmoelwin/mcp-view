/**
 * Runs an LLM intent in place: a flow, a procedure, an LLM-built form or a single tool.
 * Each step shows a form when it needs input, a picker for a select, and the result's
 * view once its tool has run. Mount one per tool call; a new intent needs a new key.
 */
import { computed, defineComponent, h, onMounted, onUnmounted, ref, shallowRef, watch, type PropType } from "vue";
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

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const WizardRunner = defineComponent({
  name: "McpWizardRunner",
  props: {
    intent: { type: Object as PropType<McpIntent>, required: true },
    /** `@done` or `:on-done`: called once when the last step completes, with every step's input and result. */
    onDone: Function as PropType<(state: WizardState) => void>,
  },
  setup(props) {
    // A procedure that writes mid-flow is refused here; show why instead of crashing.
    let startError: string | null = null;
    const state = shallowRef<WizardState | null>(null);
    try {
      state.value = buildWizard(props.intent);
    } catch (error) {
      startError = message(error);
    }
    const step = computed(() => (state.value && !isDone(state.value) ? currentStep(state.value) : null));
    const auto = ref<{ pending: boolean; error: string | null }>({ pending: false, error: null });
    // Form submits are cancelled on unmount (logout, user switch), so a late result can't land.
    const mounted = new AbortController();
    onUnmounted(() => mounted.abort());
    // A newer runner means the user moved on: freeze this one if it's unfinished.
    const superseded = ref(false);
    let release = () => {};
    onMounted(() => (release = claimWizard(() => (superseded.value = true))));
    onUnmounted(() => release());

    // Advances from the latest state, so a late result can't apply to a step it doesn't belong to.
    const advance = (contribution: StepContribution, stepId: string) => {
      const next = advanceWith(state.value!, contribution, stepId);
      state.value = next;
      if (isDone(next)) props.onDone?.(next);
    };

    // Form submits in flight. Back waits for them: leaving the step would unmount the
    // form's submission guard while its write runs, and coming back would allow a second
    // write (new idempotency key) and still accept the first one's late completion.
    const manual = ref(0);
    const back = (stepId: string) => {
      if (manual.value > 0) return;
      state.value = goBack(state.value!, stepId);
    };

    const run = async (
      current: StepDescriptor,
      input: Record<string, unknown>,
      { idempotencyKey, signal = mounted.signal }: { idempotencyKey?: string; signal?: AbortSignal } = {},
    ) => {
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

    return () => {
      if (!state.value) return h("p", { role: "alert" }, startError ?? "");
      const current = step.value;
      const { flow, context } = state.value;
      const views = flow.steps.map(({ id, tool, view }) => {
        const entry = context[id];
        if (!tool || entry?.result === undefined) return null;
        const { Component, config } = view
          ? { Component: getViewByName(view), config: undefined }
          : getToolDisplay(tool, entry.result);
        return h(Component, { key: id, toolName: tool, input: entry.input ?? {}, result: entry.result, config });
      });
      let active = null;
      if (current?.kind === "select") {
        active = h(SelectStep, { key: current.stepId, step: current, onPick: (selection: unknown) => advance({ selection }, current.stepId) });
      } else if (current?.autoRun) {
        active = [
          auto.value.pending && h("p", { role: "status" }, "Loading…"),
          auto.value.error && h("p", { role: "alert" }, auto.value.error),
          auto.value.error && h("button", { type: "button", onClick: () => retries.value++ }, "Retry"),
        ];
      } else if (current?.form) {
        active = h(ToolForm, {
          key: current.stepId,
          spec: current.form,
          initial: { ...current.inputs, ...current.previous?.input },
          submitLabel: current.action.label,
          onSubmit: async (values: Record<string, unknown>, { idempotencyKey }: { idempotencyKey: string }) => {
            manual.value++;
            try {
              await run(current, values, { idempotencyKey });
            } finally {
              manual.value--;
            }
          },
        });
      }
      const backButton = current?.canGoBack && !auto.value.pending && manual.value === 0 &&
        h("button", { type: "button", onClick: () => back(current.stepId) }, "Back");
      // Frozen, not removed: what the user saw stays on screen. A request already in flight
      // still lands (aborting a write midway would leave its outcome unknown).
      const frozen = superseded.value && current !== null;
      return h(
        "fieldset",
        { disabled: frozen, "aria-busy": auto.value.pending, style: { border: 0, margin: 0, padding: 0, minWidth: 0 } },
        [frozen && h("p", { role: "status" }, "Closed: a newer request replaced this one."), ...views, active, backButton],
      );
    };
  },
});

// ponytail: guesses a row's label from common keys; add a label template to select steps
// when this guesses wrong.
function itemLabel(item: unknown): string {
  if (item == null || typeof item !== "object") return String(item);
  const row = item as Record<string, unknown>;
  const key = ["label", "name", "title", "sku", "id"].find((k) => row[k] != null);
  return key ? String(row[key]) : safeStringify(item);
}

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
            items.map((item, index) =>
              h("li", { key: index }, [
                h("label", [
                  h("input", {
                    type: multiple ? "checkbox" : "radio",
                    name: step.stepId,
                    checked: chosen.value.includes(index),
                    onChange: () => toggle(index),
                  }),
                  itemLabel(item),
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
