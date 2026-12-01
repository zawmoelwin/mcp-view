# Examples

The same chat app twice, once on the React adapter and once on the Vue adapter, over one
fake backend. Each tool call in the chat is rendered by `WizardRunner`: a read shows its
view, a write shows a form, and a flow or procedure runs step by step.

```bash
cd examples && npm install
npm run dev:react            # http://localhost:5199
npm run dev:vue              # http://localhost:5200
CLAUDE=1 npm run dev:react   # chat with Claude instead of the regex stand-in
```

Node 22.18 or later. The dev servers read the library from its source (`../core`,
`../react`, `../vue`), so library edits show up without a build. `npm run typecheck` and
`npm run drive` use the built library: run `npm run build` in the repo root first.

## What the app is made of

The library needs three things from you, and the example has nothing else:

| You write | Here | What it is |
| --- | --- | --- |
| Setup | `shared/mcp.ts` | `configureMcpCore` with the three JSON files and a transport |
| Views | `*/src/mcp-views/` | One component per display; the file name is the name `mcp-views.json` uses |
| Tool calls | `*/src/App.*` | `<WizardRunner intent={…} onDone={…} />` for each one |

Optional: `*/src/fields/TagPicker.*` is a custom multiselect, registered in `main.*`
with `fields: { multiselect: TagPicker }`. Every multiselect in every form uses it.
`*/src/wizard/StepFrame.*` replaces the wizard's frame, registered with
`wizard: { Frame: StepFrame }`: flows get a "step 2 of 5" header, and everything inside
stays the default. The flows' `select` steps name their rows with `label` templates
("DHL Express · 9.4 EUR · 1 days"). See "Customize the wizard" in the root README.

The rest is the demo: `shared/backend.ts` is the fake backend (the transport the apps and
the driver share), `shared/chat.ts` is the chat (chips, the regex stand-in, the Claude
loop), and `fixtures/` holds the three JSON files, served as both apps' public dir.

## Try it

Each chip sends a fixed intent, so every feature can be tried without a model:

| Chip | Intent | What happens |
| --- | --- | --- |
| read → view | `get_order` | The read runs at once; `mcp-views.json` picks `OrderDetailToolView` |
| read → list | `search_orders` | `when: "array"` picks the `card-grid` display |
| no results | `search_orders` | `when: "empty"` picks the `empty` display |
| write → form | `create_order_refund` | A form built from the schema; `reason` is a picker over `list_refund_reasons`; Submit asks to confirm |
| pickers: business → customer → orders | `send_customer_notice` | See below |
| flow with Back | flow `update_order_carrier` | Loads the order, pick lines, carriers are quoted for them, pick one, confirm. **Back** returns to the lines with the picks kept |
| flow → form | flow `refund_order` | Shows the order, then the refund form |
| flow: search → pick → refund | flow `refund_from_search` | Searches orders, the user picks one, then the refund form for that order. Several tools composed as one call |
| model procedure | `{ procedure: [...] }` | A search, then the carrier form; the order is a picker over `search_orders` |
| refused procedure | `{ procedure: [...] }` | Writes before its last step, so it's refused |

**Pickers.** The intent for `send_customer_notice` names only the tool. Its form is
built from the tool definitions:

- `customer_id` has an `x-source` on `list_customers`, which requires `business_id`. So the
  form first asks for the business, using the picker from `business_id`'s own `x-source`.
- The business and customer lists page 5 at a time ("Load more"), have a search box, and
  the customer list has status and "Joined after" filters. None of that is in `x-source`:
  it comes from the list tools' own params (`q`, `page`, `per_page`, an enum, a date).
- `order_ids` is a multiselect, so it uses the host's TagPicker. Its source,
  `search_orders`, takes `customer_id`, so it lists only the chosen customer's orders.
- The POST sends only the tool's own params; the business was only for narrowing.

Open `?strict` (e.g. `http://localhost:5199/?strict`) to turn off pickers matched by
name: the "model procedure" order then becomes a plain number input, because
`update_orders_carrier.order_id` has no `x-source`.

The sidebar lists the tools the model sees and every request the library built.

## Chatting with Claude

With `CLAUDE=1`, the dev server answers `/api/chat` (`vite-shared.ts`) by calling Claude
with the conversation and the tools, so the API key stays on the server. The SDK finds
credentials the usual way: `ANTHROPIC_API_KEY` or an `ant auth login` profile. The loop,
in `shared/chat.ts`:

1. `modelTools()` turns `mcp-tools.json` plus `getFlowsAsTools()` into Messages API tools
   (plain JSON Schema: the library's `_in` and `x-source` keys are left out).
2. A `tool_use` from Claude becomes `{ tool_name: name, params: input }`, and the chat
   renders it with `WizardRunner`. The model may leave params out: the form asks for them.
3. `onDone` sends `resultForModel(state.context)` back as the `tool_result`, and Claude
   replies. If the user types something else first, the open call gets an error result;
   if they then finish that wizard anyway, Claude gets a note with its result. A new tool
   call freezes the older unfinished wizards (the library does that by itself).

## The driver

`npm run drive` runs the same calls without a browser: it serves `fixtures/` over HTTP,
configures the core with the shared fake backend, and prints the advertised tools, view
resolution, each wizard step and the requests built. Use it to see runtime behaviour
after a change to `core/`.
