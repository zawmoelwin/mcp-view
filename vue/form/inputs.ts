import { defineComponent, h, ref, type PropType } from "vue";
import { fromDateInput, toDateInput } from "../../core/form";
import type { FormFieldSpec } from "../../core/types";

export const fieldProps = {
  field: { type: Object as PropType<FormFieldSpec>, required: true },
  value: { type: null as unknown as PropType<unknown>, required: false },
  onChange: { type: Function as PropType<(value: unknown) => void>, required: true },
} as const;

/** Object values: the LLM fills them; the user reviews/edits as JSON. */
export const JsonInput = defineComponent({
  name: "McpJsonInput",
  props: fieldProps,
  setup(props) {
    const raw = ref(props.value == null ? "" : JSON.stringify(props.value, null, 2));
    return () =>
      h("textarea", {
        "aria-label": props.field.label ?? props.field.name,
        rows: Math.min(12, raw.value.split("\n").length + 1),
        value: raw.value,
        onInput: (event: Event) => {
          const target = event.target as HTMLTextAreaElement;
          raw.value = target.value;
          try {
            props.onChange(target.value.trim() ? JSON.parse(target.value) : undefined);
            target.setCustomValidity("");
          } catch {
            target.setCustomValidity("Invalid JSON");
          }
        },
      });
  },
});

export const PlainInput = defineComponent({
  name: "McpPlainInput",
  props: fieldProps,
  setup(props) {
    return () => {
      const { field, value, onChange } = props;
      const name = field.label ?? field.name;
      if (field.type === "boolean") {
        return h("input", {
          type: "checkbox",
          "aria-label": name,
          checked: value === true,
          onChange: (event: Event) => onChange((event.target as HTMLInputElement).checked),
        });
      }
      if (field.type === "date" || field.type === "datetime") {
        return h("input", {
          "aria-label": name,
          type: field.type === "date" ? "date" : "datetime-local",
          value: toDateInput(field.type, value),
          onInput: (event: Event) => onChange(fromDateInput(field.type, (event.target as HTMLInputElement).value)),
        });
      }
      const numeric = field.type === "integer" || field.type === "number";
      return h("input", {
        "aria-label": name,
        type: numeric ? "number" : "text",
        step: field.type === "integer" ? 1 : "any",
        // Native limits for a quick browser message; validateValues checks them on submit too.
        min: numeric ? field.minimum : undefined,
        max: numeric ? field.maximum : undefined,
        minlength: numeric ? undefined : field.minLength,
        maxlength: numeric ? undefined : field.maxLength,
        value: value == null ? "" : String(value),
        onInput: (event: Event) => {
          const raw = (event.target as HTMLInputElement).value;
          onChange(raw === "" ? undefined : numeric ? Number(raw) : raw);
        },
      });
    };
  },
});
