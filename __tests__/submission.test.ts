import { describe, expect, it, vi } from "vitest";

import { createSubmission, type SubmissionState } from "../core/submission";

describe("submission controller", () => {
  it("runs overlapping attempts once and shares the in-flight result", async () => {
    let finish!: (result: string) => void;
    const action = vi.fn((_id: number) => new Promise<string>((resolve) => { finish = resolve; }));
    const changes: SubmissionState[] = [];
    const submission = createSubmission(action, (state) => changes.push(state));

    const first = submission.run(1);
    const second = submission.run(2);
    expect(second).toBe(first);
    expect(submission.state).toEqual({ pending: true, error: null });
    await Promise.resolve();
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith(1);
    finish("saved");
    expect(await first).toBe("saved");
    expect(await second).toBe("saved");
    expect(changes).toEqual([{ pending: true, error: null }, { pending: false, error: null }]);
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
