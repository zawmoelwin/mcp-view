/**
 * Framework-agnostic types. No React/Vue — pure data + function signatures.
 */

/** A transport-neutral description of the HTTP call a tool maps to. */
export type ToolRequest = {
  /** MCP tool name; route on this to call an MCP server's tools/call instead of HTTP. */
  tool: string;
  /** The tool's declared params, unsplit (the MCP `arguments`). Undeclared inputs are dropped. */
  input: Record<string, unknown>;
  /** HTTP method from `_meta`; "" when the tool has no `_meta`. */
  method: string;
  /** `_meta.path` with params filled in; "" when the tool has no `_meta`. */
  path: string;
  query: Record<string, unknown>;
  /** Prepared tool payload, or the host auth function's replacement payload. */
  body: unknown;
  /** Host-owned header value, forwarded to the transport without interpretation. */
  headers?: unknown;
  /**
   * Same value for every retry of one submission. Send it as an `Idempotency-Key` header
   * so the backend can drop repeats (double clicks, transport retries, a second tab).
   */
  idempotencyKey?: string;
};

/** What the transport gets besides the request. */
export type TransportContext = {
  /** Aborted when the caller gives up (unmount, logout, a newer search): pass it to your HTTP client. */
  signal?: AbortSignal;
  /**
   * Runs `auth` again on a freshly built payload and returns the headers and body to resend,
   * e.g. after refreshing an expired token on a 401: `transport({ ...req, ...(await reauth()) })`.
   * Without `auth` it returns the original body.
   */
  reauth: () => Promise<Pick<ToolRequest, "headers" | "body">>;
};

/** The host app injects this so the core never imports an HTTP client. */
export type Transport = (req: ToolRequest, context: TransportContext) => Promise<unknown>;

/** Final headers and payload supplied by the host's authentication function. */
export type AuthResult = {
  header: unknown;
  payload: unknown;
};

/**
 * Called after parameter routing; the returned headers and body are sent to transport unchanged.
 * `tool` tells HTTP tools from plain MCP ones (empty `path`); sign `idempotencyKey` if your API does.
 */
export type AuthProvider = (
  payload: ToolRequest["body"],
  request: Readonly<
    Pick<ToolRequest, "tool" | "method" | "path" | "query" | "idempotencyKey"> & { signal?: AbortSignal }
  >,
) => AuthResult | Promise<AuthResult>;

/**
 * Proposed MCP param extension: which tool supplies a param's valid values.
 * The LLM reads it, calls `tool`, and builds a FormSpec. Only `tool` is required;
 * `value`/`label` are hints — the LLM picks them when omitted.
 */
export type XSource = {
  tool: string;
  /** field sent as the param */
  value?: string;
  /** field shown to the user */
  label?: string;
  /** param on `tool` used for type-ahead filtering; inferred when omitted, `false` for none */
  search?: OptionSource["search"];
  /** inputs for `tool`; "$.field" refers to another field in the same form */
  params?: Record<string, unknown>;
  /** dotted path to the rows in the response, as in OptionSource */
  list?: string;
  /** how `tool` pages, as in OptionSource; inferred when omitted, `false` for none */
  paging?: OptionSource["paging"];
  /** which of `tool`'s params to offer as filters, as in OptionSource */
  filters?: OptionSource["filters"];
};

/** One MCP tool definition (from the backend OpenAPI generator). */
export type McpToolMeta = {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<
      string,
      {
        type?: string;
        _in?: string;
        description?: string;
        enum?: unknown[];
        /** array params: the element schema */
        items?: { type?: string; enum?: unknown[] };
        "x-source"?: XSource;
        [k: string]: unknown;
      }
    >;
    required?: string[];
  };
  /** HTTP mapping from the OpenAPI generator; omit for plain MCP tools (route on ToolRequest.tool). */
  _meta?: { method: string; path: string; tags?: string[] };
  /** Standard MCP tool annotations; `readOnlyHint` marks a tool safe to call without user action. */
  annotations?: { readOnlyHint?: boolean; [k: string]: unknown };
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

// ── Forms (built by the LLM, rendered by the adapter) ─────────────────────

export type FormOption = { value: unknown; label: string };

/** Fetch a field's options from a tool at render time (long or dependent lists). */
export type OptionSource = {
  tool: string;
  /** dotted path to the rows in the response, e.g. "data.customers"; default: the
   *  response itself, or its items/data/results/rows */
  list?: string;
  /** row field sent as the value (dotted paths allowed, e.g. "customer.id") */
  value: string;
  /** row field shown to the user, or a template like "{sku} · {customer.name}" */
  label: string;
  /** param on `tool` that filters by the search text; inferred from q/query/search…
   *  when the form resolves the source, `false` for none */
  search?: string | false;
  /** inputs for `tool`; "$.field" refers to another field in the same form */
  params?: Record<string, unknown>;
  /** how `tool` pages; inferred from page/offset + limit/per_page params when the form
   *  resolves the source, `false` if it returns everything at once */
  paging?: false | {
    /** param carrying the page number (style "page", 1-based) or row offset (style "offset") */
    param: string;
    style?: "page" | "offset";
    /** param carrying the page size, and the size to request */
    sizeParam?: string;
    size?: number;
  };
  /**
   * Params of `tool` the picker offers as filters (status, date range…), by name.
   * Default: every param `tool` declares except `search`, paging and `params`, and
   * object params. `false`: none.
   */
  filters?: string[] | false;
};

export type FormFieldSpec = {
  /** the tool param this field fills */
  name: string;
  label?: string;
  /** date: "YYYY-MM-DD"; datetime: an ISO timestamp (from `format: "date"` / `"date-time"`) */
  type: "text" | "number" | "integer" | "boolean" | "date" | "datetime" | "select" | "multiselect" | "json";
  required?: boolean;
  description?: string;
  default?: unknown;
  /** select/multiselect: choices the LLM already fetched */
  options?: FormOption[];
  /** select/multiselect: fetch choices instead (use for long or dependent lists) */
  source?: OptionSource;
  /** Limits copied from the param's JSON Schema; checked before submit (validateValues). */
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  /** A JSON Schema regex: unanchored, like the schema's, so "^…$" if the whole value must match. */
  pattern?: string;
};

/**
 * Props a host field component gets. Register one per field type in the adapter's
 * `fields` config, e.g. your design system's combobox for "multiselect".
 */
export type FieldComponentProps = {
  field: FormFieldSpec;
  value: unknown;
  /** the whole form's values, for fields whose source depends on others */
  values: Record<string, unknown>;
  onChange: (value: unknown) => void;
  /** fields this one's source reads that are still empty: ask for them before loading */
  missing: string[];
  /** the source tool filters by search text; inline options can always be filtered locally */
  canSearch: boolean;
  /** the source tool pages: ask for more while `hasMore` */
  canPage: boolean;
  /** the source tool requires its search param: call `load` only once the user has typed */
  searchRequired: boolean;
  /** filters the source tool accepts (see sourceFilters); pass their values to `load` */
  filters: FormFieldSpec[];
  /** fields with a source: fetch one page of options (only from read-only tools) */
  load?: (opts?: {
    search?: string;
    page?: number;
    filters?: Record<string, unknown>;
    signal?: AbortSignal;
  }) => Promise<{ options: FormOption[]; hasMore: boolean }>;
};

/** A form the LLM builds for one tool call, after reading x-source data. */
export type FormSpec = {
  tool: string;
  label?: string;
  submitLabel?: string;
  fields: FormFieldSpec[];
};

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
  /** form steps: the LLM-built form to render for `tool`. */
  form?: FormSpec;
  /**
   * select steps: how each row reads, a template like "{carrier} · {price} EUR" or one
   * field's path. Without it, the first of label, name, title, …, sku, id.
   */
  label?: string;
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

/** Per-step accumulated data. */
export type WizardContext = Record<
  string,
  { input?: Record<string, unknown>; result?: unknown; selection?: unknown }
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
  /** select steps: each row of `selectFrom` as text, from the step's `label` template. */
  selectLabels?: string[];
  selectMode?: "single" | "multi";
  /** resolved inputs (refs + auto-carry) to prefill a form / feed an autoRun. */
  inputs: Record<string, unknown>;
  /**
   * Run without a click and show the result's view. Only true for read-only tools with
   * every required input, so it can't repeat a write. When false, render `form`.
   */
  autoRun: boolean;
  /** false when the step's tool can change data: confirm before running it. */
  readOnly: boolean;
  /**
   * Tool and form steps that don't auto-run: the form to show (render with the adapter's
   * ToolForm, prefilled with `inputs`). The step's own form, else built from the tool's
   * schema; fields in dependency order, fields wired to earlier steps left out.
   */
  form?: FormSpec;
  /** The whole "submit vs next": terminal=true on the last step. */
  action: { label: string; terminal: boolean };
  /** Show a Back button: goBack(state) returns to the previous step the user answered. */
  canGoBack: boolean;
  /** After going back: what the user gave this step before, to prefill the form / selection. */
  previous?: { input?: Record<string, unknown>; selection?: unknown };
};

export type CoreConfig = {
  /** URL of mcp-tools.json, or the tool list itself (no fetch; e.g. mobile/server). */
  tools: string | McpToolMeta[];
  /** URL of mcp-views.json, or the views map itself. */
  views: string | Record<string, ViewEntry>;
  /** URL of mcp-flows.json, or the flows map itself. */
  flows: string | Record<string, FlowDef>;
  /** @deprecated Never read; accepted so existing setup code still compiles. */
  groups?: string;
  /** @deprecated Only used by the deprecated getViewKey()/getToolView(). */
  fallbackView: string;
  /** Leading prefix stripped from every tool `_meta.path` before the transport sees it,
   *  e.g. "/api/v1" when your HTTP client already adds it. "" (default) = paths as-is. */
  stripPathPrefix: string;
  /**
   * true when a decision model (e.g. JEV) picks tools: results are shown on the client
   * only and never sent back into the chat history. false (default) = LLM mode, where
   * results go back so the model can analyse or chart them. Read via resultForModel().
   */
  keepResultsLocal: boolean;
  /**
   * Tools a model-built procedure may run before its last step even though they write,
   * e.g. ["create_refund_reason"] so a user can add a missing reason mid-refund. Every
   * other write must be the last step. Host-set on purpose: if the procedure could
   * allow this itself, an injected prompt could slip a write into the middle.
   */
  allowMidFlowWrites: string[];
  /**
   * Only `x-source` links params to the tools that supply them (default false). When
   * false, an id-like param without one (`customer_id`) is also matched by name to a
   * read-only list tool (`list_customers`, `GET /customers`). See dependencyGraph().
   */
  strictSources: boolean;
  /** Optional per-call authentication that returns final headers and body. */
  auth?: AuthProvider;
  transport: Transport;
};
