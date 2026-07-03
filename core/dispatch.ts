/**
 * Dispatch — the "pseudo-MCP hijack" keystone, framework-agnostic.
 *
 * Flows are advertised to the LLM as ordinary single tools (flowToTool). The LLM
 * picks a tool and emits an intent; buildWizard() decides what that call really is
 * and returns a WizardState for the reducer to run:
 *
 *   - name is a flow            → hijack: run the pre-authored multi-step procedure
 *   - intent carries a procedure → run that ad-hoc procedure
 *   - name is a single tool      → one-step flow (just a form)
 *
 * All four entry shapes collapse to a WizardState; the UI never special-cases them.
 */
import { getFlow, getFlows, getMcpToolByName } from "./config";
import { createWizard } from "./wizard";
import type { FlowDef, FlowStep, McpToolMeta, WizardPrefill, WizardState } from "./types";

/** An ad-hoc procedure step proposed by the LLM (option 2). */
export type ProcedureStep = {
  id?: string;
  tool: string;
  view?: string;
  inputs?: Record<string, unknown>;
  kind?: FlowStep["kind"];
  from?: string;
  nextLabel?: string;
  submitLabel?: string;
};

export type McpIntent =
  | { tool_name: string; params?: Record<string, unknown>; prefill?: WizardPrefill }
  | { procedure: ProcedureStep[]; label?: string; params?: Record<string, unknown>; prefill?: WizardPrefill };

const PSEUDO_TAG = "flow";

/** Derive the entry-param property names for a flow (declared `params`, else first-step non-ref inputs). */
function entryParamNames(flow: FlowDef): string[] {
  if (flow.params) return Object.keys(flow.params.properties);
  const first = flow.steps[0];
  if (!first?.inputs) return [];
  return Object.entries(first.inputs)
    .filter(([, v]) => !(typeof v === "string" && v.startsWith("$.")))
    .map(([k]) => k);
}

/** Advertise a flow to the LLM as a single pseudo-MCP tool. */
export function flowToTool(name: string, flow: FlowDef): McpToolMeta {
  const properties = flow.params?.properties ??
    Object.fromEntries(entryParamNames(flow).map((k) => [k, { type: "string" }]));
  return {
    name,
    description: flow.description ?? `${flow.label} (guided ${flow.steps.length}-step procedure)`,
    inputSchema: {
      type: "object",
      properties,
      required: flow.params?.required ?? [],
    },
    // Tagged so consumers can tell pseudo-tools from real ones; no real HTTP endpoint.
    _meta: { method: "FLOW", path: `flow:${name}`, tags: [PSEUDO_TAG] },
  };
}

/** All registered flows as pseudo-MCP tools (feed alongside the real tool list). */
export function getFlowsAsTools(): McpToolMeta[] {
  return Object.entries(getFlows()).map(([name, flow]) => flowToTool(name, flow));
}

export function isFlowTool(tool: McpToolMeta): boolean {
  return tool._meta?.tags?.includes(PSEUDO_TAG) ?? false;
}

/** Wrap a single real tool as a one-step flow (so the form/wizard path is unified). */
function singleToolFlow(toolName: string): FlowDef {
  const meta = getMcpToolByName(toolName);
  return {
    label: meta?.description ?? toolName,
    steps: [{ id: toolName, kind: "tool", tool: toolName }],
  };
}

/** Convert an ad-hoc LLM procedure into a flow. */
function procedureToFlow(steps: ProcedureStep[], label = "Procedure"): FlowDef {
  return {
    label,
    steps: steps.map((s, i) => ({
      id: s.id ?? s.tool ?? `step${i}`,
      kind: s.kind ?? "tool",
      tool: s.tool,
      view: s.view,
      inputs: s.inputs,
      from: s.from,
      nextLabel: s.nextLabel,
      submitLabel: s.submitLabel,
    })),
  };
}

/**
 * Turn an LLM intent into a WizardState. This is the hijack decision point —
 * a flow name produces the pre-authored wizard; a single tool produces a one-step flow.
 */
export function buildWizard(intent: McpIntent): WizardState {
  if ("procedure" in intent) {
    return createWizard(procedureToFlow(intent.procedure, intent.label), intent.params ?? {}, intent.prefill ?? null);
  }
  const flow = getFlow(intent.tool_name);
  if (flow) return createWizard(flow, intent.params ?? {}, intent.prefill ?? null); // pseudo-MCP → hijack
  return createWizard(singleToolFlow(intent.tool_name), intent.params ?? {}, intent.prefill ?? null);
}

/** True when an intent name refers to a registered flow (pseudo-MCP). */
export function isFlowIntent(toolName: string): boolean {
  return getFlow(toolName) !== undefined;
}
