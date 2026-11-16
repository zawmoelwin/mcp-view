import { beforeEach, describe, expect, it } from "vitest";

import { __primeViewsForTest } from "../core/config";
import { matchWhen, resolveView, safeStringify } from "../core/display";
import type { ViewEntry } from "../core/types";

describe("matchWhen (shape DSL)", () => {
  it("array — bare array or wrapped list", () => {
    expect(matchWhen([1, 2], "array")).toBe(true);
    expect(matchWhen({ items: [1] }, "array")).toBe(true);
    expect(matchWhen({ id: 1 }, "array")).toBe(false);
  });
  it("object — single entity, not a list wrapper", () => {
    expect(matchWhen({ id: 1, name: "x" }, "object")).toBe(true);
    expect(matchWhen({ items: [] }, "object")).toBe(false);
    expect(matchWhen([1], "object")).toBe(false);
  });
  it("empty — null, empty array, empty wrapped list, empty object", () => {
    expect(matchWhen(null, "empty")).toBe(true);
    expect(matchWhen([], "empty")).toBe(true);
    expect(matchWhen({ items: [] }, "empty")).toBe(true);
    expect(matchWhen({}, "empty")).toBe(true);
    expect(matchWhen({ id: 1 }, "empty")).toBe(false);
  });
  it("primitive + has:keys", () => {
    expect(matchWhen("hi", "primitive")).toBe(true);
    expect(matchWhen(5, "primitive")).toBe(true);
    expect(matchWhen({ status: 1, count: 2 }, "has:status,count")).toBe(true);
    expect(matchWhen({ status: 1 }, "has:status,count")).toBe(false);
  });
});

describe("resolveView", () => {
  beforeEach(() => {
    const views: Record<string, ViewEntry> = {
      get_order: { component: "OrderDetailToolView" },
      list_orders_summary: { display: "stat-cards", config: { label: "status", value: "count" } },
      search_anything: {
        rules: [
          { when: "empty", display: "empty" },
          { when: "array", display: "card-grid" },
          { when: "object", display: "detail" },
        ],
        default: { display: "raw" },
      },
      _default: {
        rules: [{ when: "array", display: "card-grid" }],
        default: { display: "raw" },
      },
    };
    __primeViewsForTest(views);
  });

  it("returns an explicit custom component", () => {
    expect(resolveView("get_order", { id: 1 })).toEqual({ component: "OrderDetailToolView", display: undefined, config: undefined });
  });

  it("returns a display + config passthrough", () => {
    expect(resolveView("list_orders_summary", { status: 1 })).toEqual({
      component: undefined,
      display: "stat-cards",
      config: { label: "status", value: "count" },
    });
  });

  it("picks the first matching rule by response shape", () => {
    expect(resolveView("search_anything", []).display).toBe("empty");
    expect(resolveView("search_anything", [{ id: 1 }]).display).toBe("card-grid");
    expect(resolveView("search_anything", { id: 1 }).display).toBe("detail");
    expect(resolveView("search_anything", 42).display).toBe("raw"); // no rule → default
  });

  it("falls back to the _default entry for unregistered tools", () => {
    expect(resolveView("some_unmapped_tool", [{ a: 1 }]).display).toBe("card-grid");
    expect(resolveView("some_unmapped_tool", "x").display).toBe("raw");
  });
});

describe("safeStringify", () => {
  it("prints BigInt and circular data instead of throwing", () => {
    const order: Record<string, unknown> = { id: 1n, lines: [] };
    order.self = order;
    expect(JSON.parse(safeStringify(order))).toEqual({ id: "1", lines: [], self: "[Circular]" });
  });

  it("prints a value shared by two branches in full, since it is not a cycle", () => {
    const address = { city: "Yangon" };
    expect(JSON.parse(safeStringify({ billing: address, shipping: address }))).toEqual({
      billing: { city: "Yangon" },
      shipping: { city: "Yangon" },
    });
    expect(safeStringify(undefined)).toBe("undefined");
  });
});

describe("has: rules", () => {
  it("match the result's own keys, not inherited ones", () => {
    expect(matchWhen({ id: 1, status: "open" }, "has:id,status")).toBe(true);
    expect(matchWhen({ id: 1 }, "has:constructor")).toBe(false);
    expect(matchWhen({ id: 1 }, "has:toString")).toBe(false);
  });
});
