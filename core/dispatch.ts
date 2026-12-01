/**
 * Dispatch — the "pseudo-MCP hijack" keystone, framework-agnostic.
 *
 * Flows are advertised to the LLM as ordinary single tools (flowToTool). The LLM
 * picks a tool and emits an intent; buildWizard() decides what that call really is
 * and returns a WizardState for the reducer to run:
 *
 *   - name is a flow            → hijack: run the pre-authored multi-step procedure
 *   - intent carries a procedure → run that ad-hoc procedure (writes only in the last
 *                                  step, unless the host allows the tool mid-flow)
 *   - intent carries a form      → one-step flow rendering that LLM-built form
 *   - name is a single tool      → one-step flow (runs a complete read, else a form)
 *
 * All four entry shapes collapse to a WizardState; the UI never special-cases them.
 */
import { allowsMidFlowWrite, getFlow, getFlows, getMcpToolByName, isReadOnlyTool } from "./config";
import { createWizard, stepTools } from "./wizard";
import type { FlowDef, FlowStep, FormSpec, McpToolMeta, WizardState } from "./types";

/** An ad-hoc procedure step proposed by the LLM (option 2). */
export type ProcedureStep = {
  id?: string;
  tool: string;
  view?: string;
  inputs?: Record<string, unknown>;
  kind?: FlowStep["kind"];
  from?: string;
  /** select steps: how each row reads, e.g. "{sku} × {qty}" */
  label?: string;
  nextLabel?: string;
  submitLabel?: string;
  form?: FormSpec;
};

export type McpIntent =
  | { tool_name: string; params?: Record<string, unknown> }
  | { procedure: ProcedureStep[]; label?: string; params?: Record<string, unknown> }
  | { form: FormSpec; params?: Record<string, unknown> };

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
    // A complete read runs straight to its view; a write or a missing param shows a form.
    // "params" keys the entry params in the wizard context, so a tool with that name needs another id.
    steps: [{ id: toolName === "params" ? "tool" : toolName, kind: "tool", tool: toolName, autoRun: true }],
  };
}

/** Convert an ad-hoc LLM procedure into a flow. */
function procedureToFlow(steps: ProcedureStep[], label = "Procedure"): FlowDef {
  // Reserve explicit ids up front so generated ids cannot steal them from later steps.
  const used = new Set(["params", ...steps.flatMap((step) => step.id === undefined ? [] : [step.id])]);
  return {
    label,
    steps: steps.map((s, i) => {
      let id = s.id ?? s.tool;
      if (s.id === undefined) {
        let suffix = i;
        while (used.has(id)) id = `${s.tool}_${suffix++}`;
      }
      used.add(id);
      return {
        id,
        kind: s.kind ?? "tool",
        tool: s.tool,
        // Like a single tool: a complete read shows its view, anything else its form.
        autoRun: (s.kind ?? "tool") === "tool",
        view: s.view,
        inputs: s.inputs,
        from: s.from,
        label: s.label,
        nextLabel: s.nextLabel,
        submitLabel: s.submitLabel,
        form: s.form,
      };
    }),
  };
}

/**
 * Turn an LLM intent into a WizardState. This is the hijack decision point —
 * a flow name produces the pre-authored wizard; a single tool produces a one-step flow.
 */
export function buildWizard(intent: McpIntent): WizardState {
  if ("form" in intent) {
    const { form } = intent;
    // Not "params": that id keys the entry params in the wizard context.
    const step: FlowStep = { id: form.tool === "params" ? "form" : form.tool, kind: "form", tool: form.tool, form, submitLabel: form.submitLabel };
    return createWizard({ label: form.label ?? form.tool, steps: [step] }, intent.params ?? {});
  }
  if ("procedure" in intent) {
    const flow = procedureToFlow(intent.procedure, intent.label);
    // Model procedures read first and write last: earlier steps gather data and the
    // user's input, the final (confirmed) step changes data. Writes needed mid-flow,
    // like adding a missing refund reason, must be allowed by the host config.
    flow.steps.slice(0, -1).forEach((step) => {
      for (const tool of stepTools(step)) {
        if (isReadOnlyTool(getMcpToolByName(tool)) || allowsMidFlowWrite(tool)) continue;
        throw new Error(
          `Procedure step "${step.id}" runs ${tool}, which can change data; only the last step ` +
            "may write unless the tool is listed in allowMidFlowWrites",
        );
      }
    });
    return createWizard(flow, intent.params ?? {});
  }
  const flow = getFlow(intent.tool_name);
  if (flow) return createWizard(flow, intent.params ?? {}); // pseudo-MCP → hijack
  return createWizard(singleToolFlow(intent.tool_name), intent.params ?? {});
}

/** @deprecated Use `getFlow(toolName) !== undefined`. */
export function isFlowIntent(toolName: string): boolean {
  return getFlow(toolName) !== undefined;
}
