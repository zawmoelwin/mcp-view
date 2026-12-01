# MCP Tool → View Framework

A plug-and-play layer that turns **MCP tools** into rendered UI and composes them into
**wizards** — driven entirely by JSON config. The LLM picks a tool (or a flow); the
framework loads the right view, runs the call, and renders the result.

- **Agnostic core** (`core/`) — pure TypeScript, zero React/Vue. Config, tool execution,
  view-key resolution, and the wizard state machine.
- **UI adapters** (`react/`, `vue/`) — the only framework-specific layer. Each maps component
  names to its framework's components and ships the same `ToolForm` and `WizardRunner`;
  both reuse `core/`.

```
core/       types · config · executor · wizard · dispatch · display   (pure)
react/      registry · resolver · types · form                         (rendering only)
react/form/ inputs · option-picker                                    (form controls)
__tests__/  core unit tests · React form DOM tests
examples/   a React app and a Vue app over one fake backend, with an optional Claude chat
```

To see it running: `cd examples && npm install && npm run dev:react` (or `dev:vue`), then
read [examples/README.md](examples/README.md).

### Why this exists

This project brings together two ideas: **chat-first applications** and **relationships
between tool inputs** that help users supply the right data.

#### Chat-first applications: describe the task, get the functionality

Users should be able to say what they want to do and have the application bring the
relevant functionality into the conversation. They should not need to browse menus,
search through pages, or know which screen contains a feature.

For example, a user says, “Change the carrier for order 123.” The assistant opens the
relevant workflow in chat: show the order, let the user choose its lines, retrieve
carrier options, and present the final action for confirmation. Forms, selections,
and result views appear as the task needs them. The user stays in the conversation
while the application guides them through the operation.

This framework supports that interaction by turning tool intents into views and
composing tool calls, forms, and selections into wizards. The host application supplies
the chat interface and LLM integration; this package supplies the tool-to-UI layer.

#### Related inputs: help users choose valid values

Once the right functionality is available, the application also needs to collect
inputs that match the backend's relationships: a customer, that customer's order,
and lines belonging to that order. Types alone do not describe those relationships.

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
  `Field(json_schema_extra={"x-source": {...}})`), which the tool generator can copy
  through.

### Proposal: standardize tool-backed fields for in-chat forms

We recommend that OpenAI champion a shared MCP convention for declaring where tool
inputs get their choices, working with the MCP community and other client developers.
MCP is a shared open standard; OpenAI could help define the convention and adopt it in
ChatGPT so backend developers can describe a relationship once and reuse it across
compatible chat clients.

OpenAI already documents [MCP Apps UI support in ChatGPT](https://developers.openai.com/plugins/build/chatgpt-ui)
and [extended forms](https://developers.openai.com/plugins/build/extensions). MCP Apps
connects tools to UI resources rendered in the conversation, while extended forms
collect structured input. This proposal adds declarative relationships between tool
inputs and lookup tools, allowing a client to generate common forms from that metadata.

The proposed standard should define:

- **Choice sources:** the lookup tool, the row field containing the submitted value,
  and the fields used for human-readable labels.
- **Dependencies:** how a lookup consumes another form field, when choices reload,
  and how downstream selections are cleared after a parent changes.
- **Search and pagination:** how clients request filtered pages and know when the
  list ends, including a common contract for page, offset, or cursor pagination.
- **Client behavior:** optional capability negotiation, preserving schema types and
  required fields, and graceful fallback when a client cannot render these fields.

For example, a user could ask “Update the carrier for this order” and receive an
in-chat form with the order's lines, searchable carrier choices, and a confirmation
button. The client would fetch the choices and send their IDs to the existing update
tool. Developers would supply the schema relationships and business rules; a generic
client could handle the common form controls without a separate custom widget for
each tool. The server would still authorize and validate the final operation.

The `x-source` examples here provide a starting point for that discussion. The final
keyword and placement should follow MCP's extension process, with tests showing the
same schema working in OpenAI and another compatible client. Cursor support and
capability negotiation above are proposed additions; this package currently supports
page/offset sources in its own `FormSpec` and does not make ChatGPT interpret `x-source`
automatically.

### Suggested backend implementation

Start with one lookup, such as choosing a customer for an order, and carry its metadata
from the backend schema into the generated tool definition. The backend and generator
are part of the host application; this package supplies the client-side execution and UI.
`x-source` is a proposed convention for this integration, not a standard MCP keyword.

**1. Declare relationships beside the backend parameter.** Add `x-source` to the
parameter's schema in OpenAPI, or to the request-body property for a body field. Keep
normal types, constraints, and required flags alongside it. For an array of IDs, put
`x-source` on the array property and keep the ID type under `items`.

```json
{
  "customer_id": {
    "type": "integer",
    "x-source": {
      "tool": "list_customers",
      "value": "id",
      "label": "name",
      "search": "q",
      "paging": { "param": "page", "sizeParam": "limit", "size": 50 }
    }
  },
  "line_ids": {
    "type": "array",
    "items": { "type": "integer" },
    "x-source": {
      "tool": "get_order_lines",
      "value": "id",
      "label": "sku",
      "params": { "order_id": "$.order_id" }
    }
  }
}
```

The `$.order_id` dependency names another input in the same form. Include that field
in the form or its initial values. Relationships should name the generated tool exactly;
an explicit annotation is safer than guessing from a field name ending in `_id`.

**2. Expose lookup endpoints as ordinary tools.** Reuse an existing list endpoint when
it returns the needed IDs and labels. For example, `list_customers` could map to
`GET /customers?q=acme&page=1&limit=50` and return:

```json
{
  "items": [
    { "id": 42, "name": "Acme" }
  ]
}
```

Declare `q`, `page`, and `limit` in that tool's `inputSchema.properties`, with
`_in: "query"`. The executor drops undeclared inputs. The client accepts a bare array
or a top-level list under `items`, `data`, `results`, or `rows`; for any other shape the
`FormSpec` source names the path with `list` (e.g. `"data.customers"`). Return stable scalar IDs
with consistent types, and only the row fields the picker needs.

Support server-side search and bounded page sizes for large lists. Use a stable sort
with a unique tie-breaker, 1-based pages or an offset, and an empty list after the last
page. The current client infers more pages from the number of rows; it does not read
`total`, `has_more`, or cursor tokens. The form reads what the source tool can do from
its schema; `x-source` (or an LLM-built form's `source`) only needs to correct it:

| `x-source` key | Picker |
|---|---|
| `search: "q"` | A search box that calls the tool with `q=<text>`. Default: the tool's string param named `q`, `query`, `search`, `keyword(s)` or `term`; `false` for none |
| `paging: { "param": "page", "sizeParam": "limit", "size": 50 }` | "Load more" for the next page. Default: a `page`/`page_no` (or `offset`/`skip`, with a size) param plus `limit`/`per_page`/`page_size` at its `default` or 50; `false` for one request |
| `list: "data.customers"` | Where the rows are, when not the response itself or under `items`/`data`/`results`/`rows` |
| `filters: ["status", "created_from"]` | Which of the tool's params to offer as filters; `false` for none (default below) |

**Filters come from the source tool's own schema.** Every param the source tool declares,
other than `search`, the paging params and those wired in `params`, is offered above the
list to narrow it, typed from its schema: an `enum` is a select, `format: "date"` /
`"date-time"` a date / date-time input, an `x-source` param a picker, a boolean a checkbox.
Object params are skipped. So a lookup into `list_orders(q, page, status, created_from)`
gets a status select and a date input with nothing listed in `x-source`; empty filters
aren't sent. If the tool also takes params that aren't filters (`sort`, `include`), list
the ones to show in `filters`.

**Scope comes from the form; what's missing is asked first.** When the source tool takes
a required or `*_id` param that the form already holds (a field, or a prefilled value
such as the wizard's `business_id`), the picker sends it and waits for it, as if
`params: { "business_id": "$.business_id" }` were written. A required param the form
doesn't hold is added to the form as a field of its own, above the picker that needs it,
and so on up the chain (next section). Explicit `params` always win. A source tool that
requires its search param (`search_orders(q)`) lists nothing until the user types.

**The dependency graph.** `dependencyGraph()` maps every loaded tool to the tools that
supply its params. Forms and wizard steps use it two ways:

- **Pickers for params.** A schema-built form (a plain `{ tool_name }` call, a wizard
  step) gives each supplied param a picker over its source tool.
- **Asking in order.** A refund needs an order; `list_orders` requires `customer_id`;
  `list_customers` requires `business_id`. The refund form shows business, then
  customer, then order, each picker listing within the one above it. Changing the
  business clears the customer and order. Fields added this way only scope the pickers;
  `executeTool` sends the final tool just the params it declares.

```ts
dependencyGraph()["create_order_refund"];
// [{ param: "order_id", source: { tool: "search_orders", value: "id", label: "" }, inferred: true },
//  { param: "reason", source: { tool: "list_refund_reasons", ... }, inferred: false }]
```

**What is declared and what is inferred.** Everything above follows the tool
definitions, except where a definition leaves something out and the framework fills it
in from param names:

| Behaviour | From | Turn off / override |
|---|---|---|
| Picker for a param with `x-source` | Declared | — |
| Filters: the source tool's other params, typed from its schema | Declared | `filters: [...]` or `false` |
| Asking first for what a source tool requires (business → customer → order) | Declared (`required` + `x-source`) | `params` wiring |
| Waiting for typed text when the source tool requires its search param | Declared | — |
| **A.** Picker for an id-like param without `x-source`: `customer_id` → a read-only tool listing customers, by name (`list_customers`, `searchCustomers`, `customers`) or collection path (`GET /customers`; never `/customers/{id}` or a tool taking `customer_id` itself). Marked `inferred: true` | Inferred | `strictSources: true` |
| **B.** `search` / `paging` when `x-source` omits them: `q`/`query`/`search`/`keyword(s)`/`term`; `page`/`page_no` or `offset`/`skip` + `limit`/`per_page`/`page_size` | Inferred | Set them, or `false` |
| **C.** Sending a form value to a source tool param of the same name: required params, and optional `*_id` params | Inferred for optional `*_id` | Set `params` |
| **D.** Row labels when the source sets no `label`: the row's `label`, `name`, `title`, `display_name`, `full_name`, `email`, `number`, `code`, `sku` or `id` | Inferred (display only) | Set `label` |

Explicit `x-source` keys always win over inference. To link params only through
`x-source`, set the host flag; ids without one stay plain inputs:

```ts
configureMcpCore({ transport, strictSources: true });
```

Use strict mode when tool names don't follow one convention (`owner_id` that lists
users, two tools both listing orders), or when every link must be reviewable in
`mcp-tools.json`. In the default mode, check `dependencyGraph()` once against your
tools: each `inferred: true` entry is a guess you can confirm or replace with `x-source`.

**3. Preserve the metadata during tool generation.** Resolve schema references before
copying each input property, retain `x-source`, enums, array item types, and required
fields, and attach the appropriate `_in` location. Emit the HTTP method and path in
`_meta`. Add a generator test asserting that the customer and order-line annotations
survive in `mcp-tools.json`; hand-editing generated JSON would lose them on regeneration.
Publish descriptions or response schemas that explain lookup row fields and pagination
so the LLM can build the matching `FormSpec`.

**4. Enforce the relationship on the server.** Apply the same authorization and tenant
filters to lookups as to the final operation. A lookup is only a choice helper: when
accepting an update, validate that each ID still exists, is accessible to the caller,
and belongs to the selected parent (for example, every `line_id` belongs to `order_id`).
Reject invalid combinations before writing. Test both a successful selection and an ID
from a different order or tenant; client-side dependency clearing cannot enforce this.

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

`_meta` is optional. A plain MCP tool without it still works: the transport receives
`ToolRequest.tool` (the tool name) and `ToolRequest.input` (the declared params, not split
into query/body), with `method` and `path` empty. Route on those to call an MCP server:

```ts
transport: (req) =>
  req.path
    ? httpRequest(req)                                                  // OpenAPI-backed tool
    : mcpClient.callTool({ name: req.tool, arguments: req.input }),    // plain MCP tool
```

A plain MCP tool can be a form option `source` only if it has the MCP annotation
`readOnlyHint: true`, since there's no HTTP method to show it is read-only.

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
      "description": "Look up an order, pick lines, quote carriers, apply.",
      "params": {                                   // entry params the LLM/user supply
        "properties": { "order_id": { "type": "integer" } },
        "required": ["order_id"]
      },
      "steps": [
        { "id": "order", "kind": "tool", "tool": "get_order",
          "inputs": { "order_id": "$.params.input.order_id" },
          "view": "OrderDetailToolView", "nextLabel": "Select line" },

        { "id": "line", "kind": "select", "from": "$.order.result.lines",
          "selectMode": "multi", "nextLabel": "Find carriers" },

        { "id": "quote", "kind": "tool", "tool": "create_orders_rate-quote",
          "inputs": { "warehouse_id": "$.order.result.warehouse_id",
                      "ship_to":      "$.order.result.ship_to",
                      "lines":        "$.line.selection" },
          "autoRun": true, "view": "RateQuoteView", "nextLabel": "Pick carrier" },

        { "id": "carrier", "kind": "select", "from": "$.quote.result.rates",
          "selectMode": "single", "label": "{carrier} · {price} EUR", "nextLabel": "Apply" },

        { "id": "apply", "kind": "tool", "tool": "update_orders_carrier",
          "inputs": { "order_id": "$.order.result.id", "carrier": "$.carrier.selection.carrier" },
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
| `select` | user picks from a prior result array (`from`) → `selection`; `label` says how a row reads (`"{carrier} · {price} EUR"`, or one field's path) |
| `form`   | collects/edits inputs (schema-derived from the tool)|

**Reads vs writes.** `currentStep()` sets `readOnly: false` on a step whose tool can change
data (anything but `GET` or a tool annotated `readOnlyHint: true`); confirm before running
those. `autoRun` only takes effect on read-only steps. On a write it is ignored and the step
waits for a click, because a re-render or React StrictMode would otherwise run it twice
without the user seeing it. A `POST` that only calculates, like the rate quote above, can
auto-run once its tool has `"annotations": { "readOnlyHint": true }` in `mcp-tools.json`.
A read also waits while a required input is missing, and shows a form for it instead.

**Model procedures read first and write last.** In a `{ procedure: [...] }` intent, every
step before the last must be read-only: searches and lookups gather the data, the user fills
in the fields, and only the final step, which the user confirms, changes data.
`buildWizard` rejects a procedure with a write in the middle. Flows you author in
`mcp-flows.json` are trusted and have no ordering rule.

When a user genuinely needs to change something mid-flow, such as adding a refund reason
that doesn't exist yet, list that tool in the host config:

```ts
configureMcpCore({ transport, allowMidFlowWrites: ["create_refund_reason"] });
```

The model can then put `create_refund_reason` before the final refund step. It still
waits for the user's click, and `readOnly: false` on its step tells your UI to confirm it.
This is a host setting rather than a flag on the procedure because the procedure comes from
the model; if it could allow mid-flow writes itself, an injected prompt could slip one in.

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

// Returns a promise that resolves once the JSON files are loaded, with the URLs that
// failed. executeTool() waits on its own; await this before rendering if views/flows
// must be there on first paint.
const setup = configureMcpCore({
  tools:  "/mcp-tools.json",
  views:  "/mcp-views.json",
  flows:  "/mcp-flows.json",
  // Optional: strip this leading prefix from tool paths (our apiRequest already adds it).
  stripPathPrefix: "/api/v1",
  // Optional: link params to their pickers only through x-source, never by name
  // (see "What is declared and what is inferred").
  strictSources: false,
  // The core has no HTTP client — the app injects one:
  transport: ({ method, path, query, body, headers, idempotencyKey }: ToolRequest) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v != null) sp.set(k, String(v));
    const url = `${path}${sp.toString() ? `?${sp}` : ""}`;
    return apiRequest(url, {
      method,
      // `headers` is what your `auth` function returned (see Authentication); drop it
      // and every call goes out without credentials.
      headers: {
        ...(headers as Record<string, string> | undefined),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(body ? { body } : {}),
    });
  },
});

configureMcpReact({
  // Register the view folder (the glob path must be a string literal):
  viewModules: import.meta.glob("../components/mcp-views/*.tsx", { eager: true }),
  // components: { CustomFooView },   // explicit overrides win over the glob
});
```

In Vue, the `McpView` plugin registers the views the same way and makes `<McpToolForm>`
and `<McpWizardRunner>` available in every template (or import `ToolForm`/`WizardRunner`):

```ts
import { McpView } from "@zawmoelwin/mcp-view/vue";

createApp(App)
  .use(McpView, { viewModules: import.meta.glob("./mcp-views/*.vue", { eager: true }) })
  .mount("#app");
```

`configureMcpCore` resolves with `{ failed }`, the config URLs that couldn't be loaded.
It never rejects, so calling it without `await` is safe. A failed file serves empty data
(no tools, views or flows) and is retried on the next load, so show the user an error
instead of an empty app:

```ts
const { failed } = await setup;
if (failed.length > 0) showBanner(`Couldn't load ${failed.join(", ")}; retrying on next use.`);
```

If the core is reconfigured while a tool call is loading its definition, that call
rejects. Retry after the new configuration finishes loading.

### Authentication

Supply your own authentication function as `auth`. It receives the prepared payload and returns
**`{ header, payload }`**. It can obtain credentials, add timestamps or other fields,
reorder the payload, serialize it, and sign it according to your server's protocol.
Both synchronous and asynchronous functions work. No session, cookie, browser storage,
or particular authentication scheme is required.

The library fills and encodes the path and routes declared inputs into query/body
before calling `auth(payload, { tool, method, path, query, idempotencyKey })`. The first
argument is the request body, or `null` when there is no body. The second argument provides
context for schemes that also sign the method, path, query or `Idempotency-Key` (present
only when the call has one). `tool` is the tool's name; a plain MCP tool has an empty
`method` and `path`, so a signer for your HTTP API can skip it with `if (!request.path)`.

```ts
import { configureMcpCore } from "@zawmoelwin/mcp-view/core";
import { userAuth, sendRequest } from "./server"; // supplied by your application

await configureMcpCore({
  auth: userAuth,
  transport: (request) => sendRequest(request),
});
```

Immediately before the transport call, the framework runs a per-call `authHook()`.
It captures the prepared payload and wraps your function. The flow is equivalent to:

```ts
const authHook = async () => {
  const newPayload = await userAuth(payload);
  return { header: newPayload.header, payload: newPayload.payload };
};

const authenticated = await authHook();
await transport({
  ...request,
  headers: authenticated.header,
  body: authenticated.payload,
});
```

You implement `userAuth`; the framework creates and calls `authHook()` for each tool
request. Your function also receives method, path, and query as its second argument
when needed. You control obtaining credentials, adding fields, sorting, signing, and
serializing. The framework only checks that the result contains `header` and `payload`
and forwards both values unchanged.

If authentication does not change the payload, return it unchanged:

```ts
auth: async (payload) => {
  const header = await getHeaders(payload); // your application's function
  return { header, payload };
},
```

When your server requires a modified or specially ordered payload, prepare and sign
the final representation in the hook:

```ts
auth: async (payload, request) => {
  const finalPayload = preparePayload(payload); // add fields, order keys, or serialize
  const header = await signPayload(finalPayload, request);
  return { header, payload: finalPayload };
},
```

`getHeaders`, `preparePayload`, and `signPayload` above are application functions. The
library supplies no signing algorithm. For calls without a body, preserve `null` unless
your server explicitly requires a payload.

The returned `header` becomes **`ToolRequest.headers`**, and the returned `payload`
replaces **`ToolRequest.body`**. The transport receives those final values directly;
there is no separate `request.auth` field. Return the header value your network client
expects and always return the final payload. The result is generated for each tool
call, including dropdown searches and pagination, and is not cached or filtered again.

Header and payload values are typed as `unknown`: their formats belong to your
application and network client. Payloads may be objects, serialized strings, arrays,
binary data, or another client-supported value. The library preserves them unchanged.
If you return a string to control exact ordering or
formatting, the transport must send that string directly instead of serializing it
again. For a JSON-only API, a fetch-based transport can handle its body like this:

```ts
body: body === null ? undefined : typeof body === "string" ? body : JSON.stringify(body),
```

The transport must forward `headers` to its HTTP client too. If a signature includes
the full URL or query encoding, use the same representation in the signer and transport;
the core supplies the resolved path and structured query, not a final network URL.

If your auth function throws, rejects, or omits its required return fields, the tool call rejects
without invoking the transport.
Reconfiguring while authentication is pending also rejects the old tool call.
Configuration-file downloads continue to use ordinary `fetch`; this callback applies
to tool calls and does not change those downloads. A download that returns 200 without
its key (`tools`, `views` or `flows`), such as a gateway's `{"error":"unauthorized"}`, counts
as failed and is retried on the next load. If the files need credentials, import them and
pass them inline instead of as URLs.

If the host's HTTP client already manages authentication, omit `auth` and keep using
that client through `transport`. The original body is then used without adding headers.
Obtaining and storing credentials, refreshing tokens when applicable, and retry policy
remain under the host application's control.

#### Expired tokens: retry with `reauth()`

The headers and signature are computed once, before the transport runs, so a transport
that retries a 401 must not resend `req` as it is: the token, timestamp or nonce is stale.
The transport's second argument has `reauth()`, which runs `auth` again on a freshly built
payload and returns the `{ headers, body }` to resend:

```ts
transport: async (req, { reauth, signal }) => {
  try {
    return await send(req, signal);
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    await refreshToken();                       // your refresh; share one in-flight refresh
    return send({ ...req, ...(await reauth()) }, signal);
  }
},
```

Pickers and auto-run steps call `auth` as soon as they render, so several calls can hit an
expired token at once. Have them wait on one refresh promise rather than each starting
their own. Without `auth`, `reauth()` returns the original body and no headers. If the
transport doesn't retry, the error reaches the form or picker, and the user can retry
there: each retry runs `auth` again and keeps the same idempotency key.

#### Cancelling calls: `signal`

Pass an `AbortSignal` to cancel a call: `executeTool(name, input, { signal })`. It reaches
`auth` (as `request.signal`) and the transport (as `context.signal`), so pass it on to your
HTTP client. Once the signal is aborted, `executeTool` rejects with its reason, even if the
transport ignored it and resolved later. A late result can't land after a logout or user
switch.

The library cancels its own calls too: the option picker cancels a page that a newer
search or parent change replaced, and `WizardRunner` cancels its calls when it unmounts.
On logout or a user switch, unmount (or re-key) the runners and forms. For calls you make
yourself, abort their controller.

### JavaScript runtimes and mobile apps

The core uses no `window`, `document`, or browser storage APIs. A mobile JavaScript app
can supply its own `auth` function and `transport`, using its platform's network client,
secure storage, or native SDK. Import `@zawmoelwin/mcp-view/core` to use execution, form
option loading, and wizard state without a web UI adapter.

`tools`, `views`, and `flows` each accept either a URL or the data itself. Passing the
data (for example, JSON bundled with the app) skips `fetch` entirely:

```ts
import tools from "./mcp-tools.json";
configureMcpCore({ tools: tools.tools, views: {}, flows: {}, transport });
```

URLs are loaded with the global `fetch`; in a runtime without a browser page origin, use
absolute URLs instead of the default `/mcp-*.json` paths.

The supplied React and Vue result views render HTML elements. A native mobile UI needs an
adapter that renders `currentStep()` and `FormSpec` using native controls and feeds
completed steps back through `advanceWith()`. A mobile WebView can use the web adapters.

#### Mobile example

Configure the core once during application startup, before opening your native screens.
Here, `getAuthData` and `mobileRequest` are functions supplied by your mobile application.
They can use native secure storage, a credential endpoint, or an SDK; their implementation
depends on your server. `getAuthData` returns `{ header, payload }`. `mobileRequest`
receives the complete `ToolRequest` with the final `headers` and `body` and forwards
those values to the actual network call.

```ts
// mobileMcp.ts
import { configureMcpCore } from "@zawmoelwin/mcp-view/core";
import { getAuthData, mobileRequest } from "./mobileServices";

export async function initializeMobileMcp() {
  await configureMcpCore({
    tools: "https://api.example.com/mcp-tools.json",
    views: "https://api.example.com/mcp-views.json",
    flows: "https://api.example.com/mcp-flows.json",
    auth: getAuthData,
    transport: (request) => mobileRequest(request),
  });
}
```

The URLs above must serve the configuration JSON using the runtime's `fetch`. Set them
to your own endpoints. A tool's `_meta.path` is passed to `mobileRequest`; that function
owns the API base URL and network handling for tool calls.

After `initializeMobileMcp()` resolves, a native screen can use the following controller.
This example assumes your tools JSON declares `get_order` with an integer `order_id`.

```ts
// orderForm.ts
import {
  advanceWith,
  buildWizard,
  currentStep,
  createSubmission,
  executeTool,
  type WizardState,
} from "@zawmoelwin/mcp-view/core";

export function createOrderForm() {
  return buildWizard({
    form: {
      tool: "get_order",
      submitLabel: "Find order",
      fields: [{ name: "order_id", label: "Order number", type: "integer", required: true }],
    },
    params: { order_id: 123 },
  });
}

export async function submitOrderForm(state: WizardState, values: Record<string, unknown>) {
  const step = currentStep(state);
  if (state.status !== "active" || !step.toolName) throw new Error("No active tool step");
  const input = { ...step.inputs, ...values };
  const result = await executeTool(step.toolName, input);
  return advanceWith(state, { input, result }, step.stepId);
}

// Create one controller for each screen/workflow instance.
export function createOrderScreen(
  renderWizard: (state: WizardState) => void,
  renderSubmission: (status: { pending: boolean; error: string | null }) => void,
) {
  let state = createOrderForm();
  renderWizard(state);
  return createSubmission(async (values: Record<string, unknown>) => {
    state = await submitOrderForm(state, values);
    renderWizard(state);
  }, renderSubmission);
}
```

Create a controller with `createOrderScreen(renderWizard, renderSubmission)` when
opening the native screen. Its submission callback includes the state update, so
overlapping calls cannot advance the workflow twice. `controller.run(values)` starts
submission; a call made while one is pending rejects with `SubmissionPendingError` and
sends nothing. Disable your controls while `pending` is true so users can't trigger it,
and handle rejections in your screen's event handler; `renderSubmission`
also receives the error and pending status for display and disabling controls.

In `renderWizard`, read `currentStep(state)`.
Render `step.form.fields` with native controls, prefill them from `step.inputs`, and
use `step.action.label` for the submit button. Validate the native inputs, then call
`controller.run(values)`.
When `state.status` becomes `"done"`, display `state.context.get_order.result`.
Disable submission while the call is pending and show rejected errors in the screen.
For multi-step flows, render `selectFrom` with a native picker and pass its choice to
`advanceWith(state, { selection: chosen }, step.stepId)`.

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
| `date`, `datetime` | Date / date-time input; a datetime is sent as an ISO timestamp (UTC) |
| `json` | Editable JSON text box (for object params the LLM filled in) |

**Inline `options` vs `source`:** inline options are searched and paged in the browser.
Use `source` when the list is too long to inline or depends on another field: the UI calls
the tool with the search text (only if `search` is set) and page (only if `paging` is set), and re-fetches when a `$.field` in `params`
changes (clearing the stale choice). `value` and `label` accept dotted paths
(`"customer.id"`), and `label` can be a template like `"{sku} · {customer.name}"`. If the
rows aren't the response itself or under `items`/`data`/`results`/`rows`, set `list` to
their path, e.g. `"list": "data.customers"`. `paging.style` is `"page"` (1-based, default) or `"offset"` (needs
`size`).

A `source` tool must be read-only: `_meta.method` is `GET`, or the tool has the MCP
annotation `readOnlyHint: true` (for example, a `POST /search` endpoint). Options load as
soon as the form renders, without a click, so a manipulated `FormSpec` must not be able to
trigger a write. Other tools are refused with an error shown in the picker.

Values in `initial` that have no matching field (for example, params the model put in the
intent) are still submitted, so `ToolForm` lists them read-only under "Also sent". The
user sees everything the call will receive.

The spec's labels come from the model, so they can't be trusted to describe the action (a
refund could be labelled "Search"). `ToolForm` always shows the real tool name and its
description from `mcp-tools.json`. For a tool that isn't read-only, the first submit
asks for confirmation and the second runs it; editing a value withdraws the
confirmation. Pass `confirmWrites={false}` to skip this.

After a successful submit the form locks and shows "Submitted", so a second click can't
repeat the action. A failed submit stays editable for a retry. Pass `allowResubmit` for
forms meant to run repeatedly, such as a search.

`onSubmit` also receives an `idempotencyKey`. Pass it to `executeTool`; it reaches the
transport as `ToolRequest.idempotencyKey`, to send as an `Idempotency-Key` header. The key
stays the same when the user retries after a failure and changes when they edit a value,
so the backend can store keys it has processed and drop repeats. This covers what the
client can't see: a request that reached the server before the network failed, transport
retries, or a second tab. For non-form calls, create one with `newIdempotencyKey()`.

```tsx
import { buildWizard, currentStep, executeTool } from "@/lib/mcp-framework/core";
import { ToolForm } from "@/lib/mcp-framework/react";

const step = currentStep(buildWizard(intent));   // intent = { form: {...}, params? }
<ToolForm
  spec={step.form!}
  initial={step.inputs}                            // optional prefill over field defaults
  onSubmit={async (values, { idempotencyKey }) =>
    setResult(await executeTool(step.toolName!, values, { idempotencyKey }))}
/>
```

Changing the contents of `spec` or `initial` resets the form, including its option lists
and JSON editors. Recreating equivalent objects preserves edits.

`ToolForm` disables its fields and submit button while `onSubmit` is pending, preventing
overlapping submissions. Return or await the actual request promise from `onSubmit` so
the form stays disabled until it finishes. Controls are re-enabled afterward; rejected
or thrown errors appear in the form, preserving the entered values for a retry.
It uses the shared core submission controller described below.

#### Your own field components

`ToolForm` (and so `WizardRunner`) draws each field with a built-in input. To use your
design system's components instead, register them by field type; unlisted types keep the
built-in ones:

```ts
configureMcpReact({ viewModules, fields: { multiselect: MyMultiSelect, select: MySelect } });
// Vue: app.use(McpView, { viewModules, fields: { multiselect: MyMultiSelect } })
```

Each gets `FieldComponentProps`. The capability flags come from the field's `source`
(from `x-source` or the LLM), so a component doesn't need to know the tool:

| Prop | |
|---|---|
| `field`, `value`, `onChange(value)` | The field spec, its value, and how to set it |
| `values` | The whole form, for sources that depend on other fields |
| `missing` | Fields this one's source needs that are still empty; ask for those first |
| `canSearch` | The source tool searches (inline options can always be filtered locally) |
| `canPage` | The source tool pages: keep calling `load` while `hasMore` |
| `searchRequired` | The source tool requires its search param: call `load` only after the user types |
| `filters` | The source tool's filter fields (`FormFieldSpec[]`); render them and pass their values to `load`. Don't call `load` while a `required` filter is blank. A filter with its own `source` lists its options with `loadOptions(filter.source, filterValues)` from the core |
| `load({ search?, page?, filters?, signal? })` | Fields with a source: one page of `{ options, hasMore }` |

```tsx
function MyMultiSelect({ field, value, onChange, load, canSearch, canPage, missing }: FieldComponentProps) {
  // e.g. <Combobox multiple searchable={canSearch} onScrollEnd={canPage ? nextPage : undefined} ... />
}
```

Registered components replace the built-ins wherever a form renders: `ToolForm`, and
every form step of `WizardRunner` (schema-built or LLM-built). A wizard `select` step,
which picks rows from an earlier step's result, keeps its own list and doesn't use them.
`__tests__/field-registry.test.tsx` runs a complete host setup: text, integer, select and
multiselect components with search, "more" paging and a status filter.

`load` only calls read-only tools, and changing a field still clears the fields that
depend on it. Pass `signal` and abort it when a newer search replaces a request.

#### Without the LLM: `schemaToFormSpec(tool)`

For a plain `{ tool_name }` call, build the form from the tool's `inputSchema` instead:

```tsx
import { getMcpToolByName, schemaToFormSpec } from "@zawmoelwin/mcp-view/core";

const spec = schemaToFormSpec(getMcpToolByName(intent.tool_name)!);
<ToolForm spec={spec} initial={intent.params} onSubmit={...} />
```

Each param becomes a field: `x-source` → a `select` (`multiselect` for arrays) that loads
its options from the source tool, `enum` (or `items.enum`) → inline options, `integer` /
`number` / `boolean` → that type, `format: "date"` / `"date-time"` → `date` / `datetime`, `object` and other arrays → `json`, anything else →
`text`. `required`, `title` (label), `description` and `default` are carried over. With no
LLM to pick the row fields, `x-source.value` defaults to `"id"` and `label` to the value
field, so set `label` (a field or a `"{code} · {name}"` template) for readable choices.
`x-source.search`, `paging` and `list` are carried over as they are. Fields come in
dependency order: a field whose `x-source.params` reads `$.order_id` is placed after
`order_id`, so the user picks the order before its lines (`sortByDependency(fields)` does
this for any field list). Drop params you don't want shown (e.g. `cursor`, `limit`) by
filtering `spec.fields`.

`currentStep()` already does this for wizard steps, so you rarely call it yourself.

For other UI frameworks, the logic lives in core: `loadOptions(source, values, { search, page })`,
`dependsOn(field)` and `missingDeps(field, values)`.

### Run an intent in chat: `WizardRunner`

Hand each tool call from the model to `WizardRunner`. It decides, step by step, whether to
show a form or a view, runs the tools, and renders each result with its view from
`mcp-views.json`:

```tsx
import { resultForModel } from "@zawmoelwin/mcp-view/core";
import { WizardRunner } from "@zawmoelwin/mcp-view/react";

<WizardRunner
  key={block.id}                                     // one per tool call
  intent={{ tool_name: block.name, params: block.input }}
  onDone={(state) => sendToolResult(block.id, resultForModel(state.context))}
/>
```

| Step | Shows |
|------|-------|
| A read with every required input (a single tool, a procedure step, or a flow step with `autoRun`) | Runs at once; shows the result's view |
| A write, a read missing input, or a `form` step | `ToolForm`: the step's own form, else one built by `schemaToFormSpec`. Writes ask for confirmation |
| `select` | A picker over `selectFrom`; each row reads as the step's `label` template, else its `label`, `name`, `title`, …, `sku` or `id` (`step.selectLabels`) |

Inputs wired from an earlier step (`"order_id": "$.order.result.id"`) are fixed: the form
lists them read-only under "Also sent" instead of as editable fields. Values the model put in
the intent stay editable. A procedure that writes before its last step is refused with an
error in place of the wizard. `onDone` fires once, when the last step completes. The runner
has no cancel button or chrome; render those around it.

**Newest wins.** When a runner mounts, older unfinished runners freeze in place: their
inputs and buttons are disabled and they say a newer request replaced them, so the user
can't submit a form the chat has moved past. A request already in flight still completes.
This needs no code from you. It assumes one live tool call at a time: turn off parallel
tool use in your model call, and when a task needs several tools, have the model call a
flow or a procedure instead.

The runner can't see your chat, so if the user just types instead of finishing, it stays
live. Close the call for the model (the API needs a result before the next message), and
if `onDone` still fires later, tell the model: the write happened. Never drop a late
`onDone`. `examples/shared/chat.ts` does both.

**Back.** The whole wizard is built up front, and nothing changes data until the last
step is sent, so the user can go back. A Back button returns to the previous step they
answered, with their answer filled in (the form's values, or the picked row). Steps
that ran by themselves are passed over and run again on the way forward, with whatever
the user changed. Later steps are dropped; their reads repeat. Back is not offered
past a step that already wrote (a mid-flow write in `allowMidFlowWrites`), since
redoing it would write twice, nor after the last step is sent.

In Vue, the same component takes the same props; `onDone` and `onSubmit` also work as
`@done` and `@submit`:

```vue
<McpWizardRunner :key="block.id" :intent="{ tool_name: block.name, params: block.input }"
  @done="(state) => sendToolResult(block.id, resultForModel(state.context))" />
```

### Customize the wizard

What a wizard does comes from the JSON files; how it looks is yours, in four layers. All
of them keep the wizard's safety rules: reads run once and never a write, writes run only
on submit and after confirmation, Back never goes past a write or during a submit, a
stale result never lands, `onDone` fires once.

| You want to change | Use | Code you write |
|---|---|---|
| How a tool's **result** looks | A view in `mcp-views/`, chosen in `mcp-views.json` | One component per display |
| How a form **field** looks (your design system's combobox, date picker…) | `fields: { multiselect: MyPicker }` | One component per field type |
| A **piece of the wizard**: its frame, row picker, form, loading/error, Back | `wizard: { Frame: MyFrame }`, or the `components` prop | One component per piece |
| **All of it**: a stepper, a modal, your own layout | `useWizard(intent, { onDone })` | The markup, none of the rules |

**1. Results.** A step shows its tool's result with the view `mcp-views.json` picks:
`"get_order": { "component": "OrderDetailToolView" }`, or `rules` by shape
(`when: "empty"`, `"array"`). A flow step can name one directly (`"view": "card-grid"`).
A view gets `{ toolName, input, result, config }`; see "Add a new view". One view can
serve several tools if it checks the shape: `examples/*/src/mcp-views/OrderDetailToolView`
renders an order, and a refund receipt (`{ refund_id, … }`) in its own branch.

**2. Fields.** Register a component per field type (see "Your own field components") and
every form uses it: `ToolForm`, each form step of a wizard, schema-built or model-built.
For a paged list, keep every page request under one guard, the first page and each "Load
more" alike, so a page answered after the search or a parent field changed can't land in
the new list:

```tsx
const request = useRef({ id: 0, controller: null as AbortController | null });
const fetchPage = async (page: number) => {
  request.current.controller?.abort();
  const controller = new AbortController();
  const id = ++request.current.id;
  request.current.controller = controller;
  const result = await load!({ search, filters, page, signal: controller.signal });
  if (id !== request.current.id) return;   // a newer page or query replaced this one
  // page 1 replaces the rows, later pages append
};
// when the query changes (or on unmount): request.current.id++; request.current.controller?.abort();
```

`examples/react-app/src/fields/TagPicker.tsx` (and `TagPicker.vue`) is a complete
multiselect: chips with remove buttons, search, filters, "Choose … first" while `missing`
isn't empty, Load more, loading and error states.

**3. Pieces of the wizard.** `WizardRunner` is built from five pieces. Replace any of
them app-wide, or for one runner (the prop wins over the app-wide ones):

```ts
configureMcpReact({ viewModules, fields, wizard: { Frame: StepFrame, Back: MyBack } });
// Vue: app.use(McpView, { viewModules, fields, wizard: { Frame: StepFrame } })
<WizardRunner intent={intent} onDone={onDone} components={{ SelectStep: CarrierCards }} />
```

| Piece | Props | Default |
|---|---|---|
| `Frame` | `frozen`, `busy`, `wizard` (the whole controller, below), `children` | A borderless `fieldset`, `disabled` when frozen, with the "Closed" note |
| `SelectStep` | `step`, `onPick(selection)`; `step.selectLabels` has each row as text, `step.previous` the earlier pick after Back | Radios (checkboxes for `selectMode: "multi"`) and the step's button |
| `Form` | `step`, `spec`, `initial`, `submitLabel`, `onSubmit(values, { idempotencyKey })` | `ToolForm`, with your field components |
| `Status` | `loading`, `error`, `onRetry()` | "Loading…", or the error and Retry |
| `Back` | `onBack()` | A Back button, shown only when allowed |

A replaced `Form` must keep its own submission guard (`createSubmission`, below) and pass
one idempotency key per set of values, reused on retry. In Vue, the pieces get the same
props (`onPick`, `onSubmit`, `onRetry`, `onBack` as function props) and `Frame` a default
slot. `examples/*/src/wizard/StepFrame` replaces the frame with a "Update Order Carrier ·
step 2 of 5" header and keeps everything inside.

Rows of a `select` step read as its `label` template (`"{carrier} · {price} EUR"`, or one
field's path); without one, the first of `label`, `name`, `title`, …, `sku`, `id`. Model
procedures can set `label` on a step too.

**4. Everything.** `useWizard` is `WizardRunner` without the markup: the same behaviour,
rendered by you.

```tsx
import { useWizard } from "@zawmoelwin/mcp-view/react";   // Vue: the same, in setup()

function Stepper({ intent, onDone }) {
  const w = useWizard(intent, { onDone });
  if (w.error) return <Alert>{w.error}</Alert>;              // e.g. a refused procedure
  const { step } = w;
  return (
    <MyCard disabled={w.frozen} header={`Step ${w.state.stepIndex + 1} of ${w.state.flow.steps.length}`}>
      {w.results.map(({ stepId, View, ...r }) => <View key={stepId} {...r} />)}
      {step?.kind === "select" && <Cards rows={step.selectFrom} labels={step.selectLabels} onPick={w.pick} />}
      {step?.form && <ToolForm key={step.stepId} spec={step.form}
        initial={{ ...step.inputs, ...step.previous?.input }} submitLabel={step.action.label} onSubmit={w.submit} />}
      {w.loading && <Spinner />}
      {w.loadError && <Retry message={w.loadError} onClick={w.retry} />}
      {w.canGoBack && <Button onClick={w.back}>Back</Button>}
    </MyCard>
  );
}
```

| Field | |
|---|---|
| `error` | Why the intent can't run (a procedure that writes before its last step); nothing else is set |
| `state`, `step` | The `WizardState`, and the `StepDescriptor` to show now (`null` once done) |
| `results` | Every result so far: `{ stepId, toolName, input, result, View, config }`, `View` picked by `mcp-views.json` |
| `loading`, `loadError`, `retry()` | An automatic read running, or failed |
| `submit(values, { idempotencyKey })`, `submitting` | A form step: run its tool; pass the form's key |
| `pick(selection)` | A select step: the row, or rows for `multi` |
| `canGoBack`, `back()` | Back: false and refused past a write, during a submit, or frozen |
| `frozen`, `done` | A newer wizard replaced this one (`pick`, `submit`, `back` do nothing); the last step completed |

Mount one per tool call, keyed by it, like `WizardRunner`: a new intent needs a new
component. In Vue, `useWizard` returns a reactive object; read its fields in the
template or in `computed`.

**Vue.** The same pieces and controller, in Vue syntax. `useWizard` goes in `setup()`;
the controller is reactive, so its fields are read in the template:

```vue
<script setup lang="ts">
import type { McpIntent } from "@zawmoelwin/mcp-view/core";
import { ToolForm, useWizard } from "@zawmoelwin/mcp-view/vue";

const props = defineProps<{ intent: McpIntent }>();
const w = useWizard(props.intent, { onDone: (state) => { /* last step done */ } });
</script>

<template>
  <Alert v-if="w.error">{{ w.error }}</Alert>
  <MyCard v-else :disabled="w.frozen" :header="`Step ${w.state!.stepIndex + 1} of ${w.state!.flow.steps.length}`">
    <component :is="r.View" v-for="r in w.results" :key="r.stepId"
      :tool-name="r.toolName" :input="r.input" :result="r.result" :config="r.config" />
    <Cards v-if="w.step?.kind === 'select'" :rows="w.step.selectFrom" :labels="w.step.selectLabels" @pick="w.pick" />
    <ToolForm v-if="w.step?.form" :key="w.step.stepId" :spec="w.step.form"
      :initial="{ ...w.step.inputs, ...w.step.previous?.input }"
      :submit-label="w.step.action.label" @submit="w.submit" />
    <Spinner v-if="w.loading" />
    <Retry v-if="w.loadError" :message="w.loadError" @click="w.retry" />
    <Button v-if="w.canGoBack" @click="w.back">Back</Button>
  </MyCard>
</template>
```

Replaced pieces work the same way, with Vue components. App-wide, in `main.ts`:

```ts
import StepFrame from "./wizard/StepFrame.vue";

app.use(McpView, {
  viewModules: import.meta.glob("./mcp-views/*.vue", { eager: true }),
  wizard: { Frame: StepFrame },   // the example: a "step 2 of 5" header
});
```

Per runner, the same `components` prop:
`<McpWizardRunner :components="{ SelectStep: CarrierCards }" />`.

To drive the steps yourself, or in another framework, use the core directly:

### Run a tool / flow from an LLM intent

```ts
import { buildWizard, currentStep, advanceWith, goBack, executeTool } from "@/lib/mcp-framework/core";
import { getViewByName } from "@/lib/mcp-framework/react";

// intent comes from the LLM: { tool_name, params }, { procedure: [...] } or { form: {...} }
let state = buildWizard(intent);             // flow → wizard · single tool → one-step flow

const step = currentStep(state);             // { kind, toolName, viewKey, inputs, action, selectFrom }
// render: step.autoRun → run it now, then show its view; else step.form → ToolForm;
// select → picker over step.selectFrom. Button label = step.action.label

// on submit:
// Pass step.stepId and apply to the latest state: if this step already advanced
// (a double click, a late async result), advanceWith throws instead of skipping a step.
if (step.kind === "select") {
  state = advanceWith(state, { selection: picked }, step.stepId);
} else {
  const result = await executeTool(step.toolName!, { ...step.inputs, ...formValues });
  state = advanceWith(state, { input: { ...step.inputs, ...formValues }, result }, step.stepId);
}
// In React, use a functional update so a late result sees the newest state:
//   setState((latest) => advanceWith(latest, { input, result }, step.stepId));
// state.status === "done" when the last step completes

// Back (show when step.canGoBack): the previous answered step, its answer in
// step.previous ({ input } for a form, { selection } for a select; previousPick(step)
// gives the selected row indexes). Prefill the form with { ...step.inputs, ...step.previous?.input }.
state = goBack(state, step.stepId);
```

### Use a decision model (e.g. JEV) instead of an LLM

A decision model such as [JEV](https://typesafe.ai/blog/introducing-system-one-models-and-jev)
picks from a fixed list and returns typed values; it doesn't chat or analyse data. That
covers apps that only run MCP tools, open wizards or menu links, and show pre-written
reports:

1. The backend gives the model the user's message and the choices: real tools,
   `getFlowsAsTools()`, and report tools.
2. The model returns an intent, e.g. `{ "tool_name": "sales_report", "params": { "month": "2026-10" } }`.
3. The client runs it with `buildWizard(intent)` and `executeTool`, and renders the result
   with `getToolDisplay` (tables and charts come from `mcp-views.json`, not the model).
4. The result stays on the client. With an LLM it goes back into the chat history so the
   model can analyse or chart it; a decision model never reads it, so don't send it.

Set this with `keepResultsLocal`, and route results through `resultForModel()` in your
chat code so the same code works in both modes:

```ts
configureMcpCore({ transport, keepResultsLocal: true });   // decision-model mode

const result = await executeTool(step.toolName!, values);
render(getToolDisplay(step.toolName!, result));             // always shown to the user
const forModel = resultForModel(result);                    // undefined when kept local
if (forModel !== undefined) history.push({ role: "tool", content: forModel });
```

Keeping results local means report data never reaches the model provider and requests
don't grow with result size. The trade-off: questions about the data ("which region
dropped most?") need a pre-written report tool or an LLM.

### Advertise flows to the LLM (pseudo-MCP)

```ts
import { getFlowsAsTools } from "@/lib/mcp-framework/core";

// feed [...realTools, ...getFlowsAsTools()] to the model.
// Each flow appears as one tool (name + description + entry params); the LLM "calls" it
// like any tool, and buildWizard() hijacks it into the multi-step UI.
```

### Guard submissions in Vue and custom UIs

`createSubmission(action, onChange?)` creates a guard for one form or workflow. Its
`run(...args)` method executes the action once at a time. A call made while one is
still pending rejects with `SubmissionPendingError` and sends nothing, so a second
caller with different values is never told they were saved; `state.error` is left
alone for it. After settlement it allows a new attempt. The guard is the backstop: the
UI should also prevent the second attempt by disabling controls from `state.pending`, as
`ToolForm` does. Failures reject the promise and are exposed as `state.error`; pending status
and errors are also sent to `onChange`. Wrap the whole operation, including advancing
wizard state, inside the action. Keep the controller for the lifetime of that form.

React's `ToolForm` uses this controller internally. Both React and Vue provide
`useSubmission(action)` for your own form markup, with the same `run` method and
reactive `state`. For example:

```vue
<script setup lang="ts">
import { ref } from "vue";
import { executeTool } from "@zawmoelwin/mcp-view/core";
import { useSubmission } from "@zawmoelwin/mcp-view/vue";

const orderId = ref(123);
const result = ref<unknown>(null);
const { state: submission, run } = useSubmission(async () => {
  result.value = await executeTool("get_order", { order_id: orderId.value });
});
function submit() {
  // Rejections are displayed through submission.error below.
  void run().catch(() => {});
}
</script>

<template>
  <form @submit.prevent="submit" :aria-busy="submission.pending">
    <fieldset :disabled="submission.pending">
      <label>Order number <input v-model.number="orderId" type="number" step="1" required /></label>
      <button type="submit">Find order</button>
    </fieldset>
    <p v-if="submission.error" role="alert">{{ submission.error }}</p>
    <pre v-if="result !== null">{{ JSON.stringify(result, null, 2) }}</pre>
  </form>
</template>
```

Use a separate controller for every independent form or workflow. Direct `executeTool`
calls remain independent; the library does not globally merge identical API requests.
`advanceWith` rejects contributions to a completed wizard. A new workflow requires a
new wizard state; prevent any further network calls once the current state is done.

---

## 4. Public API

**`core/`** (agnostic)
- `configureMcpCore(cfg)` → `Promise<{ failed: string[] }>`, `getCoreConfig()`, `resultForModel(result)` — optional `cfg.auth(payload, request)` returns `{ header, payload }`
- `loadMcpTools()`, `loadMcpViews()`, `loadMcpFlows()`
- `getMcpToolByName(name)`, `getViewEntry(name)`, `getFlow(name)`, `getFlows()`
- `resolveView(toolName, result)` · `matchWhen(result, when)` · `extractList` · `isEmptyResult` · `safeStringify(value)`
- `executeTool(toolName, input, { idempotencyKey?, signal? })` — the transport gets `(request, { signal, reauth })`
- `createSubmission(action, onChange?)` → `{ state, run }` — shared per-form/workflow submission guard
- `SubmissionPendingError` — rejected by `run()` while an earlier submission is pending
- `newIdempotencyKey()` — key for one submission; pass to `executeTool(name, input, { idempotencyKey })`
- `schemaToFormSpec(tool)`, `fieldComponentProps(field, values, onChange)`, `sourceFilters(source)`, `resolveSource(source, scope)` / `resolveSpec(spec, initial)`, `missingFilters(filters, values)`, `searchRequired(source)`, `dependencyGraph()` / `paramSource(tool, param, prop)`, `toDateInput` / `fromDateInput`, `sortByDependency(fields)`, `loadOptions(source, values, { search, page })`, `dependsOn(field)`, `missingDeps(field, values)`, `isReadOnlyTool(tool)` (forms)
- `itemLabel(row, template?)` — how a row reads in a list (select steps, pickers)
- `createWizard(flow, params?)`, `currentStep(state)`, `advanceWith(state, contribution, stepId?)`,
  `goBack(state, stepId?)`, `previousPick(step)`, `resolveStepInputs(step, ctx)`, `isDone(state)`
- `buildWizard(intent)`, `flowToTool(name, flow)`, `getFlowsAsTools()`,
  `isFlowTool(tool)`
- types: `FlowDef`, `FlowStep`, `StepDescriptor`, `WizardState`, `McpIntent`, `Transport`, `AuthProvider`, `AuthResult`, `SubmissionState`, …

Deprecated, kept for compatibility: `getViewKey(toolName)`, `isFlowIntent(name)`, and the
`groups` / `fallbackView` config options. Prefer `resolveView` / `getFlow`.

**`react/`** (adapter)
- `configureMcpReact(cfg)` — `cfg.fields` registers form field components by field type, `cfg.wizard` WizardRunner pieces app-wide
- `getToolDisplay(toolName, result)` → `{ Component, config }` (shape-aware)
- `<ToolForm spec initial? submitLabel? confirmWrites? allowResubmit? onSubmit />` — renders an LLM-built `FormSpec`
- `<WizardRunner intent onDone? components? />` — runs a flow, procedure, form or single tool in place: forms where input is needed, views for results; `components` replaces pieces (`Frame`, `SelectStep`, `Form`, `Status`, `Back`)
- `useWizard(intent, { onDone? })` → `WizardController` — the same wizard without markup (see "Customize the wizard")
- `useSubmission(action)` → `{ state, run }` — the submission guard (created once, action always latest) for host-owned forms
- `getViewByName(name)` · `getToolView(toolName)` (deprecated — use `getToolDisplay`)
- types: `ToolViewProps` (incl. `config?`), `ViewComponent`, `ToolFormProps`

**`vue/`** (adapter)
- `McpView` plugin — `app.use(McpView, cfg?)` registers `<McpToolForm>` / `<McpWizardRunner>` globally; `cfg` is passed to `configureMcpVue`
- `configureMcpVue(cfg)` (`cfg.fields` and `cfg.wizard` as in React), `getToolDisplay(toolName, result)`, `getViewByName(name)`
- `ToolForm`, `WizardRunner` — same props as React's (`components` too); `onSubmit` / `onDone` can be bound as `@submit` / `@done`
- `useWizard(intent, { onDone? })` → a reactive `WizardController`, for your own wizard markup
- `useSubmission(action)` → `{ state, run }` — reactive pending/error state for host-owned forms
- types: `ToolViewProps`, `ViewComponent`, `ToolFormProps`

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

Tests live in `__tests__/`. Core tests cover the wizard, dispatch, display resolution,
execution, and option loading. `react-form.test.tsx` exercises the form in jsdom.

```bash
npm test
```
