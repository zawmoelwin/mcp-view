# MCP Tool → View Framework

A plug-and-play layer that changes **MCP tools** into UI that it shows. It also puts these
tools together into **wizards**. JSON config controls all of this. The LLM selects a tool
(or a flow). Then the framework loads the correct view, does the call, and shows the result.

- **Agnostic core** (`core/`) — pure TypeScript, with no React and no Vue. It contains the
  config, the tool execution, the view-key resolution, and the wizard state machine.
- **UI adapters** (`react/`, `vue/`) — the only layer that is specific to a framework. Each
  adapter maps component names to the components of its framework. Each adapter supplies
  the same `ToolForm` and `WizardRunner`. Both adapters use the code in `core/`.

```
core/       types · config · executor · wizard · dispatch · display · form · graph · submission   (pure)
react/      registry · resolver · form · wizard · submission                                    (rendering only)
vue/        the same as react/, plus the McpView plugin
*/form/     inputs · option-picker                                                              (form controls)
__tests__/  core unit tests · React and Vue DOM tests
examples/   a React app and a Vue app over one fake backend, with an optional Claude chat
```

To see the framework operate, run `cd examples && npm install && npm run dev:react` (or
`dev:vue`). Then read [examples/README.md](examples/README.md).

### Why this exists

This project joins two ideas: **chat-first applications** and **relationships
between tool inputs**. These relationships help users supply the correct data.

#### Chat-first applications: describe the task, get the functionality

Users should be able to say what they want to do. Then the application should bring the
related functionality into the conversation. Users should not have to browse menus,
search through pages, or know which screen contains a feature.

Example: A user says, “Change the carrier for order 123.” The assistant opens the related
workflow in the chat. The workflow shows the order and lets the user select its lines.
Then it gets the carrier options and shows the final action for confirmation. Forms,
selections, and result views appear when the task needs them. The user stays in the
conversation while the application guides the user through the operation.

**The ambition.** The chat replaces the menu. A business application exposes its
operations as MCP tools. Any user can then do any of these operations with a description
of the task. The model finds the intent. The application changes that intent into the
correct screen. The screen already contains the data of the user and shows only valid
choices. A backend team should be able to supply a new operation as a tool definition and
a few lines of JSON. The team should not have to build a new page for it.

**Where this package stops.** The host owns the chat: its layout, its messages, the model
call, the history, and the auth. This package starts to operate at one point: the tool
call of the model. It gives back one thing: a wizard for that call.

```
user types ─▶ host chat ─▶ model ─▶ tool_use { name, input }
                                         │
                              <WizardRunner intent=…>   ◀── this package
                                         │  forms, pickers, result views, Back, confirm
                                         ▼
                         onDone(state) ─▶ host sends tool_result ─▶ model replies
```

- **One live call at a time.** When a new runner mounts, all older runners that are not
  finished freeze. Thus, the user cannot submit a form that the chat has moved past. Some
  tasks need several tools (example: find the order, then change its carrier). Such a task
  is one flow in `mcp-flows.json` or one procedure that the model builds. It is not a set
  of parallel tool calls.
- **Nothing writes until the user confirms.** Reads run automatically. Writes wait for a
  submit and a confirmation. Back is available until a write occurs.
- **The look is yours.** You can replace any piece of the runner (row picker, form, status,
  Back, frame). You can register your own field components. You can also build your own
  markup on `useWizard` (refer to "Customize the wizard"). The behaviour and the safety
  rules do not change.
- **Any chat, any model.** The intent is plain data (`{ tool_name, params }`). Thus, the
  same runner works behind Claude, another LLM, or a command palette with no model.
  `examples/shared/chat.ts` is one host that uses the Claude API. It shows how to close a
  call that the user abandoned. It also shows how to tell the model about a late finish.

#### Related inputs: help users choose valid values

After the correct functionality is available, the application must also collect inputs
that match the relationships of the backend. Example: a customer, an order of that
customer, and the lines of that order. Types alone do not describe these relationships.

This repo works around a gap in the MCP tool format. The `inputSchema` of a tool lists its
params and their types. But it does not show how a param relates to *other* tools.
Example: `get_order` needs a `customer_id`. But its schema does not say that the value
comes from `get_customers`. It also does not say that a user selects a customer by name
and that the UI must send the `id` of that customer. Without that link, a client can only
show a bare "customer_id" text box. Thus, you must write the relationships by hand here
as flows (`mcp-flows.json`).

MCP tool schemas cannot yet tell where the value of a param comes from (example:
`customer_id` ← `get_customers[].id`, shown by `name`). If they could, a client could make
that lookup field automatically, also for a single-step form. That would cover
approximately 80% of the uses of this repo. Multi-step flows would then be necessary only
for procedures that are really multi-step.

### Proposed extension: `x-source` on tool params

One optional keyword on each param in `inputSchema` tells which tool supplies the valid
values of the param. The LLM reads the keyword, calls that tool, and builds the form
(refer to "Generate a single-step form" below):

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

With this keyword, the LLM can change `get_order` into a single-step form. In this form,
`customer_id` is a searchable select. The select shows customer names and sends their
`id`. You do not have to write a flow for it.

- **Easy to ignore:** JSON Schema validators ignore unknown keywords. Thus, the keyword has
  no effect on other MCP clients and servers.
- **Same place as `_in`:** the generator already writes `_in` on each param.
- **Helps the LLM too:** the model sees which tool to call first. It does not have to guess
  an ID.
- **Where the data comes from:** One source is OpenAPI 3 Links, if the backend spec
  declares them. Another source is per-param annotations in the backend (example: Pydantic
  `Field(json_schema_extra={"x-source": {...}})`). The tool generator can copy these
  annotations through.

### Proposal: standardize tool-backed fields for in-chat forms

We recommend that OpenAI lead a shared MCP convention that declares where tool inputs get
their choices. OpenAI should do this together with the MCP community and other client
developers. MCP is a shared open standard. OpenAI could help to define the convention and
use it in ChatGPT. Then backend developers could describe a relationship one time and use
it again in all compatible chat clients.

OpenAI already documents [MCP Apps UI support in ChatGPT](https://developers.openai.com/plugins/build/chatgpt-ui)
and [extended forms](https://developers.openai.com/plugins/build/extensions). MCP Apps
connects tools to UI resources that show in the conversation. Extended forms collect
structured input. This proposal adds declarative relationships between tool inputs and
lookup tools. With these relationships, a client can generate common forms from that
metadata.

The proposed standard should define:

- **Choice sources:** the lookup tool, the row field that contains the submitted value,
  and the fields for labels that people can read.
- **Dependencies:** how a lookup uses another form field, when the choices load again,
  and how the client clears downstream selections after a parent changes.
- **Search and pagination:** how clients request filtered pages and know when the list
  ends. This includes a common contract for page, offset, or cursor pagination.
- **Client behavior:** optional capability negotiation, how to keep schema types and
  required fields, and a graceful fallback when a client cannot show these fields.

Example: A user could ask “Update the carrier for this order”. The user would then get an
in-chat form with the lines of the order, searchable carrier choices, and a confirmation
button. The client would get the choices and send their IDs to the existing update tool.
Developers would supply the schema relationships and business rules. A generic client
could then operate the common form controls. It would not need a separate custom widget
for each tool. The server would still authorize and validate the final operation.

The `x-source` examples here are a starting point for that discussion. The final keyword
and its placement should follow the extension process of MCP. Tests should show that the
same schema works in OpenAI and in another compatible client. The cursor support and the
capability negotiation above are proposed additions. At this time, this package supports
page/offset sources in its own `FormSpec`. It does not make ChatGPT interpret `x-source`
automatically.

### Suggested backend implementation

Start with one lookup, for example a customer selection for an order. Carry the metadata
of that lookup from the backend schema into the generated tool definition. The backend and
the generator are part of the host application. This package supplies the client-side
execution and the UI. `x-source` is a proposed convention for this integration. It is not
a standard MCP keyword.

**1. Declare relationships beside the backend parameter.** Add `x-source` to the schema of
the parameter in OpenAPI. For a body field, add it to the request-body property. Keep the
usual types, constraints, and required flags next to it. For an array of IDs, put
`x-source` on the array property. Keep the ID type under `items`.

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

The `$.order_id` dependency names another input in the same form. Include that field in
the form or in its initial values. Relationships should name the generated tool exactly.
An explicit annotation is safer than a guess from a field name that ends in `_id`.

**2. Expose lookup endpoints as ordinary tools.** Use an existing list endpoint again when
it returns the necessary IDs and labels. Example: `list_customers` could map to
`GET /customers?q=acme&page=1&limit=50` and return:

```json
{
  "items": [
    { "id": 42, "name": "Acme" }
  ]
}
```

Declare `q`, `page`, and `limit` in the `inputSchema.properties` of that tool, with
`_in: "query"`. The executor removes undeclared inputs. The client accepts a bare array,
or a top-level list under `items`, `data`, `results`, or `rows`. For all other shapes, the
`FormSpec` source names the path with `list` (example: `"data.customers"`). Return stable
scalar IDs with consistent types. Return only the row fields that the picker needs.

For large lists, support server-side search and limited page sizes. Use a stable sort with
a unique tie-breaker. Use 1-based pages or an offset. Return an empty list after the last
page. The current client uses the number of rows to find if more pages exist. It does not
read `total`, `has_more`, or cursor tokens. The form reads the capabilities of the source
tool from its schema. `x-source` (or the `source` of a form that an LLM builds) is only
necessary to correct that data:

| `x-source` key | Picker |
|---|---|
| `search: "q"` | A search box that calls the tool with `q=<text>`. Default: the tool's string param named `q`, `query`, `search`, `keyword(s)` or `term`; `false` for none |
| `paging: { "param": "page", "sizeParam": "limit", "size": 50 }` | "Load more" for the next page. Default: a `page`/`page_no` (or `offset`/`skip`, with a size) param plus `limit`/`per_page`/`page_size` at its `default` or 50; `false` for one request |
| `list: "data.customers"` | Where the rows are, when not the response itself or under `items`/`data`/`results`/`rows` |
| `filters: ["status", "created_from"]` | Which of the tool's params to offer as filters; `false` for none (default below) |

**Filters come from the source tool's own schema.** The picker shows filters above the
list to make the list smaller. It shows one filter for each param that the source tool
declares, except `search`, the paging params, and the params connected in `params`. The
schema of each param sets its filter type: an `enum` is a select, `format: "date"` /
`"date-time"` is a date / date-time input, an `x-source` param is a picker, and a boolean
is a checkbox. The picker skips object params. Example: a lookup into
`list_orders(q, page, status, created_from)` gets a status select and a date input, with
no entries in `x-source`. The picker does not send empty filters. If the tool also takes
params that are not filters (`sort`, `include`), list the params to show in `filters`.

**Scope comes from the form; what's missing is asked first.** Sometimes the source tool
takes a required param or a `*_id` param that the form already holds. This can be a field
or a prefilled value, such as the `business_id` of the wizard. In this case, the picker
sends the value and waits for it, as if you wrote
`params: { "business_id": "$.business_id" }`. Sometimes the source tool takes a required
param that the form does not hold. In this case, the form adds a field for that param
above the picker that needs it. The same thing occurs at each level up the chain (refer
to the next section). Explicit `params` always have priority. If a source tool requires
its search param (`search_orders(q)`), the picker lists nothing until the user types.

**The dependency graph.** `dependencyGraph()` maps each loaded tool to the tools that
supply its params. Forms and wizard steps use it in two ways:

- **Pickers for params.** A form built from a schema (a plain `{ tool_name }` call, or a
  wizard step) gives each supplied param a picker over its source tool.
- **Asking in order.** A refund needs an order. `list_orders` requires `customer_id`.
  `list_customers` requires `business_id`. The refund form shows business, then
  customer, then order. Each picker lists only the items within the selection above it.
  When the business changes, the form clears the customer and the order. Fields that the
  form adds in this way only scope the pickers. `executeTool` sends to the final tool only
  the params that the tool declares.

```ts
dependencyGraph()["create_order_refund"];
// [{ param: "order_id", source: { tool: "search_orders", value: "id", label: "" }, inferred: true },
//  { param: "reason", source: { tool: "list_refund_reasons", ... }, inferred: false }]
```

**What is declared and what is inferred.** All of the behavior above follows the tool
definitions. Exception: when a definition does not include an item, the framework infers
that item from param names:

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

Explicit `x-source` keys always have priority over inference. To link params only through
`x-source`, set the host flag. Then ids without `x-source` stay plain inputs:

```ts
configureMcpCore({ transport, strictSources: true });
```

Use strict mode when tool names do not follow one convention (example: an `owner_id` that
lists users, or two tools that both list orders). Also use strict mode when each link must
be possible to review in `mcp-tools.json`. In the default mode, examine
`dependencyGraph()` one time against your tools. Each `inferred: true` entry is a guess.
You can confirm the guess or replace it with `x-source`.

**3. Preserve the metadata during tool generation.** Resolve schema references before you
copy each input property. Keep `x-source`, enums, array item types, and required fields.
Attach the correct `_in` location. Emit the HTTP method and path in `_meta`. Add a
generator test. The test must make sure that the customer and order-line annotations stay
in `mcp-tools.json`. Do not edit the generated JSON by hand, because the next regeneration
removes those edits. Publish descriptions or response schemas that explain the lookup row
fields and the pagination. Then the LLM can build the matching `FormSpec`.

**4. Enforce the relationship on the server.** Apply the same authorization and tenant
filters to lookups and to the final operation. A lookup only helps the user to select a
value. When the server accepts an update, it must validate each ID. Each ID must still
exist, and the caller must have access to it. Each ID must also belong to the selected
parent (example: each `line_id` belongs to `order_id`). Reject invalid combinations before
a write occurs. Test a successful selection. Also test an ID from a different order or
tenant. Client-side dependency clearing cannot enforce this rule.

---

## 1. The three JSON files

All three files are in `public/`. The library loads each file at runtime from its registered URL.

### `mcp-tools.json` — what's callable (generated, do not hand-edit)

A script makes this file from the backend OpenAPI schema (`backend/scripts/generate_mcp_tools.py`).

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

`_in` (`path` | `query` | `body`) tells the executor where to put each param. `_meta`
controls the HTTP call.

`_meta` is optional. A plain MCP tool without `_meta` also works. The transport receives
`ToolRequest.tool` (the tool name) and `ToolRequest.input` (the declared params). The library
does not split these params into query and body. The `method` and `path` values are empty.
Use these values to send the call to an MCP server:

```ts
import { fromMcpResult } from "@zawmoelwin/mcp-view/core";

transport: (req) =>
  req.path
    ? httpRequest(req)                                                  // OpenAPI-backed tool
    : mcpClient.callTool({ name: req.tool, arguments: req.input })     // plain MCP tool
        .then(fromMcpResult),
```

Send the result of an MCP server through `fromMcpResult`:

- If the result has `isError: true`, `fromMcpResult` throws. Thus, the step fails and does
  not complete.
- If not, it returns `structuredContent`. If there is no `structuredContent`, it returns
  the text content, parsed as JSON. Thus, views and pickers get the data. Example: a
  picker shows the rows in `structuredContent.items`.

The package does not apply `fromMcpResult` automatically, because a REST response can
have its own `content` field.

A plain MCP tool can be a form option `source` only if it has the MCP annotation
`readOnlyHint: true`. The reason is that a plain MCP tool has no HTTP method to show that
it is read-only.

### `mcp-views.json` — which view renders a tool's result

This file maps a **tool name → a display spec**. An entry can be a fixed component, a generic
`display` kind + `config`, or a set of `rules`. The library selects a rule by the **response
shape**. It evaluates the rules *after* the tool returns. A special `_default` entry is the
fallback for the full registry. Thus, you do not have to register every tool.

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

**`component` vs `display`** — both are only **names that the UI adapter resolves to a component**.
`component` is your custom domain view. `display` is a generic kind that you can use again.
The framework supplies **no** view or display components. You must register them: put files
in the view folder, or give an overrides map. If the adapter cannot resolve a name, it uses a
built-in raw-JSON renderer.

**`when` shape DSL** (the library evaluates the rules from top to bottom; put the most specific rule first):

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

A flow is an ordered list of steps. The library gives a flow to the LLM as a **single
pseudo-MCP tool**. When the LLM calls this tool, the framework takes control of the UI and
runs the wizard.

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

**Reads vs writes.** `currentStep()` sets `readOnly: false` on a step if its tool can change
data. A tool can change data if it is not `GET` and does not have the annotation
`readOnlyHint: true`. Confirm these steps before you run them. `autoRun` has an effect only
on read-only steps. On a write step, the library ignores `autoRun`, and the step waits for a
click. Without this rule, a re-render or React StrictMode can run the step two times. The user
does not see the second run. A `POST` that only calculates (example: the rate quote above) can
run automatically. For this, its tool must have `"annotations": { "readOnlyHint": true }` in
`mcp-tools.json`. A read step also waits while a required input is missing. In this
condition, the step shows a form for the input.

**Model procedures read first and write last.** In a `{ procedure: [...] }` intent, every
step before the last step must be read-only. Searches and lookups get the data. The user fills
in the fields. Only the final step changes data, and the user confirms that step.
`buildWizard` rejects a procedure that has a write step in the middle. Flows that you write in
`mcp-flows.json` are trusted. These flows have no ordering rule.

Sometimes a user really must change data in the middle of a flow. Example: the user adds a
refund reason that does not exist yet. For this condition, list that tool in the host config:

```ts
configureMcpCore({ transport, allowMidFlowWrites: ["create_refund_reason"] });
```

The model can then put `create_refund_reason` before the final refund step. This step still
waits for the user to click. `readOnly: false` on its step tells your UI to confirm it.
This is a host setting and not a flag on the procedure, because the procedure comes from
the model. If the procedure could allow mid-flow writes itself, an injected prompt could add one.

**Reference syntax** — use these references to connect data between steps:
`$.<stepId>.(input | result | selection).<field>` · `$.params.input.<field>` for the flow's
entry params. A value that is not a `$.`-ref is a literal. If you do not map an input
explicitly, the library **copies it automatically by name** from the entry params.

**Submit → Next** is automatic. The button on the **last** step shows `submitLabel` (default
"Submit"). The button on each earlier step shows `nextLabel` (default "Next"). A single tool
is a one-step flow, so its button shows "Submit". The UI has no branches for this.

---

## 2. Setup (register once, on import)

The host app sets the JSON locations and a transport (core). It also sets the view folder (React).
Refer to `src/lib/toolRegistry.tsx`:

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

In Vue, the `McpView` plugin registers the views in the same way. It also makes `<McpToolForm>`
and `<McpWizardRunner>` available in each template. You can also import `ToolForm`/`WizardRunner`:

```ts
import { McpView } from "@zawmoelwin/mcp-view/vue";

createApp(App)
  .use(McpView, { viewModules: import.meta.glob("./mcp-views/*.vue", { eager: true }) })
  .mount("#app");
```

`configureMcpCore` resolves with `{ failed }`. This value contains the config URLs that the
library could not load. `configureMcpCore` never rejects, so you can safely call it without
`await`. A failed file gives empty data (no tools, views or flows). The library tries to load
the file again on the next load. Thus, show an error to the user instead of an empty app:

```ts
const { failed } = await setup;
if (failed.length > 0) showBanner(`Couldn't load ${failed.join(", ")}; retrying on next use.`);
```

If you configure the core again while a tool call loads its definition, that call
rejects. Retry the call after the new configuration completes loading.

### Authentication

Supply your own authentication function as `auth`. It receives the prepared payload and returns
**`{ header, payload }`**. The function can get credentials and add timestamps or other fields.
It can also reorder, serialize and sign the payload according to the protocol of your server.
Synchronous and asynchronous functions both work. The library does not require a session,
a cookie, browser storage, or a specific authentication scheme.

Before the library calls `auth(payload, { tool, method, path, query, idempotencyKey })`, it
fills and encodes the path. It also puts the declared inputs into query or body. The first
argument is the request body, or `null` if there is no body. The second argument gives
context for schemes that also sign the method, path, query or `Idempotency-Key`. The
`Idempotency-Key` is present only when the call has one. `tool` is the name of the tool.
A plain MCP tool has an empty `method` and `path`. Thus, a signer for your HTTP API can skip
a plain MCP tool with `if (!request.path)`.

```ts
import { configureMcpCore } from "@zawmoelwin/mcp-view/core";
import { userAuth, sendRequest } from "./server"; // supplied by your application

await configureMcpCore({
  auth: userAuth,
  transport: (request) => sendRequest(request),
});
```

Immediately before the transport call, the framework runs an `authHook()` for each call.
This hook captures the prepared payload and wraps your function. The flow is equivalent to this code:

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

You write `userAuth`. The framework creates and calls `authHook()` for each tool
request. If necessary, your function also receives method, path, and query as its second
argument. You control how to get credentials, add fields, sort, sign, and serialize.
The framework only makes sure that the result contains `header` and `payload`.
Then it forwards both values without changes.

If authentication does not change the payload, return the payload without changes:

```ts
auth: async (payload) => {
  const header = await getHeaders(payload); // your application's function
  return { header, payload };
},
```

If your server requires a changed or specially ordered payload, prepare and sign
the final representation in the hook:

```ts
auth: async (payload, request) => {
  const finalPayload = preparePayload(payload); // add fields, order keys, or serialize
  const header = await signPayload(finalPayload, request);
  return { header, payload: finalPayload };
},
```

`getHeaders`, `preparePayload`, and `signPayload` above are application functions. The
library does not supply a signing algorithm. For calls without a body, keep `null` unless
your server explicitly requires a payload.

The returned `header` becomes **`ToolRequest.headers`**. The returned `payload`
replaces **`ToolRequest.body`**. The transport receives these final values directly.
There is no separate `request.auth` field. Return the header value that your network client
expects. Always return the final payload. The library generates the result for each tool
call, including dropdown searches and pagination. It does not cache the result or filter it again.

Header and payload values have the type `unknown`. Their formats belong to your
application and network client. A payload can be an object, a serialized string, an array,
binary data, or another value that the client supports. The library keeps these values
without changes. You can return a string to control exact ordering or formatting. In this
case, the transport must send that string directly and must not serialize it again.
For a JSON-only API, a fetch-based transport can process its body as follows:

```ts
body: body === null ? undefined : typeof body === "string" ? body : JSON.stringify(body),
```

The transport must also forward `headers` to its HTTP client. A signature can include
the full URL or the query encoding. In this case, use the same representation in the signer
and the transport. The core supplies the resolved path and the structured query. It does not
supply a final network URL.

If your auth function throws, rejects, or does not return its required fields, the tool call
rejects. In this case, the library does not call the transport.
If you configure the library again while authentication is pending, the old tool call also rejects.
Downloads of configuration files continue to use ordinary `fetch`. This callback applies
to tool calls and does not change those downloads. A download can return 200 without
its key (`tools`, `views` or `flows`). Example: a gateway returns `{"error":"unauthorized"}`.
The library counts this download as failed and tries it again on the next load. If the files
need credentials, import them and give them inline instead of as URLs.

If the HTTP client of the host already manages authentication, do not set `auth`. Continue to
use that client through `transport`. The library then uses the original body and adds no headers.
The host application controls how to get and store credentials. It also controls token refresh
(when applicable) and the retry policy.

#### Expired tokens: retry with `reauth()`

The library calculates the headers and signature one time, before the transport runs.
Thus, if a transport retries after a 401, it must not send `req` again without changes.
The token, timestamp or nonce in `req` is stale. The second argument of the transport has
`reauth()`. This function runs `auth` again on a newly built payload. It returns the
`{ headers, body }` to send again:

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

Pickers and auto-run steps call `auth` immediately when they are shown. Thus, several calls
can get an expired token at the same time. Make these calls wait on one refresh promise.
Do not let each call start its own refresh. Without `auth`, `reauth()` returns the original
body and no headers. If the transport does not retry, the error goes to the form or picker.
The user can then retry there. Each retry runs `auth` again and keeps the same idempotency key.

#### Cancelling calls: `signal`

To cancel a call, pass an `AbortSignal`: `executeTool(name, input, { signal })`. The signal
goes to `auth` (as `request.signal`) and to the transport (as `context.signal`). Pass it on to
your HTTP client also. After the signal aborts, `executeTool` rejects with the reason of the
signal. This is also true if the transport ignored the signal and resolved later. Thus, a late
result cannot arrive after a logout or a user switch.

The library also cancels its own calls. The option picker cancels a page when a newer
search or parent change replaces it. `WizardRunner` cancels its calls when it unmounts.
On logout or a user switch, unmount (or re-key) the runners and forms. For the calls that you
make yourself, abort their controller.

### JavaScript runtimes and mobile apps

The core does not use `window`, `document`, or browser storage APIs. A mobile JavaScript
app can supply its own `auth` function and `transport`. These functions can use the
network client, the secure storage, or the native SDK of the platform. Import
`@zawmoelwin/mcp-view/core` to use execution, form option loading, and wizard state
without a web UI adapter.

`tools`, `views`, and `flows` each accept a URL or the data itself. If you give the data
(for example, JSON bundled with the app), the core does not use `fetch`:

```ts
import tools from "./mcp-tools.json";
configureMcpCore({ tools: tools.tools, views: {}, flows: {}, transport });
```

The core loads URLs with the global `fetch`. In a runtime without a browser page origin,
use absolute URLs. Do not use the default `/mcp-*.json` paths.

The supplied React and Vue result views show HTML elements. A native mobile UI needs an
adapter. The adapter shows `currentStep()` and `FormSpec` with native controls. It sends
completed steps back through `advanceWith()`. A mobile WebView can use the web adapters.

#### Mobile example

Configure the core one time during application startup. Do this before you open your
native screens. In this example, your mobile application supplies the functions
`getAuthData` and `mobileRequest`. They can use native secure storage, a credential
endpoint, or an SDK. Their implementation depends on your server. `getAuthData` returns
`{ header, payload }`. `mobileRequest` receives the complete `ToolRequest` with the final
`headers` and `body`. It sends those values to the actual network call.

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

The URLs above must serve the configuration JSON through the `fetch` of the runtime. Set
them to your own endpoints. The core passes the `_meta.path` of a tool to `mobileRequest`.
That function owns the API base URL and the network handling for tool calls.

After `initializeMobileMcp()` resolves, a native screen can use the controller that
follows. This example assumes that your tools JSON declares `get_order` with an integer
`order_id`.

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

Create a controller with `createOrderScreen(renderWizard, renderSubmission)` when you
open the native screen. Its submission callback includes the state update. Thus,
overlapping calls cannot advance the workflow two times. `controller.run(values)` starts
a submission. If you make a call while a submission is pending, the call rejects with
`SubmissionPendingError` and sends nothing. Disable your controls while `pending` is true.
This prevents a new submission from the user. Handle rejections in the event handler of
your screen. `renderSubmission` also receives the error and the pending status. Use them
to show the error and to disable controls.

In `renderWizard`, read `currentStep(state)`. Show `step.form.fields` with native
controls. Prefill them from `step.inputs`. Use `step.action.label` for the submit button.
Validate the native inputs, then call `controller.run(values)`.
When `state.status` becomes `"done"`, show `state.context.get_order.result`.
Disable submission while the call is pending. Show rejected errors in the screen.
For multi-step flows, show `selectFrom` with a native picker. Pass the selection to
`advanceWith(state, { selection: chosen }, step.stepId)`.

---

## 3. Common tasks

### Render a tool's result

`getToolDisplay` selects the view from the (expanded) `mcp-views.json` entry
*after* the response is known. It passes `config` through:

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
2. Add this entry to `public/mcp-views.json`: `"some_tool": { "component": "FooToolView" }`.

No more steps are necessary. The glob finds the new view. You do not edit the framework
or the setup.

### Generate a single-step form (`x-source`)

The LLM builds the form. `ToolForm` only shows it. For each param, the LLM reads the type
and any `x-source`. Then the LLM calls the source tool and decides the field type.
Example: an array of IDs becomes a `multiselect`, and an enum becomes a `select`. Other
types follow the same method. The LLM uses human-readable labels. It sends the result as
a `form` intent:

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

**Inline `options` vs `source`:** The browser searches and pages inline options.
Use `source` when the list is too long to put inline. Also use `source` when the list
depends on another field. The UI calls the tool with the search text (only if `search` is
set) and the page (only if `paging` is set). The UI fetches the options again when a
`$.field` in `params` changes. This clears the stale selection. `value` and `label` accept
dotted paths (`"customer.id"`). `label` can also be a template. Example:
`"{sku} · {customer.name}"`. The rows can be the response itself, or they can be under
`items`/`data`/`results`/`rows`. If they are not, set `list` to their path. Example:
`"list": "data.customers"`. `paging.style` is `"page"` (1-based, the default) or
`"offset"`. The `"offset"` style needs `size`.

A `source` tool must be read-only. This means that `_meta.method` is `GET`, or that the
tool has the MCP annotation `readOnlyHint: true` (for example, a `POST /search` endpoint).
Options load immediately when the form shows, without a click. Thus, a manipulated
`FormSpec` must not be able to start a write. `loadOptions` refuses other tools, and the picker
shows the error.

Values in `initial` that have no matching field are still submitted. Example: params that
the model put in the intent. Thus, `ToolForm` shows them as read-only values under
"Also sent". The user sees all the values that the call will receive.

The labels in the spec come from the model. Thus, you cannot trust them to describe the
action. Example: a refund can have the label "Search". `ToolForm` always shows the real
tool name and its description from `mcp-tools.json`. For a tool that is not read-only,
the first submit asks for confirmation. The second submit runs the tool. If the user edits
a value, the form removes the confirmation. Pass `confirmWrites={false}` to skip this
confirmation.

After a successful submit, the form locks and shows "Submitted". Thus, a second click
cannot repeat the action. After a failed submit, the form stays editable for a retry.
Pass `allowResubmit` for forms that must run more than one time, such as a search.

`onSubmit` also receives an `idempotencyKey`. Pass it to `executeTool`. The key reaches
the transport as `ToolRequest.idempotencyKey`. The transport can then send it as an
`Idempotency-Key` header. The key stays the same when the user retries after a failure.
The key changes when the user edits a value. Thus, the backend can store the keys that it
processed and ignore repeated requests. This covers cases that the client cannot see:
a request that reached the server before the network failed, transport retries, or a
second tab. For calls that are not form calls, create a key with `newIdempotencyKey()`.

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

If you change the contents of `spec` or `initial`, the form resets. This includes its
option lists and JSON editors. If you recreate equivalent objects, the form keeps the edits.

`ToolForm` disables its fields and submit button while `onSubmit` is pending. This
prevents overlapping submissions. Return or await the actual request promise from
`onSubmit`. Then the form stays disabled until the request finishes. After the request,
the form enables the controls again. Rejected or thrown errors appear in the form. The
form keeps the entered values for a retry.
`ToolForm` uses the shared core submission controller. Refer to the description below.

#### Your own field components

`ToolForm` (and thus `WizardRunner`) shows each field with a built-in input. To use the
components of your design system, register them by field type. Types that you do not
register keep the built-in components:

```ts
configureMcpReact({ viewModules, fields: { multiselect: MyMultiSelect, select: MySelect } });
// Vue: app.use(McpView, { viewModules, fields: { multiselect: MyMultiSelect } })
```

Each component gets `FieldComponentProps`. The capability flags come from the `source` of
the field (from `x-source` or the LLM). Thus, a component does not need to know the tool:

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

Registered components replace the built-in components in all locations where a form
shows: `ToolForm`, and each form step of `WizardRunner` (schema-built or LLM-built).
A wizard `select` step selects rows from the result of an earlier step. This step keeps
its own list and does not use the registered components.
`__tests__/field-registry.test.tsx` runs a complete host setup. The setup has text,
integer, select and multiselect components with search, "more" paging and a status filter.

`load` calls only read-only tools. A change to a field still clears the fields that depend
on it. Pass `signal`. Abort it when a newer search replaces a request.

#### Without the LLM: `schemaToFormSpec(tool)`

For a plain `{ tool_name }` call, build the form from the `inputSchema` of the tool
instead:

```tsx
import { getMcpToolByName, schemaToFormSpec } from "@zawmoelwin/mcp-view/core";

const spec = schemaToFormSpec(getMcpToolByName(intent.tool_name)!);
<ToolForm spec={spec} initial={intent.params} onSubmit={...} />
```

Each param becomes a field. A param with `x-source` becomes a `select` (`multiselect` for
arrays) that loads its options from the source tool. `enum` (or `items.enum`) becomes
inline options. `integer` / `number` / `boolean` becomes that type.
`format: "date"` / `"date-time"` becomes `date` / `datetime`. `object` and other arrays
become `json`. All other params become `text`. `schemaToFormSpec` copies `required`,
`title` (label), `description` and `default` to the field. It also copies the limits
`minimum`, `maximum`, `minLength`, `maxLength` and `pattern`. There is no LLM to select the
row fields. Thus, `x-source.value` defaults to `"id"`, and `label` defaults to the value
field. Set `label` (a field or a `"{code} · {name}"` template) to get readable options.
`schemaToFormSpec` copies `x-source.search`, `paging` and `list` without changes. Fields
come in dependency order. Example: a field whose `x-source.params` reads `$.order_id`
comes after `order_id`. Thus, the user selects the order before its lines.
`sortByDependency(fields)` does this for any field list. To remove params that you do not
want to show (for example, `cursor`, `limit`), filter `spec.fields`.

**Validation.** Before the confirm step, both `ToolForm`s check each value that they will
send (`validateValues(spec, values)`). This includes hidden prefills. The check uses the
tool's own schema, in this order:

1. The required list of the schema.
2. The type of each param. An integer must be a whole number. A number must be finite.
3. The limits.

The schema has priority over the spec. Thus, a model-built spec cannot change a type or
remove a limit. The check skips a value that is absent. It checks an empty string that the
form will send.

Before the form shows, `withRequiredFields(spec, initial)` makes the spec agree with the
schema:

- A field whose type cannot hold the param's type gets the schema's type. Example: an
  integer that the model labels as text.
- A param that the schema requires is also required in the form.
- A required param with no field and an empty prefill (`null`, `""`) gets a field.

A required checkbox starts as `false` (`initialValues(spec, initial)`). Thus, the user
can submit it without a change.

`currentStep()` already does this for wizard steps. Thus, it is rarely necessary to call
`schemaToFormSpec` yourself.

For other UI frameworks, the logic is in the core: `loadOptions(source, values, { search, page })`,
`dependsOn(field)` and `missingDeps(field, values)`.

### Run an intent in chat: `WizardRunner`

Give each tool call from the model to `WizardRunner`. For each step, the runner decides
to show a form or a view. It runs the tools. It shows each result with its view from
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

Inputs that come from an earlier step (`"order_id": "$.order.result.id"`) are fixed. The
form shows them as read-only values under "Also sent". It does not show them as editable
fields. Values that the model put in the intent stay editable. If a procedure writes
before its last step, the runner refuses it. The runner then shows an error in place of
the wizard. `onDone` fires one time, when the last step completes. The runner has no
cancel button and no chrome. Show these items around the runner.

**Newest wins.** When a runner mounts, older runners that are not finished freeze in
place. Their inputs and buttons are disabled. They show a message that a newer request
replaced them. Thus, the user cannot submit a form that the chat has moved past. A
request that is already in flight still completes. You do not need to write code for
this. This behavior assumes one live tool call at a time. Turn off parallel tool use in
your model call. When a task needs several tools, tell the model to call a flow or a
procedure instead.

The runner cannot see your chat. If the user only types a message and does not finish
the wizard, the runner stays live. Close the tool call for the model, because the API
needs a result before the next message. If `onDone` fires after this, tell the model that
the write occurred. Do not ignore a late `onDone`. `examples/shared/chat.ts` does both.

**Back.** The runner builds the full wizard at the start. Nothing changes data until the
user sends the last step. Thus, the user can go back. A Back button returns to the
previous step that the user answered. That step shows the answer of the user (the form
values, or the selected row). The wizard skips the steps that ran automatically. It runs
them again on the way forward, with the changes from the user. The wizard removes the
later steps, and their reads run again. Back is not available past a step that already
wrote (a mid-flow write in `allowMidFlowWrites`). A second run of that step would write
two times. Back is also not available after the user sends the last step.

In Vue, the same component takes the same props. You can also use `@done` and `@submit`
for `onDone` and `onSubmit`:

```vue
<McpWizardRunner :key="block.id" :intent="{ tool_name: block.name, params: block.input }"
  @done="(state) => sendToolResult(block.id, resultForModel(state.context))" />
```

### Customize the wizard

The JSON files set what a wizard does. You set how the wizard looks, in four layers. All
layers keep the safety rules of the wizard:
automatic steps are only reads, and each runs one time. Writes run only on submit and after
confirmation. Back never goes past a write, and never operates during a submit. A stale
result never goes into the wizard. `onDone` fires one time.

| You want to change | Use | Code you write |
|---|---|---|
| How a tool's **result** looks | A view in `mcp-views/`, chosen in `mcp-views.json` | One component per display |
| How a form **field** looks (your design system's combobox, date picker…) | `fields: { multiselect: MyPicker }` | One component per field type |
| A **piece of the wizard**: its frame, row picker, form, loading/error, Back | `wizard: { Frame: MyFrame }`, or the `components` prop | One component per piece |
| **All of it**: a stepper, a modal, your own layout | `useWizard(intent, { onDone })` | The markup, none of the rules |

**1. Results.** A step shows the result of its tool with the view that `mcp-views.json`
selects. Example: `"get_order": { "component": "OrderDetailToolView" }`. You can also
use `rules` by shape (`when: "empty"`, `"array"`). A flow step can name a view directly
(`"view": "card-grid"`). A view gets `{ toolName, input, result, config }`. Refer to
"Add a new view". One view can show the results of several tools if it checks the shape.
Example: `examples/*/src/mcp-views/OrderDetailToolView` shows an order. It also shows a
refund receipt (`{ refund_id, … }`) in a different branch.

**2. Fields.** Register a component for each field type (refer to "Your own field
components"). Every form then uses that component: `ToolForm`, and each form step of a
wizard, schema-built or model-built. For a paged list, put every page request under one
guard. This includes the first page and each "Load more" request. Thus, a page that
arrives after a change to the search or to a parent field cannot go into the new list:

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

`examples/react-app/src/fields/TagPicker.tsx` (and `TagPicker.vue`) is a full
multiselect. It has chips with remove buttons, search, and filters. It shows "Choose …
first" while `missing` is not empty. It also has Load more, and loading and error states.

**3. Pieces of the wizard.** `WizardRunner` has five pieces. You can replace each piece
for the full app or for one runner. The prop has priority over the app-wide pieces:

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

A replaced `Form` must keep its own submission guard (`createSubmission`, below). It must
send one idempotency key for each set of values, and use the same key again on retry. In
Vue, the pieces get the same props (`onPick`, `onSubmit`, `onRetry`, `onBack` as function
props). `Frame` also gets a default slot. `examples/*/src/wizard/StepFrame` replaces the
frame with a "Update Order Carrier · step 2 of 5" header. It keeps all the content inside.

The rows of a `select` step show its `label` template (`"{carrier} · {price} EUR"`, or
the path of one field). If the step has no template, each row shows the first of `label`,
`name`, `title`, …, `sku`, `id`. Model procedures can also set `label` on a step.

**4. Everything.** `useWizard` is `WizardRunner` without the markup. It has the same
behaviour, but you write the markup. Both `useWizard`s use `createWizardController` from
core. For a different framework, or for no framework, use that controller directly.
Refer to "Porting to another UI framework".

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

Mount one component for each tool call, with the tool call as its key, as with
`WizardRunner`. A new intent needs a new component. In Vue, `useWizard` returns a
reactive object. Read its fields in the template or in `computed`.

**Vue.** Vue uses the same pieces and controller, in Vue syntax. Put `useWizard` in
`setup()`. The controller is reactive, so read its fields in the template:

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

Replaced pieces work the same way, with Vue components. To replace a piece for the full
app, use `main.ts`:

```ts
import StepFrame from "./wizard/StepFrame.vue";

app.use(McpView, {
  viewModules: import.meta.glob("./mcp-views/*.vue", { eager: true }),
  wizard: { Frame: StepFrame },   // the example: a "step 2 of 5" header
});
```

To replace a piece for one runner, use the same `components` prop:
`<McpWizardRunner :components="{ SelectStep: CarrierCards }" />`.

To control the steps yourself, or to use a different framework, use the core directly:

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
selects from a fixed list and returns typed values. It does not chat or analyse data.
This is sufficient for apps that only run MCP tools, open wizards or menu links, and
show pre-written reports:

1. The backend gives the model the message of the user and the choices: real tools,
   `getFlowsAsTools()`, and report tools.
2. The model returns an intent. Example: `{ "tool_name": "sales_report", "params": { "month": "2026-10" } }`.
3. The client runs the intent with `buildWizard(intent)` and `executeTool`. It shows the
   result with `getToolDisplay`. The tables and charts come from `mcp-views.json`, not
   from the model.
4. The result stays on the client. With an LLM, the result goes back into the chat
   history, so that the model can analyse or chart it. A decision model never reads the
   result, so do not send it.

Use `keepResultsLocal` to set this mode. Send the results through `resultForModel()` in
your chat code. Thus, the same code works in both modes:

```ts
configureMcpCore({ transport, keepResultsLocal: true });   // decision-model mode

const result = await executeTool(step.toolName!, values);
render(getToolDisplay(step.toolName!, result));             // always shown to the user
const forModel = resultForModel(result);                    // undefined when kept local
if (forModel !== undefined) history.push({ role: "tool", content: forModel });
```

When the results stay local, report data never goes to the model provider. Also, the
size of the requests does not increase with the size of the results. The disadvantage:
questions about the data ("which region dropped most?") need a pre-written report tool or
an LLM.

### Advertise flows to the LLM (pseudo-MCP)

```ts
import { getFlowsAsTools } from "@/lib/mcp-framework/core";

// feed [...realTools, ...getFlowsAsTools()] to the model.
// Each flow appears as one tool (name + description + entry params); the LLM "calls" it
// like any tool, and buildWizard() hijacks it into the multi-step UI.
```

### Guard submissions in Vue and custom UIs

`createSubmission(action, onChange?)` makes a guard for one form or workflow. Its
`run(...args)` method runs the action one call at a time. If a call occurs while a
different call is pending, the new call rejects with `SubmissionPendingError`. It sends
nothing. Thus, the guard never tells a second caller with different values that their
values were saved. The guard does not change `state.error` for this rejected call. After
the pending call settles, the guard allows a new attempt. The guard is the last
protection. The UI should also prevent the second attempt. Disable the controls with
`state.pending`, as `ToolForm` does. Failures reject the promise and show in
`state.error`. The guard also sends the pending status and the errors to `onChange`. Put
the full operation inside the action, including the change to the wizard state. Keep the
controller for the full life of that form.

The React `ToolForm` uses this controller internally. React and Vue both supply
`useSubmission(action)` for your own form markup. It has the same `run` method and a
reactive `state`. Example:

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

Use a different controller for each independent form or workflow. Direct `executeTool`
calls stay independent. The library does not merge identical API requests globally.
`advanceWith` rejects contributions to a completed wizard. A new workflow needs a new
wizard state. When the current state is done, prevent all other network calls.

---

## 4. Public API

**`core/`** (agnostic)
- `configureMcpCore(cfg)` → `Promise<{ failed: string[] }>`, `getCoreConfig()`, `resultForModel(result)` — optional `cfg.auth(payload, request)` returns `{ header, payload }`
- `loadMcpTools()`, `loadMcpViews()`, `loadMcpFlows()`
- `getMcpToolByName(name)`, `getViewEntry(name)`, `getFlow(name)`, `getFlows()`
- `resolveView(toolName, result)` · `matchWhen(result, when)` · `extractList` · `isEmptyResult` · `safeStringify(value)`
- `executeTool(toolName, input, { idempotencyKey?, signal? })` — the transport gets `(request, { signal, reauth })`
- `fromMcpResult(result)` — an MCP `CallToolResult` as data; throws on `isError`
- `createSubmission(action, onChange?)` → `{ state, run }` — shared per-form/workflow submission guard
- `SubmissionPendingError` — rejected by `run()` while an earlier submission is pending
- `newIdempotencyKey()` — key for one submission; pass to `executeTool(name, input, { idempotencyKey })`
- `schemaToFormSpec(tool)`, `initialValues(spec, initial)`, `validateValues(spec, values)`, `withRequiredFields(spec, initial)`, `fieldComponentProps(field, values, onChange)`, `sourceFilters(source)`, `resolveSource(source, scope)` / `resolveSpec(spec, initial)`, `missingFilters(filters, values)`, `searchRequired(source)`, `dependencyGraph()` / `paramSource(tool, param, prop)`, `toDateInput` / `fromDateInput`, `sortByDependency(fields)`, `loadOptions(source, values, { search, page })`, `dependsOn(field)`, `missingDeps(field, values)`, `isReadOnlyTool(tool)` (forms)
- `itemLabel(row, template?)` — how a row reads in a list (select steps, pickers)
- `createWizard(flow, params?)`, `currentStep(state)`, `advanceWith(state, contribution, stepId?)`,
  `goBack(state, stepId?)`, `previousPick(step)`, `resolveStepInputs(step, ctx)`, `isDone(state)`
- `buildWizard(intent)`, `flowToTool(name, flow)`, `getFlowsAsTools()`,
  `isFlowTool(tool)`
- `createWizardController(intent, { onDone? })` → `{ get, subscribe, start, stop, retry, submit, pick, back }` — the wizard's behaviour with no UI framework (what `useWizard` wraps)
- `createFormGuard(onSubmit)`, `createFormController({ spec, initial?, confirmWrites?, allowResubmit?, guard })` → `{ get, subscribe, setField, submit, cancelConfirm }` — `ToolForm`'s behaviour with no UI framework
- types: `FlowDef`, `FlowStep`, `StepDescriptor`, `WizardState`, `McpIntent`, `Transport`, `AuthProvider`, `AuthResult`, `SubmissionState`, …

These items are deprecated. The library keeps them for compatibility:
`getViewKey(toolName)`, `isFlowIntent(name)`, and the `groups` / `fallbackView` config
options. Use `resolveView` / `getFlow` instead.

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

The behaviour is in `core/`. An adapter only binds it to the framework and draws the
markup. The React and Vue adapters do this, and each binding is approximately 15 lines.

1. **The wizard.** Bind `createWizardController(intent, { onDone })` to your framework:

   ```ts
   const wizard = createWizardController(intent, { onDone });
   const off = wizard.subscribe(() => render(wizard.get()));
   wizard.start();            // on mount
   // the UI calls wizard.pick(row), wizard.submit(values, { idempotencyKey }),
   // wizard.back() and wizard.retry()
   wizard.stop(); off();      // on unmount
   ```

   `get()` returns a snapshot with the same fields as `WizardController`. It is a new
   object after each change. Thus, you can compare it by identity (React uses
   `useSyncExternalStore`, Vue uses a `shallowRef`). The controller keeps the safety
   rules. Automatic reads run one time, and never as a write. `stop()` cancels calls. A
   late result applies only to its own step. Back is not available past a write or while
   a submit runs. `onDone` fires one time. An older wizard that is not complete freezes.
   `start()` after `stop()` continues the wizard (React StrictMode does this).
2. **The form.** Make one `createFormGuard(onSubmit)` for each form slot. Then make a
   `createFormController({ spec, initial, guard })` for the form. When the spec or the
   prefill changes, make a new controller with the same guard. Thus, a submit in flight
   still blocks a second submit. The controller clears dependent fields, validates
   against the tool's schema, asks for confirmation before a write, and keeps one
   idempotency key for each set of values.
3. **The views.** Make a registry that maps component **names** to the components of
   your framework (`createRegistry()` in `core/registry.ts`). Use
   `resolveView(toolName, result)` from core to get the name.

Refer to `react/wizard.tsx` and `vue/wizard.ts` (`useWizard`), and to `react/form.tsx` and
`vue/form.ts` (`ToolForm`), for complete bindings. `examples/svelte-app/src/mcp/` is a
complete adapter for Svelte, which the library does not ship: the wizard, the form, the
picker, the inputs and the view registry, in five files.

---

## Tests

The tests are in `__tests__/`. The core tests cover the wizard, dispatch, display
resolution, execution, and option loading. `react-form.test.tsx` tests the form in jsdom.

```bash
npm test
```
