# Examples

Two chat apps that render MCP tools through this library, against the same fake backend:
`react-app` uses the React adapter, `vue-app` uses the Vue adapter. Same fixture configs,
same fake transport, same chat shell — so anything that differs is the adapter's doing.

```
examples/
  fixtures/          the three JSON configs (copied into each app's public/ dir)
  react-app/         Vite + React demo
  vue-app/           Vite + Vue demo
  scripts/drive.mjs  browserless driver: runs the same calls and prints what the library produced
```

## Setup

The core reads `dist/`, so build the library first. `package.json` links it with
`"@zawmoelwin/mcp-view": "file:.."`.

```bash
npm install && npm run build      # repo root: build dist/
cd examples && npm install        # links the workspace, adds vite/react/vue
```

## Run

```bash
npm run dev:react   # http://localhost:5199
npm run dev:vue     # http://localhost:5200
npm run typecheck   # tsc for the React app, vue-tsc for the Vue app
npm run build       # production builds for both
npm run drive       # no browser, no framework: sections 0–11 below
```

Both apps advertise a `CHIPS` row above the chat. Each chip sends a fixed message plus the
`McpIntent` a model would produce for it, so clicking one drives one path:

| Chip | Intent | What the library produces |
| --- | --- | --- |
| Order 123 | `{ tool_name, params }` | `resolveView` → the registered `OrderDetailToolView` |
| Search orders | `{ tool_name, params }` | `display: "card-grid"`, matched by `when: "array"` |
| Nothing found | `{ tool_name, params }` | `display: "empty"`, matched by `when: "empty"` |
| Refund order 123 | `{ tool_name, params }` on a write | `schemaToFormSpec` → form, with `list_refund_reasons` as the select's `x-source` |
| Change a carrier | `{ tool_name: "update_order_carrier" }` | 5-step flow: form → pick line → auto-run quote → pick carrier → write |
| Search then update | `{ procedure: [ … ] }` | a 2-step flow built from the steps |

`fixtures/mcp-flows.json` holds the authored flows; `configureMcpCore` is called once at
module load in `src/mcp.ts` with the three config paths and a fake `transport`. Every
request the library builds is appended to `callLog` and rendered in the sidebar, so you can
see the method, path, query and body it chose.

## The driver

`npm run drive` is the same four paths without a browser: it serves `fixtures/` over
`node:http`, configures the core, then walks sections 0–11 printing `getFlowsAsTools`,
`resolveView`, `schemaToFormSpec`, each wizard step, the requests, and the guard rails.
Useful when a change lands in `core/` and you want the runtime behaviour, not just the tests.

## What the Vue app has that React does not

`vue-app/src/components/{ToolForm,OptionPicker,SelectStep,FieldInput,WizardRunner}.vue` are a
hand-written port of the React adapter's renderers: the Vue adapter exports view resolution
and `useSubmission`, but no form, picker, input, or wizard renderer. They are ports of the
React originals rather than a parallel design, so the two apps differ only in the adapter
layer.
