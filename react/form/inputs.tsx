import { useState } from "react";
import { fromDateInput, toDateInput } from "../../core/form";
import type { FormFieldSpec } from "../../core/types";

export type FieldProps = {
  field: FormFieldSpec;
  value: unknown;
  onChange: (value: unknown) => void;
};

/** Object values: the LLM fills them; the user reviews/edits as JSON. */
export function JsonInput({ field, value, onChange }: FieldProps) {
  const [raw, setRaw] = useState(value == null ? "" : JSON.stringify(value, null, 2));
  return (
    <textarea
      aria-label={field.label ?? field.name}
      rows={Math.min(12, raw.split("\n").length + 1)}
      value={raw}
      onChange={(event) => {
        setRaw(event.target.value);
        try {
          onChange(event.target.value.trim() ? JSON.parse(event.target.value) : undefined);
          event.target.setCustomValidity("");
        } catch {
          event.target.setCustomValidity("Invalid JSON");
        }
      }}
    />
  );
}

export function PlainInput({ field, value, onChange }: FieldProps) {
  const name = field.label ?? field.name;
  if (field.type === "boolean") {
    return (
      <input type="checkbox" aria-label={name} checked={value === true} onChange={(event) => onChange(event.target.checked)} />
    );
  }
  if (field.type === "date" || field.type === "datetime") {
    return (
      <input
        aria-label={name}
        type={field.type === "date" ? "date" : "datetime-local"}
        value={toDateInput(field.type, value)}
        onChange={(event) => onChange(fromDateInput(field.type, event.target.value))}
      />
    );
  }
  const numeric = field.type === "integer" || field.type === "number";
  return (
    <input
      aria-label={name}
      type={numeric ? "number" : "text"}
      step={field.type === "integer" ? 1 : "any"}
      // Native limits for a quick browser message; validateValues checks them on submit too.
      min={numeric ? field.minimum : undefined}
      max={numeric ? field.maximum : undefined}
      minLength={numeric ? undefined : field.minLength}
      maxLength={numeric ? undefined : field.maxLength}
      value={value == null ? "" : String(value)}
      onChange={(event) => {
        const raw = event.target.value;
        onChange(raw === "" ? undefined : numeric ? Number(raw) : raw);
      }}
    />
  );
}
