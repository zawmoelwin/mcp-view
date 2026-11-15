import { readonly, shallowRef } from "vue";
import { createSubmission, type SubmissionState } from "../core/submission";

/** Reactive submission state for host-owned Vue forms and workflow runners. */
export function useSubmission<Args extends unknown[], Result>(
  action: (...args: Args) => Result | Promise<Result>,
) {
  const state = shallowRef<SubmissionState>({ pending: false, error: null });
  const submission = createSubmission(action, (next) => { state.value = next; });
  return { state: readonly(state), run: submission.run };
}
