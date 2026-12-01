// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useSubmission } from "../vue";

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.innerHTML = "";
});

function mount(onSubmit: () => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  app = createApp(defineComponent({
    setup() {
      const { state, run } = useSubmission(onSubmit);
      return () => h("form", {
        "aria-busy": state.value.pending,
        onSubmit: (event: Event) => {
          event.preventDefault();
          // The error is shown through the composable's reactive state.
          void run().catch(() => {});
        },
      }, [
        h("fieldset", { disabled: state.value.pending }, [
          h("input", { value: "Keep this value" }),
          h("button", { type: "submit" }, "Save"),
        ]),
        state.value.error ? h("p", { role: "alert" }, state.value.error) : null,
      ]);
    },
  }));
  app.mount(container);
  return container;
}

describe("Vue submission", () => {
  it("disables controls and guards repeated events before a Vue update", async () => {
    let finish!: () => void;
    const action = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const container = mount(action);
    const form = container.querySelector("form")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await nextTick();
    expect(action).toHaveBeenCalledTimes(1);
    expect(form.getAttribute("aria-busy")).toBe("true");
    for (const control of container.querySelectorAll("input, button")) expect(control.matches(":disabled")).toBe(true);
    finish();
    await vi.waitFor(() => expect(form.getAttribute("aria-busy")).toBe("false"));
    expect(container.querySelector("input")!.value).toBe("Keep this value");
  });

  it.each([false, true])("shows failures and allows retry (async: %s)", async (asyncFailure) => {
    const action = vi.fn()
      .mockImplementationOnce(() => {
        if (asyncFailure) return Promise.reject(new Error("Could not save"));
        throw new Error("Could not save");
      })
      .mockResolvedValueOnce(undefined);
    const container = mount(action);
    container.querySelector("button")!.click();
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not save"));
    expect(container.querySelector("input")!.matches(":disabled")).toBe(false);
    container.querySelector("button")!.click();
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).toBeNull());
    expect(action).toHaveBeenCalledTimes(2);
  });
});
