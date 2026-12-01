/**
 * The example fixtures (examples/fixtures/*.json) against the examples' fake backend:
 * every flow runs to the end, every tool runs from a filled-in form, and every request
 * the library builds carries values of the types the tool's schema declares.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { configureMcpCore, getFlows, getMcpToolByName, loadMcpTools } from "../core/config";
import { buildWizard } from "../core/dispatch";
import { executeTool } from "../core/executor";
import { loadOptions, resolveSpec, schemaToFormSpec, searchRequired } from "../core/form";
import { advanceWith, currentStep, isDone } from "../core/wizard";
import type { FormSpec, ToolRequest, WizardState } from "../core/types";
import { createTransport } from "../examples/shared/backend";
import flows from "../examples/fixtures/mcp-flows.json";
import tools from "../examples/fixtures/mcp-tools.json";
import views from "../examples/fixtures/mcp-views.json";

const fixtures: Record<string, unknown> = { "mcp-flows.json": flows, "mcp-tools.json": tools, "mcp-views.json": views };
const requests: ToolRequest[] = [];

beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: string) => Response.json(fixtures[url.split("/").pop()!]));
  const backend = createTransport();
  const { failed } = await configureMcpCore({
    tools: "/mcp-tools.json",
    views: "/mcp-views.json",
    flows: "/mcp-flows.json",
    transport: (req, opts) => (requests.push(req), backend(req, opts)),
  });
  expect(failed).toEqual([]);
});
afterAll(() => vi.unstubAllGlobals());

const TYPES: Record<string, (v: unknown) => boolean> = {
  array: Array.isArray,
  object: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
  integer: Number.isInteger,
  number: (v) => typeof v === "number",
  string: (v) => typeof v === "string",
  boolean: (v) => typeof v === "boolean",
};

/** Each value sent has the type its tool declares (an object where an array is declared, say). */
function expectTypedRequests(from: number) {
  for (const req of requests.slice(from)) {
    const props = getMcpToolByName(req.tool)?.inputSchema?.properties ?? {};
    for (const [name, value] of Object.entries(req.input)) {
      const type = props[name]?.type as string | undefined;
      if (type && value != null) expect(TYPES[type]?.(value), `${req.tool}.${name} should be ${type}: ${JSON.stringify(value)}`).toBe(true);
    }
  }
}

/** Fill a form the way a user would: prefills, the first option of each picker, else a literal. */
async function fill(spec: FormSpec, initial: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = { ...initial };
  for (const field of resolveSpec(spec, initial).fields) {
    if (values[field.name] !== undefined) continue;
    if (field.source) {
      const { options } = await loadOptions(field.source, values, { search: searchRequired(field.source) ? "1" : "" });
      expect(options.length, `${spec.tool}.${field.name} lists something`).toBeGreaterThan(0);
      values[field.name] = field.type === "multiselect" ? [options[0].value] : options[0].value;
    } else if (field.options?.length) values[field.name] = field.options[0].value;
    else if (field.type === "boolean") values[field.name] = true;
    else if (field.type === "number" || field.type === "integer") values[field.name] = 123;
    else if (field.type === "date") values[field.name] = "2026-01-01";
    else if (field.type === "json") values[field.name] = spec.tool && getMcpToolByName(spec.tool)?.inputSchema?.properties?.[field.name]?.type === "array" ? [] : {};
    else values[field.name] = "demo";
  }
  return values;
}

async function runToEnd(state: WizardState) {
  for (let guard = 0; !isDone(state); guard++) {
    expect(guard).toBeLessThan(12);
    const step = currentStep(state);
    let contribution;
    if (step.kind === "select") {
      expect(step.selectFrom?.length, `${step.stepId} has rows to pick`).toBeGreaterThan(0);
      const first = step.selectFrom![0];
      contribution = { selection: step.selectMode === "multi" ? [first] : first };
    } else if (step.autoRun) {
      contribution = { input: step.inputs, result: await executeTool(step.toolName!, step.inputs) };
    } else {
      const spec = step.form ?? schemaToFormSpec(getMcpToolByName(step.toolName!)!);
      const values = await fill(spec, step.inputs);
      contribution = { input: values, result: await executeTool(spec.tool, values) };
    }
    state = advanceWith(state, contribution, step.stepId);
  }
}

describe("example fixtures", () => {
  it.each(Object.keys(flows.flows))(
    "flow %s runs to the end with typed requests",
    async (name) => {
      expect(getFlows()[name]).toBeDefined();
      const from = requests.length;
      await runToEnd(buildWizard({ tool_name: name, params: { order_id: 124 } }));
      expect(requests.length).toBeGreaterThan(from);
      expectTypedRequests(from);
    },
  );

  it("every tool runs from a filled-in form with typed requests", async () => {
    for (const tool of await loadMcpTools()) {
      const from = requests.length;
      const values = await fill(schemaToFormSpec(tool), { order_id: 123 });
      await executeTool(tool.name, values);
      expect(requests.at(-1)?.tool).toBe(tool.name);
      expectTypedRequests(from);
    }
  });
});
