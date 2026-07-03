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

configureMcpCore({
  tools:  "/mcp-tools.json",
  views:  "/mcp-views.json",
  flows:  "/mcp-flows.json",
  groups: "/mcp-tool-groups.json",
  fallbackView: "GenericListToolView",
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

Shape-aware (recommended) — picks the view from the (expanded) `mcp-views.json` entry
*after* the response is known, and passes `config` through:

```tsx
import { getToolDisplay } from "@/lib/mcp-framework/react";

const { Component, config } = getToolDisplay(toolName, result);
return <Component toolName={toolName} input={input} result={result} config={config} />;
```

Shape-unaware (back-compat) — name → component only:

```tsx
import { getToolView } from "@/lib/mcp-framework/react";
const View = getToolView(toolName);
return <View toolName={toolName} input={input} result={result} />;
```

### Add a new view (zero framework code)

1. Create `src/components/mcp-views/FooToolView.tsx` with a default export:
   ```tsx
   export default function FooToolView({ result }: { result: unknown }) { /* ... */ }
   ```
2. Add to `public/mcp-views.json`: `"some_tool": { "component": "FooToolView" }`.

Done — the glob picks it up; no edits to the framework or setup.

### Run a tool / flow from an LLM intent

```ts
import { buildWizard, currentStep, advanceWith, executeTool } from "@/lib/mcp-framework/core";
import { getViewByName } from "@/lib/mcp-framework/react";

// intent comes from the LLM: { tool_name, params } or { procedure: [...] }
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

### Prefill a flow from mapped CSV/JSON data

Host apps can run a separate mapper call that receives source data plus the
relevant raw MCP schemas / flow definition, then returns a review artifact. Feed
that artifact to the wizard as `prefill`; the UI renders the same MCP form/view
with mapped values already filled in. Execution still waits for operator submit.

```ts
const intent = {
  tool_name: "create_order",
  prefill: {
    mapping: { "order.order_number": "Order No", "lines[].sku": "SKU" },
    mappedData: { /* raw mapped payload for preview/audit */ },
    steps: {
      create_order: {
        order_number: "SO-1001",
        channel_id: 3,
        order_date: "2026-06-29",
      },
      create_order_line: {
        sku: "ABC-1",
        quantity: 2,
      },
    },
    warnings: [],
    errors: [],
  },
};

let state = buildWizard(intent);
currentStep(state).inputs; // includes the mapped values
```

Prefill values are defaults. Explicit `step.inputs` in the flow are resolved
after prefill and win, so dependency refs such as
`order_id: "$.create_order.result.id"` cannot be overridden by mapper output.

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
- `getMcpToolByName(name)`, `getViewKey(toolName)`, `getViewEntry(name)`, `getFlow(name)`, `getFlows()`
- `resolveView(toolName, result)` · `matchWhen(result, when)` · `extractList` · `isEmptyResult`
- `executeTool(toolName, input)`
- `createWizard(flow, params?, prefill?)`, `currentStep(state)`, `advanceWith(state, contribution)`,
  `resolveStepInputs(step, ctx)`, `isDone(state)`
- `buildWizard(intent)`, `flowToTool(name, flow)`, `getFlowsAsTools()`, `isFlowIntent(name)`,
  `isFlowTool(tool)`
- types: `FlowDef`, `FlowStep`, `StepDescriptor`, `WizardState`, `McpIntent`, `Transport`, …

**`react/`** (adapter)
- `configureMcpReact(cfg)`
- `getToolDisplay(toolName, result)` → `{ Component, config }` (shape-aware)
- `getToolView(toolName)`, `getViewByName(name)`
- types: `ToolViewProps` (incl. `config?`), `ViewComponent`

---

## 5. Porting to another UI framework

Implement an adapter mirroring `react/`:
1. a registry mapping component **names** → your framework's components,
2. a resolver: `getViewKey(toolName)` (from core) → component,
3. render `currentStep(state)` and call `advanceWith` on submit.

`core/` — config, executor, wizard, dispatch — is reused verbatim.

---

## Tests

Pure, no-DOM tests for the core live in `__tests__/`: `wizard.test.ts` (reducer),
`dispatch.test.ts` (pseudo-MCP), `display.test.ts` (shape resolution).

```bash
npx vitest run src/lib/mcp-framework/
```
