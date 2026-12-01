import { useRef, useState } from "react";
import { createSubmission, type SubmissionState } from "../core/submission";

/**
 * Submission state for host-owned React forms (React's useSubmission, like Vue's).
 * The guard is created once, so an in-flight submit survives re-renders; the action
 * always resolves to the latest one, so the freshest closure is used.
 */
export function useSubmission<Args extends unknown[], Result>(
  action: (...args: Args) => Result | Promise<Result>,
) {
  const [state, setState] = useState<SubmissionState>({ pending: false, error: null });
  const actionRef = useRef(action);
  actionRef.current = action;
  const [submission] = useState(() => createSubmission(
    (...args: Args) => actionRef.current(...args),
    (next) => setState(next),
  ));
  return { state, run: submission.run };
}
