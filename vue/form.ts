/** Renders an LLM-built form; the host executes the tool in onSubmit. */
import { computed, defineComponent, h, ref, shallowRef, type ExtractPublicPropTypes, type PropType } from "vue";
import { getMcpToolByName, isReadOnlyTool } from "../core/config";
import { dependsOn, fieldComponentProps, resolveSpec } from "../core/form";
import { createSubmission, newIdempotencyKey, type SubmissionState } from "../core/submission";
import type { FormSpec } from "../core/types";
import { JsonInput, PlainInput } from "./form/inputs";
import { OptionPicker } from "./form/option-picker";
import { resolveField } from "./registry";

type Values = Record<string, unknown>;
type OnSubmit = (values: Values, submit: { idempotencyKey: string }) => void | Promise<void>;

const isEmpty = (value: unknown) => value == null || value === "" || (Array.isArray(value) && value.length === 0);

const toolFormProps = {
  spec: { type: Object as PropType<FormSpec>, required: true },
  /** Prefill over field defaults. Changing the spec or prefill resets the form. */
  initial: { type: Object as PropType<Values>, default: () => ({}) },
  submitLabel: String,
  /** Ask for confirmation before running a tool that isn't read-only (default true). */
  confirmWrites: { type: Boolean, default: true },
  /** Keep the form usable after a successful submit (default false: it locks, so a
   *  second click can't repeat the action). */
  allowResubmit: { type: Boolean, default: false },
  /** `@submit` or `:on-submit`. Pass `idempotencyKey` on to executeTool; it stays the
   *  same across retries of these values. Awaited: the form stays pending until it settles. */
  onSubmit: { type: Function as PropType<OnSubmit>, required: true },
} as const;

type Submission = ReturnType<typeof createSubmission<[Values, { idempotencyKey: string }], void>>;

export const ToolForm = defineComponent({
  name: "McpToolForm",
  props: toolFormProps,
  setup(props) {
    // The submission guard lives here, outside the keyed Form, so a reset while a submit
    // is in flight (parent passes a new prefill) can't allow a second submit.
    const status = shallowRef<SubmissionState>({ pending: false, error: null });
    const setStatus = (next: SubmissionState) => (status.value = next);
    const submission = createSubmission((input: Values, submit: { idempotencyKey: string }) => props.onSubmit(input, submit), setStatus);
    // Compare JSON contents so equivalent objects from a parent render preserve edits;
    // a remount also resets the fields' own state (search text, raw JSON).
    return () =>
      h(Form, { ...props, spec: resolveSpec(props.spec, props.initial), key: JSON.stringify([props.spec, props.initial]), submission, status: status.value, setStatus });
  },
});

export type ToolFormProps = ExtractPublicPropTypes<typeof toolFormProps>;

const Form = defineComponent({
  props: {
    ...toolFormProps,
    submission: { type: Object as PropType<Submission>, required: true },
    status: { type: Object as PropType<SubmissionState>, required: true },
    setStatus: { type: Function as PropType<(status: SubmissionState) => void>, required: true },
  },
  setup(props) {
    const done = ref(false);
    const confirming = ref(false);
    // One key per set of values: retries after a failure reuse it, so a request that
    // reached the server before failing isn't applied twice. Edits start a new one.
    let idempotencyKey = newIdempotencyKey();
    // Labels in the spec come from the model and can say anything ("Search" on a refund);
    // the tool's identity and description come from mcp-tools.json.
    const tool = computed(() => getMcpToolByName(props.spec.tool));
    const needsConfirm = computed(() => props.confirmWrites && !isReadOnlyTool(tool.value));
    const defaults: Values = {};
    for (const field of props.spec.fields) if (field.default !== undefined) defaults[field.name] = field.default;
    const values = shallowRef<Values>({ ...defaults, ...props.initial });

    const setField = (name: string, value: unknown) => {
      confirming.value = false; // the user confirmed the old values, not these
      idempotencyKey = newIdempotencyKey();
      if (Object.is(values.value[name], value)) return;
      const next = { ...values.value, [name]: value };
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
      if (props.submission.state.pending || (done.value && !props.allowResubmit)) return;
      // Pickers cannot use native required validation; JSON validity is checked by the browser.
      const missing = props.spec.fields.filter((field) => field.required && isEmpty(values.value[field.name]));
      if (missing.length > 0) {
        props.setStatus({ pending: false, error: `Required: ${missing.map((field) => field.label ?? field.name).join(", ")}` });
        return;
      }
      if (needsConfirm.value && !confirming.value) {
        confirming.value = true;
        return;
      }
      confirming.value = false;
      try {
        await props.submission.run(values.value, { idempotencyKey });
        done.value = true;
        idempotencyKey = newIdempotencyKey(); // only reachable again with allowResubmit
      } catch {
        // The submission reports the error through setStatus for rendering below.
      }
    };

    return () => {
      const { spec, status } = props;
      const locked = status.pending || (done.value && !props.allowResubmit);
      // Prefilled values with no field (e.g. from the intent's params) are still submitted,
      // so show them; otherwise an LLM could attach an unseen `amount` or `force: true`.
      const extra = Object.keys(values.value).filter(
        (name) => values.value[name] !== undefined && !spec.fields.some((field) => field.name === name),
      );
      return h("form", { onSubmit: submit, "aria-busy": status.pending }, [
        ...spec.fields.map((field) => {
          const input = { field, value: values.value[field.name], onChange: (value: unknown) => setField(field.name, value) };
          const Custom = resolveField(field.type);
          return h("fieldset", { key: field.name, title: field.description, disabled: locked }, [
            h("legend", [field.label ?? field.name, field.required ? " *" : ""]),
            Custom
              ? h(Custom, fieldComponentProps(field, values.value, input.onChange))
              : field.type === "select" || field.type === "multiselect"
                ? h(OptionPicker, { ...input, values: values.value })
                : h(field.type === "json" ? JsonInput : PlainInput, input),
          ]);
        }),
        extra.length > 0 &&
          h("fieldset", { disabled: true }, [
            h("legend", "Also sent"),
            h("dl", extra.flatMap((name) => [h("dt", name), h("dd", JSON.stringify(values.value[name]))])),
          ]),
        h("p", ["Runs ", h("code", spec.tool), tool.value?.description ? `: ${tool.value.description}` : ""]),
        confirming.value &&
          h("p", { role: "status" }, ["This can change data. Check the values above, then confirm to run ", h("code", spec.tool), "."]),
        done.value && !status.pending && !status.error && h("p", { role: "status" }, "Submitted"),
        status.error && h("p", { role: "alert" }, status.error),
        confirming.value && h("button", { type: "button", onClick: () => (confirming.value = false) }, "Back"),
        h("button", { type: "submit", disabled: locked }, confirming.value ? "Confirm" : (props.submitLabel ?? spec.submitLabel ?? "Submit")),
      ]);
    };
  },
});
