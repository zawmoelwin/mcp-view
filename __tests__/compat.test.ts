import { describe, expect, it, vi } from "vitest";

import { configureMcpCore, getViewKey, isFlowIntent } from "../core";
import { __primeFlowsForTest, __primeViewsForTest } from "../core";
import { configureMcpReact, getToolView } from "../react";

describe("deprecated APIs still behave as before", () => {
  it("accepts groups/fallbackView and resolves views by name", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ tools: [], views: {}, flows: {} })));
    await configureMcpCore({ groups: "/g.json", fallbackView: "Fallback", transport: async () => null });
    vi.unstubAllGlobals();

    __primeViewsForTest({ get_order: { component: "OrderView" } });
    expect(getViewKey("get_order")).toBe("OrderView");
    expect(getViewKey("unknown")).toBe("Fallback");

    const OrderView = () => null;
    configureMcpReact({ components: { OrderView } });
    expect(getToolView("get_order")).toBe(OrderView);
  });

  it("isFlowIntent reports registered flows", () => {
    __primeFlowsForTest({ f: { label: "F", steps: [{ id: "a", kind: "tool", tool: "t" }] } });
    expect(isFlowIntent("f")).toBe(true);
    expect(isFlowIntent("t")).toBe(false);
  });
});
