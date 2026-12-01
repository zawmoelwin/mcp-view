import { describe, expect, it, vi } from "vitest";

import { createSubmission, SubmissionPendingError, type SubmissionState } from "../core/submission";

describe("submission controller", () => {
  it("runs once and rejects an overlapping attempt instead of sharing the first result", async () => {
    let finish!: (result: string) => void;
    const action = vi.fn((_id: number) => new Promise<string>((resolve) => { finish = resolve; }));
    const changes: SubmissionState[] = [];
    const submission = createSubmission(action, (state) => changes.push(state));

    const first = submission.run(1);
    // Different values while the first is running: told it wasn't sent, not "saved".
    await expect(submission.run(2)).rejects.toBeInstanceOf(SubmissionPendingError);
    expect(submission.state).toEqual({ pending: true, error: null }); // screen error untouched
    await Promise.resolve();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith(1);
    finish("saved");
    expect(await first).toBe("saved");
    expect(changes).toEqual([{ pending: true, error: null }, { pending: false, error: null }]);
    // Once settled, a new attempt runs normally.
    const next = submission.run(2);
    await Promise.resolve(); // run() starts the action on the next microtask
    finish("saved again");
    expect(await next).toBe("saved again");
    expect(action).toHaveBeenLastCalledWith(2);
  });

  it.each([false, true])("reports failure, releases the lock, and clears the error on retry (async: %s)", async (asyncFailure) => {
    const action = vi.fn()
      .mockImplementationOnce(() => {
        if (asyncFailure) return Promise.reject(new Error("Failed"));
        throw new Error("Failed");
      })
      .mockResolvedValueOnce("saved");
    const submission = createSubmission(action);
    await expect(submission.run()).rejects.toThrow("Failed");
    expect(submission.state).toEqual({ pending: false, error: "Failed" });
    const retry = submission.run();
    expect(submission.state).toEqual({ pending: true, error: null });
    expect(await retry).toBe("saved");
    expect(submission.state).toEqual({ pending: false, error: null });
  });

  it("allows independent forms to run the same action concurrently", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const action = vi.fn(() => pending);
    const first = createSubmission(action);
    const second = createSubmission(action);
    const runs = [first.run(), second.run()];
    await Promise.resolve();
    expect(action).toHaveBeenCalledTimes(2);
    finish();
    await Promise.all(runs);
  });
});
