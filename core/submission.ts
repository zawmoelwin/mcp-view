/** Per-form/workflow execution guard, shared by web and native adapters. */
export type SubmissionState = { pending: boolean; error: string | null };

/**
 * Thrown by run() while an earlier run is still pending. Nothing was sent for this
 * call; keep the UI disabled from `state.pending` and let the user resubmit after.
 */
export class SubmissionPendingError extends Error {
  constructor() {
    super("A submission is already in progress");
    this.name = "SubmissionPendingError";
  }
}

export function createSubmission<Args extends unknown[], Result>(
  action: (...args: Args) => Result | Promise<Result>,
  onChange?: (state: SubmissionState) => void,
) {
  let state: SubmissionState = { pending: false, error: null };
  let inFlight: Promise<Result> | null = null;

  const update = (next: SubmissionState) => {
    state = next;
    onChange?.(state);
  };

  return {
    get state(): Readonly<SubmissionState> { return state; },
    run(...args: Args): Promise<Result> {
      // Reject rather than hand back the running call's result: a second caller with
      // different values must not be told they were saved. state.error is left alone,
      // since the running submission's outcome is what the screen should show.
      if (inFlight) return Promise.reject(new SubmissionPendingError());
      // Defer the callback so the guard is installed before even synchronous work starts.
      inFlight = Promise.resolve()
        .then(() => action(...args))
        .catch((error: unknown) => {
          state = { pending: true, error: error instanceof Error ? error.message : String(error) };
          throw error;
        })
        .finally(() => {
          inFlight = null;
          update({ pending: false, error: state.error });
        });
      update({ pending: true, error: null });
      return inFlight;
    },
  };
}

/** A fresh key for one submission; reuse it for that submission's retries. */
export function newIdempotencyKey(): string {
  const crypto = globalThis.crypto;
  if (crypto?.randomUUID) return crypto.randomUUID();
  // ponytail: non-crypto fallback for runtimes without Web Crypto; unique enough to
  // dedupe, and the key is not a secret. Use a UUID library there if collisions matter.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}
