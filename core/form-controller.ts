/**
 * ToolForm's behaviour with no UI framework: what React's and Vue's ToolForm wrap, and
 * what an adapter for any other framework wraps too.
 *
 *   const guard = createFormGuard((values, { idempotencyKey }) => executeTool(...));
 *   const form = createFormController({ spec, initial, guard });
 *   const off = form.subscribe(() => render(form.get()));
 *   ...form.setField("carrier", "UPS"); await form.submit();
 *
 * The rules live here: changing a field clears the fields whose source reads it; values
 * are validated against the tool's schema before anything runs; a tool that can write
 * asks for confirmation first, and an edit cancels that confirmation; one idempotency
 * key per set of values, kept for retries; one submission at a time; the form locks
 * after success unless `allowResubmit`.
 */
import { getMcpToolByName, isReadOnlyTool } from "./config";
import { dependsOn, initialValues, resolveSpec, validateValues, withRequiredFields } from "./form";
import { createSubmission, newIdempotencyKey, type SubmissionState } from "./submission";
import type { FormSpec, McpToolMeta } from "./types";

type Values = Record<string, unknown>;
export type FormSubmit = (values: Values, submit: { idempotencyKey: string }) => void | Promise<void>;

/**
 * The submission guard, kept apart from the form so it can outlive it: a form rebuilt
 * while a submit runs (the parent passed a new prefill) still can't start a second one.
 */
export type FormGuard = {
  readonly status: SubmissionState;
  /** True from the moment a submit starts, before any re-render. */
  pending(): boolean;
  run(values: Values, submit: { idempotencyKey: string }): Promise<void>;
  /** Show an error without running anything (e.g. a validation message). */
  setError(error: string): void;
  subscribe(listener: () => void): () => void;
};

export function createFormGuard(onSubmit: FormSubmit): FormGuard {
  let status: SubmissionState = { pending: false, error: null };
  const listeners = new Set<() => void>();
  const update = (next: SubmissionState) => {
    status = next;
    listeners.forEach((listener) => listener());
  };
  const submission = createSubmission(async (values: Values, submit: { idempotencyKey: string }) => {
    await onSubmit(values, submit);
  }, update);
  return {
    get status() {
      return status;
    },
    pending: () => submission.state.pending,
    run: submission.run,
    setError: (error) => update({ pending: false, error }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type FormSnapshot = {
  /** The spec to render: lined up with the tool's schema and with pickers resolved. */
  spec: FormSpec;
  values: Values;
  /** Values with no field (e.g. the intent's params). They are sent too, so show them. */
  extra: string[];
  /** The real tool, from mcp-tools.json: show its name and description, not the spec's labels. */
  tool: McpToolMeta | undefined;
  /** Waiting for the user to confirm a write. */
  confirming: boolean;
  /** Submitted successfully. */
  done: boolean;
  /** Fields and the submit button are disabled. */
  locked: boolean;
  pending: boolean;
  error: string | null;
};

export type FormControllerCore = {
  get(): FormSnapshot;
  subscribe(listener: () => void): () => void;
  setField(name: string, value: unknown): void;
  /** Validate, ask for confirmation if needed, then run. Never rejects: errors are in `error`. */
  submit(): Promise<void>;
  /** Leave the confirmation and go back to editing. */
  cancelConfirm(): void;
};

export function createFormController({
  spec: rawSpec,
  initial = {},
  confirmWrites = true,
  allowResubmit = false,
  guard,
}: {
  spec: FormSpec;
  /** Prefill over field defaults. */
  initial?: Values;
  /** Ask for confirmation before running a tool that isn't read-only (default true). */
  confirmWrites?: boolean;
  /** Keep the form usable after a successful submit (default false). */
  allowResubmit?: boolean;
  guard: FormGuard;
}): FormControllerCore {
  const spec = resolveSpec(withRequiredFields(rawSpec, initial), initial);
  const tool = getMcpToolByName(spec.tool);
  const needsConfirm = confirmWrites && !isReadOnlyTool(tool);
  let values = initialValues(spec, initial);
  let confirming = false;
  let done = false;
  // One key per set of values: retries after a failure reuse it, so a request that
  // reached the server before failing isn't applied twice. Edits start a new one.
  let idempotencyKey = newIdempotencyKey();
  const listeners = new Set<() => void>();

  const snapshot = (): FormSnapshot => {
    const { pending, error } = guard.status;
    return {
      spec,
      values,
      extra: Object.keys(values).filter((name) => values[name] !== undefined && !spec.fields.some((field) => field.name === name)),
      tool,
      confirming,
      done,
      locked: pending || (done && !allowResubmit),
      pending,
      error,
    };
  };
  let current = snapshot();
  const changed = () => {
    current = snapshot();
    listeners.forEach((listener) => listener());
  };

  return {
    // The guard is shared and can change with no listener here: refresh when it did.
    get: () => (current.pending === guard.status.pending && current.error === guard.status.error ? current : (current = snapshot())),
    subscribe(listener) {
      listeners.add(listener);
      const off = guard.subscribe(changed);
      return () => {
        listeners.delete(listener);
        off();
      };
    },
    setField(name, value) {
      confirming = false; // the user confirmed the old values, not these
      idempotencyKey = newIdempotencyKey();
      if (!Object.is(values[name], value)) {
        const next = { ...values, [name]: value };
        const cleared = new Set([name]);
        // Walk every downstream dependency once, even when fields are out of order or cyclic.
        for (const changedName of cleared) {
          for (const field of spec.fields) {
            if (cleared.has(field.name) || !dependsOn(field).includes(changedName)) continue;
            cleared.add(field.name);
            delete next[field.name];
          }
        }
        values = next;
      }
      changed();
    },
    async submit() {
      if (guard.pending() || (done && !allowResubmit)) return;
      // Pickers and custom fields have no native validation, so check everything here.
      const invalid = validateValues(spec, values);
      if (invalid) return guard.setError(invalid);
      if (needsConfirm && !confirming) {
        confirming = true;
        return changed();
      }
      confirming = false;
      changed();
      try {
        await guard.run(values, { idempotencyKey });
        done = true;
        idempotencyKey = newIdempotencyKey(); // only reachable again with allowResubmit
        changed();
      } catch {
        // The guard reports the error in its status.
      }
    },
    cancelConfirm() {
      confirming = false;
      changed();
    },
  };
}
