/** Renders an LLM-built form; the host executes the tool in onSubmit. */
import { defineComponent, h, onUnmounted, shallowRef, type ExtractPublicPropTypes, type PropType } from "vue";
import { fieldComponentProps } from "../core/form";
import { createFormController, createFormGuard } from "../core/form-controller";
import type { FormSpec } from "../core/types";
import { JsonInput, PlainInput } from "./form/inputs";
import { OptionPicker } from "./form/option-picker";
import { resolveField } from "./registry";

type Values = Record<string, unknown>;
type OnSubmit = (values: Values, submit: { idempotencyKey: string }) => void | Promise<void>;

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

export const ToolForm = defineComponent({
  name: "McpToolForm",
  props: toolFormProps,
  setup(props) {
    // The submission guard lives here, outside the keyed Form, so a reset while a submit
    // is in flight (parent passes a new prefill) can't allow a second submit.
    const guard = createFormGuard((values, submit) => props.onSubmit(values, submit));
    // Compare JSON contents so equivalent objects from a parent render preserve edits;
    // a remount also resets the fields' own state (search text, raw JSON).
    return () =>
      h(Form, {
        key: JSON.stringify([props.spec, props.initial, props.confirmWrites, props.allowResubmit]),
        options: { spec: props.spec, initial: props.initial, confirmWrites: props.confirmWrites, allowResubmit: props.allowResubmit, guard },
        submitLabel: props.submitLabel,
      });
  },
});

export type ToolFormProps = ExtractPublicPropTypes<typeof toolFormProps>;

const Form = defineComponent({
  props: {
    options: { type: Object as PropType<Parameters<typeof createFormController>[0]>, required: true },
    submitLabel: String,
  },
  setup(props) {
    const form = createFormController(props.options);
    const snapshot = shallowRef(form.get());
    onUnmounted(form.subscribe(() => (snapshot.value = form.get())));
    const submit = (event: Event) => {
      event.preventDefault();
      void form.submit();
    };

    return () => {
      // Prefilled values with no field (e.g. from the intent's params) are still submitted,
      // so `extra` lists them; otherwise an LLM could attach an unseen `amount` or `force: true`.
      const { spec, values, extra, tool, confirming, done, locked, pending, error } = snapshot.value;
      return h("form", { onSubmit: submit, "aria-busy": pending }, [
        ...spec.fields.map((field) => {
          const input = { field, value: values[field.name], onChange: (value: unknown) => form.setField(field.name, value) };
          const Custom = resolveField(field.type);
          return h("fieldset", { key: field.name, title: field.description, disabled: locked }, [
            h("legend", [field.label ?? field.name, field.required ? " *" : ""]),
            Custom
              ? h(Custom, fieldComponentProps(field, values, input.onChange))
              : field.type === "select" || field.type === "multiselect"
                ? h(OptionPicker, { ...input, values })
                : h(field.type === "json" ? JsonInput : PlainInput, input),
          ]);
        }),
        extra.length > 0 &&
          h("fieldset", { disabled: true }, [
            h("legend", "Also sent"),
            h("dl", extra.flatMap((name) => [h("dt", name), h("dd", JSON.stringify(values[name]))])),
          ]),
        h("p", ["Runs ", h("code", spec.tool), tool?.description ? `: ${tool.description}` : ""]),
        confirming &&
          h("p", { role: "status" }, ["This can change data. Check the values above, then confirm to run ", h("code", spec.tool), "."]),
        done && !pending && !error && h("p", { role: "status" }, "Submitted"),
        error && h("p", { role: "alert" }, error),
        confirming && h("button", { type: "button", onClick: form.cancelConfirm }, "Back"),
        h("button", { type: "submit", disabled: locked }, confirming ? "Confirm" : (props.submitLabel ?? spec.submitLabel ?? "Submit")),
      ]);
    };
  },
});
