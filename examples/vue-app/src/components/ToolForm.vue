<script setup lang="ts">
// Vue port of react/form.tsx: renders an LLM-built form; the host executes the tool.
import { computed, ref, watch } from "vue";
import {
  createSubmission,
  dependsOn,
  getMcpToolByName,
  isReadOnlyTool,
  newIdempotencyKey,
  type FormSpec,
  type SubmissionState,
} from "@zawmoelwin/mcp-view/core";
import FieldInput from "./FieldInput.vue";
import OptionPicker from "./OptionPicker.vue";

type Values = Record<string, unknown>;

const props = withDefaults(
  defineProps<{
    spec: FormSpec;
    /** Prefill over field defaults. Changing the spec or prefill resets the form. */
    initial?: Values;
    submitLabel?: string;
    /** Ask for confirmation before running a tool that isn't read-only (default true). */
    confirmWrites?: boolean;
    /** Keep the form usable after a successful submit (default false: it locks). */
    allowResubmit?: boolean;
    onSubmit: (values: Values, submit: { idempotencyKey: string }) => void | Promise<void>;
  }>(),
  { initial: () => ({}), confirmWrites: true, allowResubmit: false },
);

const isEmpty = (value: unknown) =>
  value == null || value === "" || (Array.isArray(value) && value.length === 0);

const status = ref<SubmissionState>({ pending: false, error: null });
const submission = createSubmission(
  (input: Values, submit: { idempotencyKey: string }) => props.onSubmit(input, submit),
  (next) => {
    status.value = next;
  },
);

const done = ref(false);
const confirming = ref(false);
// One key per set of values: retries after a failure reuse it; edits start a new one.
let idempotencyKey = newIdempotencyKey();
const locked = computed(() => status.value.pending || (done.value && !props.allowResubmit));

// Labels in the spec come from the model; the tool's description comes from mcp-tools.json.
const tool = computed(() => getMcpToolByName(props.spec.tool));
const needsConfirm = computed(() => props.confirmWrites && !isReadOnlyTool(tool.value));

const defaults = () => {
  const values: Values = {};
  for (const field of props.spec.fields) if (field.default !== undefined) values[field.name] = field.default;
  return { ...values, ...props.initial };
};
const values = ref<Values>(defaults());

// React resets the form by remounting a keyed child. Vue has no keyed-remount idiom for
// this, so compare JSON contents and reset by hand (equivalent objects preserve edits).
watch(
  () => JSON.stringify([props.spec, props.initial]),
  () => {
    values.value = defaults();
    done.value = false;
    confirming.value = false;
    idempotencyKey = newIdempotencyKey();
  },
);

const setField = (name: string, value: unknown) => {
  confirming.value = false; // the user confirmed the old values, not these
  idempotencyKey = newIdempotencyKey();
  const previous = values.value;
  if (Object.is(previous[name], value)) return;
  const next = { ...previous, [name]: value };
  const cleared = new Set([name]);
  // Walk every downstream dependency once, even when fields are out of order or cyclic.
  for (const changed of cleared) {
    for (const field of props.spec.fields) {
      if (cleared.has(field.name) || !dependsOn(field).includes(changed)) continue;
      cleared.add(field.name);
      delete next[field.name];
    }
  }
  values.value = next;
};

const submit = async (event: Event) => {
  event.preventDefault();
  if (submission.state.pending || (done.value && !props.allowResubmit)) return;
  // Pickers cannot use native required validation; JSON validity is checked by the browser.
  const missing = props.spec.fields.filter((field) => field.required && isEmpty(values.value[field.name]));
  if (missing.length > 0) {
    status.value = { pending: false, error: `Required: ${missing.map((field) => field.label ?? field.name).join(", ")}` };
    return;
  }
  if (needsConfirm.value && !confirming.value) {
    confirming.value = true;
    return;
  }
  confirming.value = false;
  try {
    await submission.run(values.value, { idempotencyKey });
    done.value = true;
    idempotencyKey = newIdempotencyKey(); // only reachable again with allowResubmit
  } catch {
    // The submission reports the error through status for rendering below.
  }
};

// Prefilled values with no field are still submitted, so show them; otherwise an LLM
// could attach an unseen `amount` or `force: true`.
const extra = computed(() =>
  Object.keys(values.value).filter(
    (name) => values.value[name] !== undefined && !props.spec.fields.some((field) => field.name === name),
  ),
);
</script>

<template>
  <form :aria-busy="status.pending" @submit="submit">
    <fieldset
      v-for="field in spec.fields"
      :key="field.name"
      :title="field.description"
      :disabled="locked"
    >
      <legend>{{ field.label ?? field.name }}{{ field.required ? " *" : "" }}</legend>
      <OptionPicker
        v-if="field.type === 'select' || field.type === 'multiselect'"
        :field="field"
        :value="values[field.name]"
        :values="values"
        @change="setField(field.name, $event)"
      />
      <FieldInput
        v-else
        :field="field"
        :value="values[field.name]"
        @change="setField(field.name, $event)"
      />
    </fieldset>
    <fieldset v-if="extra.length > 0" disabled>
      <legend>Also sent</legend>
      <dl>
        <template v-for="name in extra" :key="name">
          <dt>{{ name }}</dt>
          <dd>{{ JSON.stringify(values[name]) }}</dd>
        </template>
      </dl>
    </fieldset>
    <p>
      Runs <code>{{ spec.tool }}</code>{{ tool?.description ? `: ${tool.description}` : "" }}
    </p>
    <p v-if="confirming" role="status">
      This can change data. Check the values above, then confirm to run <code>{{ spec.tool }}</code>.
    </p>
    <p v-if="done && !status.pending && !status.error" role="status">Submitted</p>
    <p v-if="status.error" role="alert">{{ status.error }}</p>
    <button v-if="confirming" type="button" @click="confirming = false">Back</button>
    <button type="submit" :disabled="locked">
      {{ confirming ? "Confirm" : (submitLabel ?? spec.submitLabel ?? "Submit") }}
    </button>
  </form>
</template>
