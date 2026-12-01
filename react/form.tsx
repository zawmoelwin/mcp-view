/** Renders an LLM-built form; the host executes the tool in onSubmit. */
import { Fragment, useRef, useState, type FormEvent } from "react";
import { getMcpToolByName, isReadOnlyTool } from "../core/config";
import { dependsOn, fieldComponentProps, resolveSpec } from "../core/form";
import { createSubmission, newIdempotencyKey, type SubmissionState } from "../core/submission";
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

const isEmpty = (value: unknown) => value == null || value === "" || (Array.isArray(value) && value.length === 0);

type Guard = {
  submission: ReturnType<typeof createSubmission<[Values, { idempotencyKey: string }], void>>;
  status: SubmissionState;
  setStatus: (status: SubmissionState) => void;
};

export function ToolForm({ spec, initial = {}, ...props }: ToolFormProps) {
  // The submission guard lives here, outside the keyed Form, so a remount while a submit
  // is in flight (parent passes a new prefill) can't reset it and allow a second submit.
  const [status, setStatus] = useState<SubmissionState>({ pending: false, error: null });
  const submitCallback = useRef(props.onSubmit);
  submitCallback.current = props.onSubmit;
  const [submission] = useState(() => createSubmission(
    (input: Values, submit: { idempotencyKey: string }) => submitCallback.current(input, submit),
    setStatus,
  ));
  // Compare JSON contents so equivalent objects from a parent render preserve edits.
  return (
    <Form
      key={JSON.stringify([spec, initial])}
      spec={resolveSpec(spec, initial)}
      initial={initial}
      {...props}
      guard={{ submission, status, setStatus }}
    />
  );
}

function Form({
  spec,
  initial,
  submitLabel,
  confirmWrites = true,
  allowResubmit = false,
  guard,
}: ToolFormProps & { guard: Guard }) {
  const { submission, status, setStatus } = guard;
  const [done, setDone] = useState(false);
  // One key per set of values: retries after a failure reuse it, so a request that
  // reached the server before failing isn't applied twice. Edits start a new one.
  const idempotencyKey = useRef(newIdempotencyKey());
  const locked = status.pending || (done && !allowResubmit);
  // Labels in the spec come from the model and can say anything ("Search" on a refund);
  // the tool's identity and description come from mcp-tools.json.
  const tool = getMcpToolByName(spec.tool);
  const needsConfirm = confirmWrites && !isReadOnlyTool(tool);
  const [confirming, setConfirming] = useState(false);
  const [values, setValues] = useState<Values>(() => {
    const defaults: Values = {};
    for (const field of spec.fields) if (field.default !== undefined) defaults[field.name] = field.default;
    return { ...defaults, ...initial };
  });

  const setField = (name: string, value: unknown) => {
    setConfirming(false); // the user confirmed the old values, not these
    idempotencyKey.current = newIdempotencyKey();
    setValues((previous) => {
      if (Object.is(previous[name], value)) return previous;
      const next = { ...previous, [name]: value };
      const cleared = new Set([name]);
      // Walk every downstream dependency once, even when fields are out of order or cyclic.
      for (const changed of cleared) {
        for (const field of spec.fields) {
          if (cleared.has(field.name) || !dependsOn(field).includes(changed)) continue;
          cleared.add(field.name);
          delete next[field.name];
        }
      }
      return next;
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submission.state.pending || (done && !allowResubmit)) return;
    // Pickers cannot use native required validation; JSON validity is checked by the browser.
    const missing = spec.fields.filter((field) => field.required && isEmpty(values[field.name]));
    if (missing.length > 0) {
      setStatus({ pending: false, error: `Required: ${missing.map((field) => field.label ?? field.name).join(", ")}` });
      return;
    }
    if (needsConfirm && !confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    try {
      await submission.run(values, { idempotencyKey: idempotencyKey.current });
      setDone(true);
      idempotencyKey.current = newIdempotencyKey(); // only reachable again with allowResubmit
    } catch {
      // The controller reports the error through setStatus for rendering below.
    }
  };

  // Prefilled values with no field (e.g. from the intent's params) are still submitted,
  // so show them; otherwise an LLM could attach an unseen `amount` or `force: true`.
  const extra = Object.keys(values).filter(
    (name) => values[name] !== undefined && !spec.fields.some((field) => field.name === name),
  );

  return (
    <form onSubmit={submit} aria-busy={status.pending}>
      {spec.fields.map((field) => {
        const props = { field, value: values[field.name], onChange: (value: unknown) => setField(field.name, value) };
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
      {done && !status.pending && !status.error && <p role="status">Submitted</p>}
      {status.error && <p role="alert">{status.error}</p>}
      {confirming && (
        <button type="button" onClick={() => setConfirming(false)}>
          Back
        </button>
      )}
      <button type="submit" disabled={locked}>
        {confirming ? "Confirm" : (submitLabel ?? spec.submitLabel ?? "Submit")}
      </button>
    </form>
  );
}
