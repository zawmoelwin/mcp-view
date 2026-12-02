/** Renders an LLM-built form; the host executes the tool in onSubmit. */
import { Fragment, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { fieldComponentProps } from "../core/form";
import { createFormController, createFormGuard } from "../core/form-controller";
import type { FormSpec } from "../core/types";
import { JsonInput, PlainInput } from "./form/inputs";
import { OptionPicker } from "./form/option-picker";
import { resolveField } from "./registry";

type Values = Record<string, unknown>;

export type ToolFormProps = {
  spec: FormSpec;
  /** Prefill over field defaults. Changing the spec or prefill resets the form. */
  initial?: Values;
  submitLabel?: string;
  /** Ask for confirmation before running a tool that isn't read-only (default true). */
  confirmWrites?: boolean;
  /** Keep the form usable after a successful submit (default false: it locks, so a
   *  second click can't repeat the action). */
  allowResubmit?: boolean;
  /** Pass `idempotencyKey` on to executeTool; it stays the same across retries of these values. */
  onSubmit: (values: Values, submit: { idempotencyKey: string }) => void | Promise<void>;
};

export function ToolForm({ spec, initial = {}, confirmWrites = true, allowResubmit = false, submitLabel, onSubmit }: ToolFormProps) {
  // The submission guard lives here, outside the keyed Form, so a remount while a submit
  // is in flight (parent passes a new prefill) can't reset it and allow a second submit.
  const submitCallback = useRef(onSubmit);
  submitCallback.current = onSubmit;
  const [guard] = useState(() => createFormGuard((values, submit) => submitCallback.current(values, submit)));
  // Compare JSON contents so equivalent objects from a parent render preserve edits.
  return (
    <Form
      key={JSON.stringify([spec, initial, confirmWrites, allowResubmit])}
      options={{ spec, initial, confirmWrites, allowResubmit, guard }}
      submitLabel={submitLabel}
    />
  );
}

function Form({ options, submitLabel }: { options: Parameters<typeof createFormController>[0]; submitLabel?: string }) {
  const [form] = useState(() => createFormController(options));
  const { spec, values, extra, tool, confirming, done, locked, pending, error } = useSyncExternalStore(form.subscribe, form.get, form.get);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void form.submit();
  };

  // Prefilled values with no field (e.g. from the intent's params) are still submitted,
  // so `extra` lists them; otherwise an LLM could attach an unseen `amount` or `force: true`.
  return (
    <form onSubmit={submit} aria-busy={pending}>
      {spec.fields.map((field) => {
        const props = { field, value: values[field.name], onChange: (value: unknown) => form.setField(field.name, value) };
        const Custom = resolveField(field.type);
        return (
          <fieldset key={field.name} title={field.description} disabled={locked}>
            <legend>
              {field.label ?? field.name}
              {field.required && " *"}
            </legend>
            {Custom ? (
              <Custom {...fieldComponentProps(field, values, props.onChange)} />
            ) : field.type === "select" || field.type === "multiselect" ? (
              <OptionPicker {...props} values={values} />
            ) : field.type === "json" ? (
              <JsonInput {...props} />
            ) : (
              <PlainInput {...props} />
            )}
          </fieldset>
        );
      })}
      {extra.length > 0 && (
        <fieldset disabled>
          <legend>Also sent</legend>
          <dl>
            {extra.map((name) => (
              <Fragment key={name}>
                <dt>{name}</dt>
                <dd>{JSON.stringify(values[name])}</dd>
              </Fragment>
            ))}
          </dl>
        </fieldset>
      )}
      <p>
        Runs <code>{spec.tool}</code>
        {tool?.description ? `: ${tool.description}` : ""}
      </p>
      {confirming && (
        <p role="status">
          This can change data. Check the values above, then confirm to run <code>{spec.tool}</code>.
        </p>
      )}
      {done && !pending && !error && <p role="status">Submitted</p>}
      {error && <p role="alert">{error}</p>}
      {confirming && (
        <button type="button" onClick={form.cancelConfirm}>
          Back
        </button>
      )}
      <button type="submit" disabled={locked}>
        {confirming ? "Confirm" : (submitLabel ?? spec.submitLabel ?? "Submit")}
      </button>
    </form>
  );
}
