<script setup lang="ts">
// Vue port of react/wizard.tsx: runs an LLM intent in place — a flow, a procedure, an
// LLM-built form or a single tool. Mount one per tool call; a new intent needs a new key.
import { computed, onUnmounted, ref, watch } from "vue";
import {
  advanceWith,
  buildWizard,
  currentStep,
  executeTool,
  isDone,
  type McpIntent,
  type StepContribution,
  type StepDescriptor,
  type WizardState,
} from "@zawmoelwin/mcp-view/core";
import { getToolDisplay, getViewByName } from "@zawmoelwin/mcp-view/vue";
import SelectStep from "./SelectStep.vue";
import ToolForm from "./ToolForm.vue";

const props = defineProps<{
  intent: McpIntent;
  /** Called once when the last step completes, with every step's input and result. */
  onDone?: (state: WizardState) => void;
}>();

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A procedure that writes mid-flow is refused here; show why instead of crashing.
const start = (() => {
  try {
    return { state: buildWizard(props.intent) as WizardState | null, error: null as string | null };
  } catch (error) {
    return { state: null, error: message(error) };
  }
})();

const state = ref<WizardState | null>(start.state);
const step = computed(() => (state.value && !isDone(state.value) ? currentStep(state.value) : null));
// Form submits are cancelled on unmount (logout, user switch), so a late result can't land.
const mounted = new AbortController();
onUnmounted(() => mounted.abort());

const advance = (contribution: StepContribution, stepId: string) => {
  // Advance from the latest state, so a late result can't apply to a step it doesn't belong to.
  const next = advanceWith(state.value!, contribution, stepId);
  state.value = next;
  if (isDone(next)) props.onDone?.(next);
};

const run = async (
  current: StepDescriptor,
  input: Record<string, unknown>,
  { idempotencyKey, signal = mounted.signal }: { idempotencyKey?: string; signal?: AbortSignal } = {},
) => {
  const result = await executeTool(current.toolName!, input, { idempotencyKey, signal });
  advance({ input, result }, current.stepId);
};

const auto = ref<{ pending: boolean; error: string | null }>({ pending: false, error: null });
const runAuto = (current: StepDescriptor, signal: AbortSignal) => {
  auto.value = { pending: true, error: null };
  run(current, current.inputs, { signal }).then(
    () => (auto.value = { pending: false, error: null }),
    (error) => !signal.aborted && (auto.value = { pending: false, error: message(error) }),
  );
};

// Re-run when the step changes or the user asks for a retry; the cleanup signal aborts
// the run of a step we already left. autoRun is only ever true for reads.
const retries = ref(0);
watch(
  () => [step.value?.stepId, retries.value],
  (_next, _previous, onCleanup) => {
    const current = step.value;
    if (!current?.autoRun) return;
    const controller = new AbortController();
    runAuto(current, controller.signal);
    onCleanup(() => controller.abort());
  },
  { immediate: true },
);

// Steps whose tool already ran render their result's view.
const stepViews = computed(() => {
  const current = state.value;
  if (!current) return [];
  const out: {
    id: string;
    Component: ReturnType<typeof getViewByName>;
    config?: Record<string, unknown>;
    toolName: string;
    input: Record<string, unknown>;
    result: unknown;
  }[] = [];
  for (const { id, tool, view } of current.flow.steps) {
    const entry = current.context[id];
    if (!tool || entry?.result === undefined) continue;
    const display = view
      ? { Component: getViewByName(view), config: undefined }
      : getToolDisplay(tool, entry.result);
    out.push({ id, ...display, toolName: tool, input: entry.input ?? {}, result: entry.result });
  }
  return out;
});

// React renders one `step?.kind === "select" ? … : step?.autoRun ? … : step?.form ? …` chain;
// Vue templates cannot narrow a shared computed across v-else-if tags, so split it here.
const selectStep = computed(() => (step.value?.kind === "select" ? step.value : null));
const autoStep = computed(() =>
  step.value && !selectStep.value && step.value.autoRun ? step.value : null,
);
const formStep = computed(() =>
  step.value && !selectStep.value && !autoStep.value && step.value.form ? step.value : null,
);
</script>

<template>
  <p v-if="start.error" role="alert">{{ start.error }}</p>
  <div v-else :aria-busy="auto.pending">
    <component
      v-for="entry in stepViews"
      :is="entry.Component"
      :key="entry.id"
      :tool-name="entry.toolName"
      :input="entry.input"
      :result="entry.result"
      :config="entry.config"
    />
    <SelectStep
      v-if="selectStep"
      :key="selectStep.stepId"
      :step="selectStep"
      @pick="(selection) => advance({ selection }, selectStep!.stepId)"
    />
    <template v-else-if="autoStep">
      <p v-if="auto.pending" role="status">Loading…</p>
      <template v-if="auto.error">
        <p role="alert">{{ auto.error }}</p>
        <button type="button" @click="retries++">Retry</button>
      </template>
    </template>
    <ToolForm
      v-else-if="formStep"
      :key="formStep.stepId"
      :spec="formStep.form!"
      :initial="formStep.inputs"
      :submit-label="formStep.action.label"
      :on-submit="(values, submit) => run(formStep!, values, submit)"
    />
  </div>
</template>
