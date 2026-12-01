// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSubmission } from "../react";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function Form({ onSubmit }: { onSubmit: () => void | Promise<void> }) {
  const { state, run } = useSubmission(onSubmit);
  return (
    <form aria-busy={state.pending} onSubmit={(event) => { event.preventDefault(); void run().catch(() => {}); }}>
      <fieldset disabled={state.pending}>
        <input value="Keep this value" />
        <button type="submit">Save</button>
      </fieldset>
      {state.error ? <p role="alert">{state.error}</p> : null}
    </form>
  );
}

describe("React submission", () => {
  it("disables controls and guards repeated events before a React update", async () => {
    let finish!: () => void;
    const action = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Form onSubmit={action} />));
    const form = container.querySelector("form")!;
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(action).toHaveBeenCalledTimes(1);
    expect(form.getAttribute("aria-busy")).toBe("true");
    for (const control of container.querySelectorAll("input, button")) expect(control.matches(":disabled")).toBe(true);
    await act(async () => { finish(); });
    await act(async () => {});
    expect(form.getAttribute("aria-busy")).toBe("false");
    expect(container.querySelector("input")!.value).toBe("Keep this value");
  });

  it.each([false, true])("shows failures and allows retry (async: %s)", async (asyncFailure) => {
    const action = vi.fn()
      .mockImplementationOnce(() => {
        if (asyncFailure) return Promise.reject(new Error("Could not save"));
        throw new Error("Could not save");
      })
      .mockResolvedValueOnce(undefined);
    await act(async () => root.render(<Form onSubmit={action} />));
    const form = container.querySelector("form")!;
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => {});
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not save");
    expect(container.querySelector("input")!.matches(":disabled")).toBe(false);
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => {});
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("resolves the action to the latest one on re-render", async () => {
    let finish!: () => void;
    const actions: ReturnType<typeof vi.fn>[] = [];
    function Latest() {
      const action = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
      actions.push(action);
      const { state, run } = useSubmission(action);
      return (
        <form aria-busy={state.pending} onSubmit={(event) => { event.preventDefault(); void run().catch(() => {}); }}>
          <button type="submit">Save</button>
        </form>
      );
    }
    function Parent() {
      const [n, setN] = useState(0);
      return (
        <div>
          <Latest />
          <button onClick={() => setN(n + 1)}>rerender</button>
        </div>
      );
    }
    await act(async () => root.render(<Parent />));
    expect(actions).toHaveLength(1);
    await act(async () => (container.querySelector("button:not([type])") as HTMLButtonElement).click());
    await act(async () => {});
    expect(actions).toHaveLength(2);
    const latest = actions.at(-1);
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => {});
    // The submit's state update re-renders and creates a newer action; the one
    // current at submit time is the one that ran.
    expect(latest).toHaveBeenCalledTimes(1);
    expect(actions[0]).not.toHaveBeenCalled();
    await act(async () => { finish(); });
    await act(async () => {});
  });
});
