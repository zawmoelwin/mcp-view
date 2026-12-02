// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { configureMcpCore } from "../core/config";
import type { FormSpec, ToolRequest, Transport } from "../core/types";
import { ToolForm } from "../react/form";
import { configureMcpReact } from "../react/registry";
import type { FieldComponentProps } from "../core/types";

const KEY = { idempotencyKey: expect.any(String) };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function configure(transport: Transport) {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ views: {}, flows: {}, tools: [{
    name: "list",
    inputSchema: { type: "object", properties: { parent: {}, page: {}, q: {} } },
    _meta: { method: "GET", path: "/list" },
  }] })));
  await configureMcpCore({ transport });
}

async function click(element: Element) {
  await act(async () => (element as HTMLElement).click());
}

async function submit() {
  await act(async () => {
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

async function change(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ToolForm", () => {
  it("disables the form and prevents overlapping submissions before React rerenders", async () => {
    let finish!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const spec: FormSpec = { tool: "save", fields: [
      { name: "note", type: "text", default: "Keep this value" },
      { name: "data", type: "json", default: { ready: true } },
      { name: "ids", type: "multiselect", default: [1], options: [{ value: 1, label: "One" }] },
    ] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={onSubmit} />));
    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(form.getAttribute("aria-busy")).toBe("true");
    for (const control of container.querySelectorAll("input, textarea, button")) {
      expect(control.matches(":disabled")).toBe(true);
    }
    const nextOnSubmit = vi.fn();
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={nextOnSubmit} />));
    await click(container.querySelector('button[type="submit"]')!);
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(nextOnSubmit).not.toHaveBeenCalled();

    await act(async () => finish());
    expect(form.getAttribute("aria-busy")).toBe("false");
    expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("Keep this value");
    // Success locks the form: a second click must not repeat the action.
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    expect(container.querySelector('[role="status"]')!.textContent).toBe("Submitted");
    await submit();
    expect(nextOnSubmit).not.toHaveBeenCalled();

    await act(async () => root.render(<ToolForm confirmWrites={false} allowResubmit spec={spec} onSubmit={nextOnSubmit} />));
    await click(container.querySelector('button[type="submit"]')!);
    expect(nextOnSubmit).toHaveBeenCalledTimes(1);
  });

  it("shows prefilled values that have no field, since they are submitted too", async () => {
    const onSubmit = vi.fn();
    const spec: FormSpec = { tool: "save", fields: [{ name: "note", type: "text" }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} initial={{ order_id: 7, amount: 99999 }} onSubmit={onSubmit} />));

    const shown = [...container.querySelectorAll("dt")].map((dt) => `${dt.textContent}=${dt.nextElementSibling!.textContent}`);
    expect(shown).toEqual(["order_id=7", "amount=99999"]);
    await submit();
    expect(onSubmit).toHaveBeenCalledWith({ order_id: 7, amount: 99999 }, KEY);
  });

  it("shows the real tool and confirms before running one that can write", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ views: {}, flows: {}, tools: [
      { name: "refund_order", description: "Refund an order", inputSchema: { type: "object", properties: {} },
        _meta: { method: "POST", path: "/refund" } },
      { name: "find_order", description: "Find orders", inputSchema: { type: "object", properties: {} },
        _meta: { method: "GET", path: "/orders" } },
    ] })));
    await configureMcpCore({ transport: async () => null });
    const onSubmit = vi.fn();
    const button = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const disguised: FormSpec = { tool: "refund_order", label: "Search orders", submitLabel: "Search",
      fields: [{ name: "note", type: "text" }] };
    await act(async () => root.render(<ToolForm spec={disguised} onSubmit={onSubmit} />));

    expect(container.textContent).toContain("Runs refund_order: Refund an order");
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(button().textContent).toBe("Confirm");
    await change(container.querySelector("input")!, "edited"); // editing withdraws the confirmation
    expect(button().textContent).toBe("Search");
    await submit();
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);

    const readOnly = vi.fn();
    await act(async () => root.render(<ToolForm spec={{ tool: "find_order", fields: [] }} onSubmit={readOnly} />));
    await submit();
    expect(readOnly).toHaveBeenCalledTimes(1);
  });

  it("reuses the idempotency key for retries and starts a new one after an edit", async () => {
    const onSubmit = vi.fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValue(undefined);
    const spec: FormSpec = { tool: "save", fields: [{ name: "note", type: "text" }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={onSubmit} />));
    await submit();
    await submit(); // retry of the same values
    await change(container.querySelector("input")!, "changed");
    await submit();
    const keys = onSubmit.mock.calls.map((call) => call[1].idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("keeps blocking submits when the form remounts mid-submit", async () => {
    let finish!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const spec: FormSpec = { tool: "save", fields: [{ name: "id", type: "integer" }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} initial={{ id: 1 }} onSubmit={onSubmit} />));
    await submit();
    // A new prefill remounts the inner form while the first submit is still running.
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} initial={{ id: 2 }} onSubmit={onSubmit} />));
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  it.each([false, true])("shows a submission failure and allows retry (async: %s)", async (asyncFailure) => {
    const onSubmit = vi.fn()
      .mockImplementationOnce(() => {
        const error = new Error("Could not save");
        if (asyncFailure) return Promise.reject(error);
        throw error;
      })
      .mockImplementationOnce(() => undefined);
    const spec: FormSpec = { tool: "save", fields: [{ name: "note", type: "text", default: "Keep this value" }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={onSubmit} />));

    await click(container.querySelector('button[type="submit"]')!);
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Could not save");
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
    expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("Keep this value");

    await click(container.querySelector('button[type="submit"]')!);
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenLastCalledWith({ note: "Keep this value" }, KEY);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("clears indirect dependents regardless of field order and handles cycles", async () => {
    await configure(async () => []);
    const onSubmit = vi.fn();
    const spec: FormSpec = { tool: "save", fields: [
      { name: "street", type: "select", source: { tool: "list", value: "id", label: "id", params: { parent: "$.city" } } },
      { name: "country", type: "select", options: [{ value: "B", label: "B" }] },
      { name: "city", type: "select", source: { tool: "list", value: "id", label: "id", params: { parent: "$.country", street: "$.street" } } },
    ] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} initial={{ country: "A", city: "A-city", street: "A-street" }} onSubmit={onSubmit} />));

    await click(container.querySelector('input[type="radio"]')!);
    await submit();

    expect(onSubmit).toHaveBeenCalledWith({ country: "B" }, KEY);
  });

  it("resets values and JSON inputs when the form or prefill changes", async () => {
    const onSubmit = vi.fn();
    const spec: FormSpec = { tool: "save", fields: [
      { name: "id", type: "integer" },
      { name: "data", type: "json", default: { version: 1 } },
    ] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} initial={{ id: 1 }} onSubmit={onSubmit} />));
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} initial={{ id: 2 }} onSubmit={onSubmit} />));
    await submit();
    expect(onSubmit).toHaveBeenLastCalledWith({ id: 2, data: { version: 1 } }, KEY);

    const nextSpec: FormSpec = { ...spec, tool: "other", fields: [
      spec.fields[0], { name: "data", type: "json", default: { version: 2 } },
    ] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={nextSpec} initial={{ id: 3 }} onSubmit={onSubmit} />));
    expect(container.querySelector("textarea")!.value).toBe(JSON.stringify({ version: 2 }, null, 2));
    await submit();
    expect(onSubmit).toHaveBeenLastCalledWith({ id: 3, data: { version: 2 } }, KEY);
  });

  it("keeps edits when equivalent form and prefill objects are recreated", async () => {
    const onSubmit = vi.fn();
    const spec: FormSpec = { tool: "save", fields: [{ name: "id", type: "select", options: [{ value: 2, label: "Two" }] }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} initial={{ id: 1 }} onSubmit={onSubmit} />));
    await click(container.querySelector('input[type="radio"]')!);
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={JSON.parse(JSON.stringify(spec))} initial={{ id: 1 }} onSubmit={onSubmit} />));
    await submit();
    expect(onSubmit).toHaveBeenCalledWith({ id: 2 }, KEY);
  });

  it("preserves JSON validation and numeric input conversion", async () => {
    const onSubmit = vi.fn();
    const spec: FormSpec = { tool: "save", fields: [
      { name: "count", type: "integer", required: true },
      { name: "data", type: "json" },
    ] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={onSubmit} />));
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Required: count");

    await change(container.querySelector('input[type="number"]')!, "7");
    const editor = container.querySelector("textarea")!;
    await change(editor, "{");
    expect(editor.validationMessage).toBe("Invalid JSON");
    await click(container.querySelector('button[type="submit"]')!);
    expect(onSubmit).not.toHaveBeenCalled();

    await change(editor, '{"ready":true}');
    await click(container.querySelector('button[type="submit"]')!);
    expect(onSubmit).toHaveBeenCalledWith({ count: 7, data: { ready: true } }, KEY);
  });

  it("does not list an option twice when rows shift between pages", async () => {
    // A row inserted on the server pushes "b" from page 1 onto page 2.
    const pages: Record<number, unknown[]> = { 1: [{ id: "a" }, { id: "b" }], 2: [{ id: "b" }, { id: "c" }] };
    await configure(async (request) => pages[Number(request.query.page)]);
    const spec: FormSpec = { tool: "save", fields: [{ name: "pick", type: "multiselect",
      source: { tool: "list", value: "id", label: "id", paging: { param: "page", size: 2 } } }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const loadMore = [...container.querySelectorAll("button")].find((button) => button.textContent === "Load more")!;
    await click(loadMore);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect([...container.querySelectorAll("details li")].map((li) => li.textContent)).toEqual(["a", "b", "c"]);
  });

  it("cancels the in-flight page when a newer search replaces it", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    await configure((_request, context) => (signals.push(context.signal), new Promise(() => {})));
    const spec: FormSpec = { tool: "save", fields: [{ name: "pick", type: "select",
      source: { tool: "list", value: "id", label: "id", search: "q" } }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(signals).toHaveLength(1);

    await change(container.querySelector('input[type="search"]')!, "acme");
    expect(signals[0]?.aborted).toBe(true); // before the debounce: the old page can't land
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
  });

  it("retries the page that failed, e.g. after a 401 and a token refresh", async () => {
    let expired = true;
    const pages: Record<number, unknown[]> = { 1: [{ id: "a" }, { id: "b" }], 2: [{ id: "c" }] };
    await configure(async (request) => {
      if (expired) throw new Error("HTTP 401");
      return pages[Number(request.query.page)];
    });
    const spec: FormSpec = { tool: "save", fields: [{ name: "pick", type: "multiselect",
      source: { tool: "list", value: "id", label: "id", paging: { param: "page", size: 2 } } }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label)!;
    const rows = () => [...container.querySelectorAll("details li")].map((li) => li.textContent);
    expect(container.textContent).toContain("HTTP 401");

    expired = false;
    await click(button("Retry"));
    expect(rows()).toEqual(["a", "b"]);
    expect(container.textContent).not.toContain("HTTP 401");

    expired = true; // fails again on "Load more": Retry asks for page 2, not page 1
    await click(button("Load more"));
    expired = false;
    await click(button("Retry"));
    expect(rows()).toEqual(["a", "b", "c"]);
  });

  it.each([false, true])("ignores a stale response after a parent changes (failure: %s)", async (failure) => {
    let finish!: (rows: unknown) => void;
    let reject!: (reason: Error) => void;
    const transport = vi.fn((_request: ToolRequest) => new Promise((resolve, fail) => { finish = resolve; reject = fail; }));
    await configure(transport);
    const spec: FormSpec = { tool: "save", fields: [
      { name: "parent", type: "select", options: [{ value: "B", label: "B" }] },
      { name: "child", type: "select", source: {
        tool: "list", value: "id", label: "name", params: { parent: "$.parent" }, paging: { param: "page", size: 1 },
      } },
    ] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} initial={{ parent: "A" }} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(transport).toHaveBeenCalledTimes(1);

    await click(container.querySelector('input[type="radio"]')!);
    await act(async () => {
      if (failure) reject(new Error("old request failed"));
      else finish([{ id: "old", name: "A-only" }]);
    });
    expect(container.textContent).not.toContain("A-only");
    expect(container.textContent).not.toContain("old request failed");
    expect(container.textContent).not.toContain("Load more");

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(transport.mock.calls[1][0].query).toEqual({ parent: "B", page: 1 });
    await act(async () => finish([{ id: "new", name: "B-only" }]));
    expect(container.textContent).toContain("B-only");
  });

  it("hides the search box when the source turns search off", async () => {
    await configure(async () => [{ id: "a" }]);
    const spec: FormSpec = { tool: "save", fields: [{ name: "pick", type: "select", source: { tool: "list", value: "id", label: "id", search: false } }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(container.querySelector('input[type="search"]')).toBeNull();
    expect(container.textContent).toContain("a");
  });

  it("renders a registered component for its field type, with the source's capabilities", async () => {
    await configure(async () => [{ id: "x" }, { id: "y" }]);
    const seen: FieldComponentProps[] = [];
    function MyMultiSelect(props: FieldComponentProps) {
      seen.push(props);
      return <button type="button" onClick={() => props.onChange(["x", "y"])}>pick both</button>;
    }
    configureMcpReact({ fields: { multiselect: MyMultiSelect } });
    const onSubmit = vi.fn();
    const spec: FormSpec = { tool: "save", fields: [
      { name: "picks", type: "multiselect", source: { tool: "list", value: "id", label: "id", search: "q", paging: { param: "page" } } },
      { name: "note", type: "text" },
    ] };
    try {
      await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={onSubmit} />));
      expect(seen[0]).toMatchObject({ canSearch: true, canPage: true, missing: [] });
      expect((await seen[0].load!({ page: 1 })).options).toEqual([{ value: "x", label: "x" }, { value: "y", label: "y" }]);
      expect(container.querySelectorAll('input[aria-label="note"]')).toHaveLength(1); // unlisted type: built-in
      await click([...container.querySelectorAll("button")].find((b) => b.textContent === "pick both")!);
      await submit();
      expect(onSubmit).toHaveBeenCalledWith({ picks: ["x", "y"] }, KEY);
    } finally {
      configureMcpReact({});
    }
  });

  it("narrows a source's options with the filters its tool declares", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ views: {}, flows: {}, tools: [{
      name: "orders",
      inputSchema: { type: "object", properties: {
        status: { type: "string", enum: ["open", "held"] },
        since: { type: "string", format: "date" },
      } },
      _meta: { method: "GET", path: "/orders" },
    }] })));
    const queries: Record<string, unknown>[] = [];
    await configureMcpCore({ transport: async (request) => (queries.push(request.query), [{ id: 1 }]) });
    const spec: FormSpec = { tool: "save", fields: [{ name: "order", type: "select", source: { tool: "orders", value: "id", label: "id" } }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(queries).toEqual([{}]);

    await click(container.querySelector('fieldset[aria-label="Filter order"] input[type="radio"]')!); // status: open
    await change(container.querySelector('input[type="date"]')!, "2026-11-01");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(queries.at(-1)).toEqual({ status: "open", since: "2026-11-01" });
  });

  it("a filter over a scoped source waits for its scope instead of sending a request without it", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ views: {}, flows: {}, tools: [
      { name: "orders", _meta: { method: "GET", path: "/orders" }, inputSchema: { type: "object", properties: {
        customer_id: { type: "integer", "x-source": { tool: "customers", label: "name" } } } } },
      { name: "customers", _meta: { method: "GET", path: "/customers" }, inputSchema: { type: "object", required: ["business_id"],
        properties: { business_id: { type: "integer", enum: [1, 2] } } } },
    ] })));
    const requests: ToolRequest[] = [];
    await configureMcpCore({ transport: async (request) => {
      requests.push(request);
      if (request.tool === "customers" && request.query.business_id == null) throw new Error("400 business_id is required");
      return request.tool === "customers" ? [{ id: 7, name: "Ada" }] : [{ id: 1 }];
    } });
    const spec: FormSpec = { tool: "save", fields: [{ name: "order", type: "select", source: { tool: "orders", value: "id", label: "id" } }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const filters = container.querySelector('fieldset[aria-label="Filter order"]')!;
    expect(filters.textContent).toContain("Choose business_id first");
    expect(requests.filter((r) => r.tool === "customers")).toEqual([]);

    await click(filters.querySelector('input[type="radio"][name="business_id"]')!); // business 1
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(requests.filter((r) => r.tool === "customers").map((r) => r.query)).toEqual([{ business_id: 1 }]);
    expect(filters.textContent).toContain("Ada");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("clears an optional single select back to unset; a filter's Clear lists unfiltered again", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ views: {}, flows: {}, tools: [{
      name: "orders",
      inputSchema: { type: "object", properties: { status: { type: "string", enum: ["open", "held"] } } },
      _meta: { method: "GET", path: "/orders" },
    }] })));
    const queries: Record<string, unknown>[] = [];
    await configureMcpCore({ transport: async (request) => (queries.push(request.query), [{ id: 1 }]) });
    const onSubmit = vi.fn();
    const spec: FormSpec = { tool: "save", fields: [
      { name: "order", type: "select", source: { tool: "orders", value: "id", label: "id" } },
      { name: "colour", type: "select", options: [{ value: "red", label: "Red" }] },
      { name: "size", type: "select", required: true, options: [{ value: "s", label: "S" }] },
    ] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={onSubmit} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const clear = (label: string) => container.querySelector(`button[aria-label="Clear ${label}"]`);
    expect(clear("status")).toBeNull(); // nothing chosen yet

    // A filter: pick a status, then Clear lists the unfiltered orders again.
    await click(container.querySelector('fieldset[aria-label="Filter order"] input[type="radio"]')!);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(queries.at(-1)).toEqual({ status: "open" });
    await click(clear("status")!);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(queries.at(-1)).toEqual({});
    expect(clear("status")).toBeNull();

    // A field: optional colour can be cleared, required size has no Clear.
    const radio = (name: string) => container.querySelector<HTMLInputElement>(`input[type="radio"][name="${name}"]`)!;
    await click(radio("colour"));
    await click(radio("size"));
    expect(clear("size")).toBeNull();
    await click(clear("colour")!);
    expect(radio("colour").checked).toBe(false);
    await submit();
    expect(onSubmit.mock.calls[0][0]).toEqual({ size: "s" });
  });

  it("waits for search text when the source tool requires it", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ views: {}, flows: {}, tools: [{
      name: "search_orders", _meta: { method: "GET", path: "/orders" },
      inputSchema: { type: "object", required: ["q"], properties: { q: { type: "string" } } },
    }] })));
    const queries: Record<string, unknown>[] = [];
    await configureMcpCore({ transport: async (request) => (queries.push(request.query), [{ id: 1 }]) });
    const spec: FormSpec = { tool: "save", fields: [{ name: "order", type: "select", source: { tool: "search_orders", value: "id", label: "id" } }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(queries).toEqual([]);
    expect(container.textContent).toContain("Type to search");
    await change(container.querySelector('input[type="search"]')!, "SO-1");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(queries).toEqual([{ q: "SO-1" }]);
  });

  it("asks up the dependency chain first: business, then customer, then order", async () => {
    const list = (name: string, required: string[] = []) => ({
      name, _meta: { method: "GET", path: `/${name}` },
      inputSchema: { type: "object", required, properties: Object.fromEntries(required.map((p) => [p, { type: "integer" }])) },
    });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ views: {}, flows: {}, tools: [
      list("list_businesses"), list("list_customers", ["business_id"]), list("list_orders", ["customer_id"]),
    ] })));
    const paths: string[] = [];
    await configureMcpCore({ transport: async (request) => (paths.push(`${request.path} ${JSON.stringify(request.query)}`), [{ id: 1, name: "one" }]) });
    // The model only asked for an order; the graph adds what listing orders needs.
    const spec: FormSpec = { tool: "save", fields: [{ name: "order", type: "select", source: { tool: "list_orders", value: "id", label: "id" } }] };
    await act(async () => root.render(<ToolForm confirmWrites={false} spec={spec} onSubmit={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect([...container.querySelectorAll("legend")].map((l) => l.textContent)).toEqual(["business_id *", "customer_id *", "order"]);
    expect(paths).toEqual(["/list_businesses {}"]);

    const pickFirst = async (index: number) => {
      await click(container.querySelectorAll("form > fieldset")[index].querySelector('input[type="radio"]')!);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    };
    await pickFirst(0);
    expect(paths.at(-1)).toBe('/list_customers {"business_id":1}');
    await pickFirst(1);
    expect(paths.at(-1)).toBe('/list_orders {"customer_id":1}');
  });
});


describe("ToolForm validation", () => {
  const spec: FormSpec = {
    tool: "list",
    fields: [
      { name: "amount", type: "number", required: true, minimum: 1 },
      { name: "notify", type: "boolean", required: true },
    ],
  };

  it("submits an untouched required checkbox as false, and blocks a value below the minimum", async () => {
    await configure(async () => null);
    const onSubmit = vi.fn();
    await act(async () => root.render(<ToolForm spec={spec} initial={{ amount: -5 }} confirmWrites={false} onSubmit={onSubmit} />));
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("amount must be at least 1");
    expect(container.querySelector('input[type="number"]')!.getAttribute("min")).toBe("1");
    await change(container.querySelector('input[type="number"]') as HTMLInputElement, "3");
    await submit();
    expect(onSubmit).toHaveBeenCalledWith({ amount: 3, notify: false }, KEY);
  });
});
