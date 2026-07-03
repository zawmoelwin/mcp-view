/**
 * Framework-agnostic types. No React/Vue — pure data + function signatures.
 */

/** A transport-neutral description of the HTTP call a tool maps to. */
export type ToolRequest = {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body: Record<string, unknown> | null;
};

/** The host app injects this so the core never imports an HTTP client. */
export type Transport = (req: ToolRequest) => Promise<unknown>;

/** One MCP tool definition (from the backend OpenAPI generator). */
export type McpToolMeta = {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<string, { type?: string; _in?: string; [k: string]: unknown }>;
    required?: string[];
  };
  _meta: { method: string; path: string; tags?: string[] };
};

/**
 * mcp-views.json display spec — which view renders a tool's response.
 *
 *  - `component`: an explicit custom view's NAME (resolved by the UI adapter).
 *  - `display`:   a generic display-kind NAME (resolved the same way; you register
 *                 the actual component for it in your adapter — the framework ships none).
 *  - `config`:    arbitrary options passed through to the view (e.g. field mappings).
 */
export type ViewSpec = {
  component?: string;
  display?: string;
  config?: Record<string, unknown>;
};

/**
 * A conditional spec chosen by the response shape, evaluated AFTER the tool returns.
 * `when` is a tiny shape DSL: "array" | "object" | "empty" | "primitive" | "has:a,b".
 */
export type ViewRule = ViewSpec & { when: string };

/**
 * mcp-views.json entry for a tool. Either a flat spec, or an ordered list of
 * shape `rules` with a `default`. Use the special key "_default" for the
 * registry-wide fallback applied to unregistered tools.
 */
export type ViewEntry = ViewSpec & {
  rules?: ViewRule[];
  default?: ViewSpec;
};

/** The flat spec resolveView() settles on for a given (tool, result). */
export type ResolvedView = ViewSpec;

// ── Flows / wizard ─────────────────────────────────────────────────────────

export type StepKind = "tool" | "select" | "form";

export type FlowStep = {
  id: string;
  kind: StepKind;
  /** tool/form steps: which MCP tool to run / derive a form from. */
  tool?: string;
  /** view component name used to render this step's result. */
  view?: string;
  /** explicit input mapping; values may be "$.step.field" refs or literals. */
  inputs?: Record<string, unknown>;
  /** select steps: ref to the array the user picks from, e.g. "$.order.result.lines". */
  from?: string;
  selectMode?: "single" | "multi";
  /** tool steps: run immediately from resolved inputs without showing a form. */
  autoRun?: boolean;
  /** button label override for non-final / final steps. */
  nextLabel?: string;
  submitLabel?: string;
};

export type FlowDef = {
  label: string;
  icon?: string;
  group?: string;
  /** Shown to the LLM when this flow is advertised as a pseudo-MCP tool. */
  description?: string;
  /**
   * Entry params the caller/LLM supplies up front (the pseudo-tool's input schema).
   * If omitted, derived from the first step's non-ref inputs.
   */
  params?: {
    properties: Record<string, { type?: string; description?: string }>;
    required?: string[];
  };
  steps: FlowStep[];
};

/**
 * A pre-execution mapping artifact produced by a host app or LLM mapper.
 *
 * Use this when source data (CSV/JSON/etc.) has been mapped to a tool or flow
 * and the UI should render a prefilled wizard for operator review before any
 * mutation runs. The flow still owns order/dependency wiring; step.inputs refs
 * override these prefill values.
 */
export type WizardPrefill = {
  /** Extra entry params to merge with the caller's explicit params. */
  params?: Record<string, unknown>;
  /** Inputs keyed by flow step id. */
  steps?: Record<string, Record<string, unknown>>;
  /** Inputs keyed by raw tool name, useful for one-step tools or reused tools. */
  tools?: Record<string, Record<string, unknown>>;
  /** Optional raw mapped payload for host-app preview/audit UI. */
  mappedData?: unknown;
  /** Optional source-field to target-field mapping for review UI. */
  mapping?: unknown;
  warnings?: string[];
  errors?: string[];
};

/** Per-step accumulated data. */
export type WizardContext = Record<
  string,
  {
    input?: Record<string, unknown>;
    result?: unknown;
    selection?: unknown;
    prefill?: WizardPrefill;
  }
>;

export type WizardState = {
  flow: FlowDef;
  stepIndex: number;
  context: WizardContext;
  status: "active" | "done";
};

/** What the UI contributes back when a step is submitted. */
export type StepContribution = {
  input?: Record<string, unknown>;
  result?: unknown;
  selection?: unknown;
};

/** Everything a UI needs to render the current step — no framework types. */
export type StepDescriptor = {
  stepId: string;
  kind: StepKind;
  toolName?: string;
  viewKey?: string;
  /** select steps: the resolved array to choose from. */
  selectFrom?: unknown[];
  selectMode?: "single" | "multi";
  /** resolved inputs (refs + auto-carry) to prefill a form / feed an autoRun. */
  inputs: Record<string, unknown>;
  /** input values that came specifically from WizardPrefill and should be reviewable. */
  prefillInputs: Record<string, unknown>;
  /** input keys explicitly owned by the flow step; host UIs should not treat these as mapper-editable. */
  wiredInputKeys: string[];
  /** true when at least one input came from WizardPrefill. */
  hasPrefill: boolean;
  autoRun: boolean;
  /** The whole "submit vs next": terminal=true on the last step. */
  action: { label: string; terminal: boolean };
};

export type CoreConfig = {
  tools: string;
  views: string;
  flows: string;
  groups: string;
  fallbackView: string;
  transport: Transport;
};
