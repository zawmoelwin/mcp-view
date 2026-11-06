# MCP Tool → View Framework

A plug-and-play layer that turns **MCP tools** into rendered UI and composes them into
**wizards** — driven entirely by JSON config. The LLM picks a tool (or a flow); the
framework loads the right view, runs the call, and renders the result.

- **Agnostic core** (`core/`) — pure TypeScript, zero React/Vue. Config, tool execution,
  view-key resolution, and the wizard state machine.
- **UI adapter** (`react/`) — the only framework-specific layer. Maps component names to
  React components and renders. (Swap in a `vue/` adapter with the same surface; `core/`
  is untouched.)

```
core/       types · config · executor · wizard · dispatch · display   (pure)
react/      registry · resolver · types                               (rendering only)
__tests__/  wizard · dispatch · display                               (no-DOM unit tests)
```

### Why this exists

This repo works around a gap in the MCP tool format. A tool's `inputSchema` lists its
params and their types, but not how a param relates to *other* tools. For example,
`get_order` needs a `customer_id`, but nothing in its schema says that the value comes from
`get_customers`, or that a user would pick a customer by name and the UI should send that
customer's `id`. Without that link, a client can only show a bare "customer_id" text box,
so the relationships have to be written by hand here as flows (`mcp-flows.json`).

If MCP tool schemas could say where a param's value comes from (for example,
`customer_id` ← `get_customers[].id`, shown by `name`), a client could generate that
lookup field automatically, even for a single-step form. That would cover roughly 80% of
what this repo is used for. Multi-step flows would only be needed for genuinely
multi-step procedures.

### Proposed extension: `x-source` on tool params

A single optional keyword on each param in `inputSchema` says which tool supplies its
valid values. The LLM reads it, calls that tool, and builds the form (see "Generate a
single-step form" below):

```jsonc
{
  "name": "get_order",
  "inputSchema": {
    "type": "object",
    "properties": {
      "customer_id": {
        "type": "integer",
        "_in": "query",
        // Only `tool` is required; the LLM picks the value and label fields.
        "x-source": { "tool": "list_customers", "search": "q" }
      },
      "line_id": {
        "type": "integer",
        "x-source": {
          "tool": "get_order_lines",
          "label": "sku",             // optional hint for the LLM
          // depends on another param in the same form → cascading dropdowns
          "params": { "order_id": "$.order_id" }
        }
      }
    }
  }
}
```

| Field | Required | Meaning |
|-------|----------|---------|
| `tool` | yes | Tool that returns the valid values |
| `value` | no (hint; the LLM decides) | Field sent as the param |
| `label` | no (hint; the LLM decides) | Field shown to the user |
| `search` | no | Param on `tool` used for type-ahead filtering |
| `params` | no | Inputs for `tool`, e.g. `$.order_id` from the same form |

With this, the LLM can turn `get_order` into a single-step form where `customer_id` is a
searchable select showing customer names and sending their `id`. No flow needs to be
written for it.

- **Easy to ignore:** JSON Schema validators skip unknown keywords, so other MCP clients
  and servers are unaffected.
- **Same place as `_in`:** the generator already writes `_in` on each param.
- **Helps the LLM too:** the model sees which tool to call first instead of guessing an ID.
- **Where the data comes from:** OpenAPI 3 Links, if the backend spec declares them, or
  per-param annotations in the backend (e.g. Pydantic
  `Field(json_schema_extra={"x-source": {...}})`), which `generate_mcp_tools.py` copies
  through.

---

## 1. The three JSON files

All live in `public/` and are loaded at runtime by their registered URL.

### `mcp-tools.json` — what's callable (generated, do not hand-edit)

Produced from the backend OpenAPI schema (`backend/scripts/generate_mcp_tools.py`).

```jsonc
{
  "schema_version": "1.0",
  "tools": [
    {
      "name": "get_order",
      "description": "GET /api/v1/orders/{order_id} — Get Order",
      "inputSchema": {
        "type": "object",
        "properties": { "order_id": { "type": "integer", "_in": "path" } },
        "required": ["order_id"]
      },
      "_meta": { "method": "GET", "path": "/api/v1/orders/{order_id}" }
    }
  ]
}
```

`_in` (`path` | `query` | `body`) tells the executor where each param goes. `_meta`
drives the actual HTTP call.

### `mcp-views.json` — which view renders a tool's result

Maps a **tool name → a display spec**. An entry can be a fixed component, a generic
`display` kind + `config`, or a set of `rules` chosen by the **response shape** (evaluated
*after* the tool returns). A special `_default` entry is the registry-wide fallback, so you
don't have to register every tool.

```jsonc
{
  "schema_version": "3.0",
  "views": {
    // 1. explicit custom component (resolved from your view folder by name)
    "get_order": { "component": "OrderDetailToolView" },

    // 2. a generic display kind + config (you register the component for "stat-cards")
    "list_orders_summary": { "display": "stat-cards", "config": { "label": "status", "value": "count" } },

    // 3. choose by the returned shape
    "search_anything": {
      "rules": [
        { "when": "empty",  "display": "empty" },
        { "when": "array",  "display": "card-grid" },
        { "when": "object", "display": "detail" }
      ],
      "default": { "display": "raw" }
    },

    // 4. fallback for every unregistered tool
    "_default": {
      "rules": [{ "when": "array", "display": "card-grid" }],
      "default": { "display": "raw" }
    }
  }
}
```

**`component` vs `display`** — both are just **names the UI adapter resolves to a component**
(`component` = your bespoke domain view; `display` = a reusable generic kind). The framework
ships **no** view/display components — you register them (drop files in the view folder, or
pass an overrides map). Unresolved names fall back to a built-in raw-JSON renderer.

**`when` shape DSL** (rules are evaluated top-down; put the most specific first):

| `when` | matches |
|--------|---------|
| `array` | a bare array, or an object wrapping a list under `items`/`data`/`results`/`rows` |
| `object` | a single entity object (not a list wrapper) |
| `empty` | `null`, `""`, `[]`, `{}`, or an empty wrapped list |
| `primitive` | string / number / boolean |
| `has:a,b` | a non-array object containing all named keys |

**Resolution order:** explicit `component` → explicit `display` → first matching `rule` →
`default` → `_default` entry → raw-JSON.

### `mcp-flows.json` — compose tools into a wizard (pseudo-MCP)

A flow is an ordered list of steps. It's advertised to the LLM as a **single pseudo-MCP
tool**; when "called", the framework hijacks the UI and runs the wizard.

```jsonc
{
  "flows": {
    "update_order_carrier": {
      "label": "Update Order Carrier",
      "icon": "Truck",
      "group": "daily_operations",
      "description": "Look up an order, pick a line, quote carriers, apply.",
      "params": {                                   // entry params the LLM/user supply
        "properties": { "order_id": { "type": "integer" } },
        "required": ["order_id"]
      },
      "steps": [
        { "id": "order", "kind": "tool", "tool": "get_order",
          "inputs": { "order_id": "$.params.input.order_id" },
          "view": "OrderDetailToolView", "nextLabel": "Select line" },

        { "id": "line", "kind": "select", "from": "$.order.result.lines",
          "selectMode": "single", "nextLabel": "Find carriers" },

        { "id": "quote", "kind": "tool", "tool": "create_orders_rate-quote",
          "inputs": { "warehouse_id": "$.order.result.warehouse_id",
                      "ship_to":      "$.order.result.ship_to",
                      "lines":        "$.line.selection" },
          "autoRun": true, "view": "RateQuoteView", "nextLabel": "Pick carrier" },

        { "id": "carrier", "kind": "select", "from": "$.quote.result.rates",
          "selectMode": "single", "nextLabel": "Apply" },

        { "id": "apply", "kind": "tool", "tool": "update_orders_carrier",
          "inputs": { "order_id": "$.order.result.id", "carrier": "$.carrier.selection" },
          "view": "OrderDetailToolView", "submitLabel": "Update Carrier" }
      ]
    }
  }
}
```

**Step kinds**

| kind     | what it does                                        |
|----------|-----------------------------------------------------|
| `tool`   | runs an MCP tool, renders the result via `view`     |
| `select` | user picks from a prior result array (`from`) → `selection` |
| `form`   | collects/edits inputs (schema-derived from the tool)|

**Reference syntax** — wire data between steps:
`$.<stepId>.(input | result | selection).<field>` · `$.params.input.<field>` for the flow's
entry params. Anything not a `$.`-ref is a literal. Inputs not explicitly mapped are
**auto-carried by name** from the entry params.

**Submit → Next** is automatic: the **last** step's button is `submitLabel` (default
"Submit"); every earlier step is `nextLabel` (default "Next"). A single tool is just a
one-step flow → "Submit". No UI branching.

---

## 2. Setup (register once, on import)

The host app wires the JSON locations + a transport (core) and the view folder (React).
See `src/lib/toolRegistry.tsx`:

```ts
import { apiRequest } from "@/api/http";
import { configureMcpCore, type ToolRequest } from "@/lib/mcp-framework/core";
import { configureMcpReact } from "@/lib/mcp-framework/react";

// Returns a promise that resolves once the JSON files are loaded. executeTool() waits
// on its own; await this before rendering if views/flows must be there on first paint.
configureMcpCore({
  tools:  "/mcp-tools.json",
  views:  "/mcp-views.json",
  flows:  "/mcp-flows.json",
  // Optional: strip this leading prefix from tool paths (our apiRequest already adds it).
  stripPathPrefix: "/api/v1",
  // The core has no HTTP client — the app injects one:
  transport: ({ method, path, query, body }: ToolRequest) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v != null) sp.set(k, String(v));
    const url = `${path}${sp.toString() ? `?${sp}` : ""}`;
    return apiRequest(url, { method, ...(body ? { body } : {}) });
  },
});

configureMcpReact({
  // Register the view folder (the glob path must be a string literal):
  viewModules: import.meta.glob("../components/mcp-views/*.tsx", { eager: true }),
  // components: { CustomFooView },   // explicit overrides win over the glob
});
```

---

## 3. Common tasks

### Render a tool's result

Picks the view from the (expanded) `mcp-views.json` entry
*after* the response is known, and passes `config` through:

```tsx
import { getToolDisplay } from "@/lib/mcp-framework/react";

const { Component, config } = getToolDisplay(toolName, result);
return <Component toolName={toolName} input={input} result={result} config={config} />;
```

### Add a new view (zero framework code)

1. Create `src/components/mcp-views/FooToolView.tsx` with a default export:
   ```tsx
   export default function FooToolView({ result }: { result: unknown }) { /* ... */ }
   ```
2. Add to `public/mcp-views.json`: `"some_tool": { "component": "FooToolView" }`.

Done — the glob picks it up; no edits to the framework or setup.

### Generate a single-step form (`x-source`)

The LLM builds the form; `ToolForm` only draws it. For each param, the LLM reads the type
and any `x-source`, calls the source tool, and decides the field: an array of IDs becomes
a `multiselect`, an enum a `select`, and so on, with human-readable labels. It sends the
result as a `form` intent:

```jsonc
{
  "form": {
    "tool": "update_orders_carrier",
    "submitLabel": "Apply",
    "fields": [
      // Short list: the LLM already fetched it, so options are inline.
      { "name": "line_ids", "label": "Order lines", "type": "multiselect", "required": true,
        "options": [{ "value": 11, "label": "SKU-1 · Blue shirt" }, { "value": 12, "label": "SKU-2 · Cap" }],
        "default": [11] },
      // Long list: the UI fetches pages itself as the user searches and scrolls.
      { "name": "customer_id", "label": "Customer", "type": "select",
        "source": { "tool": "list_customers", "value": "id", "label": "{name} ({city})", "search": "q",
                    "paging": { "param": "page", "sizeParam": "limit", "size": 50 } } },
      { "name": "note", "type": "text" }
    ]
  }
}
```

| Field `type` | Renders as |
|--------------|-----------|
| `select`, `multiselect` | Searchable dropdown with "Load more" pagination; multiselect shows chosen items as removable chips |
| `text`, `number`, `integer`, `boolean` | Plain input / checkbox |
| `json` | Editable JSON text box (for object params the LLM filled in) |

**Inline `options` vs `source`:** inline options are searched and paged in the browser.
Use `source` when the list is too long to inline or depends on another field: the UI calls
the tool with the search text and page, and re-fetches when a `$.field` in `params`
changes (clearing the stale choice). `label` is a row field or a template like
`"{sku} · {name}"`. `paging.style` is `"page"` (1-based, default) or `"offset"` (needs
`size`).

```tsx
import { buildWizard, currentStep, executeTool } from "@/lib/mcp-framework/core";
import { ToolForm } from "@/lib/mcp-framework/react";

const step = currentStep(buildWizard(intent));   // intent = { form: {...}, params? }
<ToolForm
  spec={step.form!}
  initial={step.inputs}                            // optional prefill over field defaults
  onSubmit={async (values) => setResult(await executeTool(step.toolName!, values))}
/>
```

For other UI frameworks, the logic lives in core: `loadOptions(source, values, { search, page })`,
`dependsOn(field)` and `missingDeps(field, values)`.

### Run a tool / flow from an LLM intent

```ts
import { buildWizard, currentStep, advanceWith, executeTool } from "@/lib/mcp-framework/core";
import { getViewByName } from "@/lib/mcp-framework/react";

// intent comes from the LLM: { tool_name, params }, { procedure: [...] } or { form: {...} }
let state = buildWizard(intent);             // flow → wizard · single tool → one-step flow

const step = currentStep(state);             // { kind, toolName, viewKey, inputs, action, selectFrom }
// render: form (tool/form) or dropdown (select); button label = step.action.label

// on submit:
if (step.kind === "select") {
  state = advanceWith(state, { selection: picked });
} else {
  const result = await executeTool(step.toolName!, { ...step.inputs, ...formValues });
  state = advanceWith(state, { input: { ...step.inputs, ...formValues }, result });
}
// state.status === "done" when the last step completes
```

### Advertise flows to the LLM (pseudo-MCP)

```ts
import { getFlowsAsTools } from "@/lib/mcp-framework/core";

// feed [...realTools, ...getFlowsAsTools()] to the model.
// Each flow appears as one tool (name + description + entry params); the LLM "calls" it
// like any tool, and buildWizard() hijacks it into the multi-step UI.
```

---

## 4. Public API

**`core/`** (agnostic)
- `configureMcpCore(cfg)`, `getCoreConfig()`
- `loadMcpTools()`, `loadMcpViews()`, `loadMcpFlows()`
- `getMcpToolByName(name)`, `getViewEntry(name)`, `getFlow(name)`, `getFlows()`
- `resolveView(toolName, result)` · `matchWhen(result, when)` · `extractList` · `isEmptyResult`
- `executeTool(toolName, input)`
- `loadOptions(source, values, { search, page })`, `dependsOn(field)`, `missingDeps(field, values)` (forms)
- `createWizard(flow, params?)`, `currentStep(state)`, `advanceWith(state, contribution)`,
  `resolveStepInputs(step, ctx)`, `isDone(state)`
- `buildWizard(intent)`, `flowToTool(name, flow)`, `getFlowsAsTools()`,
  `isFlowTool(tool)`
- types: `FlowDef`, `FlowStep`, `StepDescriptor`, `WizardState`, `McpIntent`, `Transport`, …

Deprecated, kept for compatibility: `getViewKey(toolName)`, `isFlowIntent(name)`, and the
`groups` / `fallbackView` config options. Prefer `resolveView` / `getFlow`.

**`react/`** (adapter)
- `configureMcpReact(cfg)`
- `getToolDisplay(toolName, result)` → `{ Component, config }` (shape-aware)
- `<ToolForm spec initial? submitLabel? onSubmit />` — renders an LLM-built `FormSpec`
- `getViewByName(name)` · `getToolView(toolName)` (deprecated — use `getToolDisplay`)
- types: `ToolViewProps` (incl. `config?`), `ViewComponent`

---

## 5. Porting to another UI framework

Implement an adapter mirroring `react/`:
1. a registry mapping component **names** → your framework's components,
2. a resolver: `resolveView(toolName, result)` (from core) → name → component
   (`createRegistry()` in `core/registry.ts` does the name → component part),
3. render `currentStep(state)` and call `advanceWith` on submit.

`core/` — config, executor, wizard, dispatch — is reused verbatim.

---

## Tests

Pure, no-DOM tests for the core live in `__tests__/`: `wizard.test.ts` (reducer),
`dispatch.test.ts` (pseudo-MCP), `display.test.ts` (shape resolution).

```bash
npx vitest run src/lib/mcp-framework/
```
