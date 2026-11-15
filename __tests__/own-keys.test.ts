import { expect, it } from "vitest";

import { __primeFlowsForTest, __primeViewsForTest, getFlow, getViewEntry } from "../core/config";
import { buildWizard } from "../core/dispatch";
import { createRegistry } from "../core/registry";

it("does not resolve built-in object keys as flows, views or components", () => {
  __primeFlowsForTest({});
  __primeViewsForTest({});
  for (const name of ["constructor", "__proto__", "toString"]) {
    expect(getFlow(name)).toBeUndefined();
    expect(getViewEntry(name)).toBeUndefined();
  }
  // Falls through to the single-tool path instead of treating Object as a flow.
  expect(buildWizard({ tool_name: "constructor" }).flow.steps).toHaveLength(1);

  const registry = createRegistry<() => null>();
  registry.configure({ components: {} });
  expect(registry.resolve("constructor")).toBeNull();
});
