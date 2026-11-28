/**
 * Headless drive of the harness: no browser, no React/Vue.
 *
 * It configures the core the same way react-app/src/mcp.ts and vue-app/src/mcp.ts do
 * (three JSON files over HTTP + an injected fake transport) and then runs the library
 * calls each app makes, printing what the library produced. This is the runtime proof
 * for the four demo paths: read → view, write → form, flow → wizard, procedure.
 *
 *   node scripts/drive.mjs
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  advanceWith,
  buildWizard,
  configureMcpCore,
  currentStep,
  executeTool,
  getFlowsAsTools,
  isDone,
  isFlowTool,
  isReadOnlyTool,
  loadOptions,
  resolveSpec,
  searchRequired,
  getMcpToolByName,
  getViewEntry,
  loadMcpTools,
  matchWhen,
  newIdempotencyKey,
  resolveView,
  safeStringify,
  schemaToFormSpec,
} from "@zawmoelwin/mcp-view/core";

const here = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(here, "..", "fixtures");

// ── fixture HTTP server: the three JSON files, like the app's public/ dir ──────
const server = createServer(async (req, res) => {
  const file = join(fixturesDir, (req.url ?? "").replace(/^\//, ""));
  try {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(await readFile(file, "utf8"));
  } catch {
    res.writeHead(404).end("not found");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// ── fake backend: same fixtures the two apps serve ────────────────────────────
const ORDERS = [
  {
    id: 123,
    status: "shipped",
    customer: "Ada Ling",
    total: 84.5,
    currency: "EUR",
    warehouse_id: 7,
    ship_to: "Berlin",
    carrier: "DHL",
    lines: [
      { sku: "widget-1", qty: 2, price: 19.9 },
      { sku: "gizmo-9", qty: 1, price: 44.7 },
    ],
  },
  {
    id: 124,
    status: "open",
    customer: "Noor Haddad",
    total: 1210,
    currency: "EUR",
    warehouse_id: 7,
    ship_to: "Tunis",
    carrier: "none",
    lines: [{ sku: "widget-1", qty: 60, price: 19.9 }],
  },
  {
    id: 125,
    status: "shipped",
    customer: "Ada Ling",
    total: 19.9,
    currency: "EUR",
    warehouse_id: 3,
    ship_to: "Berlin",
    carrier: "UPS",
    lines: [{ sku: "widget-1", qty: 1, price: 19.9 }],
  },
];
const REASONS = [
  { code: "damaged", label: "Damaged on arrival" },
  { code: "wrong_item", label: "Wrong item shipped" },
  { code: "late", label: "Delivered late" },
  { code: "customer", label: "Customer changed mind" },
];

const callLog = [];
const transport = async (req, { signal }) => {
  callLog.push({
    tool: req.tool,
    method: req.method,
    path: req.path,
    query: req.query,
    body: req.body,
    idempotencyKey: req.idempotencyKey ? "set" : undefined,
  });
  if (signal?.aborted) throw new Error("aborted");
  const id = Number(req.input.order_id);
  if (req.method === "GET" && /^\/api\/v1\/orders\/\d+$/.test(req.path)) {
    const order = ORDERS.find((o) => o.id === id);
    if (!order) throw new Error(`404 order ${id}`);
    return order;
  }
  if (req.path === "/api/v1/orders") {
    const q = String(req.query?.q ?? "").toLowerCase();
    return ORDERS.filter(
      (o) => !q || o.customer.toLowerCase().includes(q) || o.lines.some((l) => l.sku.includes(q)),
    );
  }
  if (req.path === "/api/v1/refund-reasons") return { items: REASONS };
  if (req.path === "/api/v1/orders/rate-quote") {
    return {
      rates: [
        { carrier: "DHL Express", price: 9.4, eta_days: 1 },
        { carrier: "UPS Standard", price: 6.1, eta_days: 3 },
        { carrier: "PostNL", price: 4.3, eta_days: 5 },
      ],
    };
  }
  if (/\/refund$/.test(req.path)) {
    const order = ORDERS.find((o) => o.id === id);
    if (!order) throw new Error(`404 order ${id}`);
    order.status = "refunded";
    return {
      refund_id: `rf-${id}`,
      order_id: id,
      amount: req.input.amount,
      reason: req.input.reason,
    };
  }
  if (/\/carrier$/.test(req.path)) {
    const order = ORDERS.find((o) => o.id === id);
    if (!order) throw new Error(`404 order ${id}`);
    order.carrier = String(req.input.carrier);
    return order;
  }
  throw new Error(`No fixture for ${req.method} ${req.path}`);
};

// ── helpers ───────────────────────────────────────────────────────────────────
const line = (t) => console.log(`\n\x1b[1m${t}\x1b[0m`);
const json = (v) => safeStringify(v).replace(/\s+/g, " ").slice(0, 240);
// Results are whatever the tool returned, so describe them by shape, not by hope.
const brief = (result) => {
  if (Array.isArray(result) || Array.isArray(result?.items)) {
    const rows = Array.isArray(result) ? result : result.items;
    return `list of ${rows.length}`;
  }
  if (result?.refund_id) return `refund ${result.refund_id} amount=${result.amount} reason=${result.reason}`;
  if (result?.rates) return `${result.rates.length} carrier quotes`;
  if (result && typeof result === "object" && "id" in result)
    return `order ${result.id} carrier=${result.carrier} status=${result.status}`;
  return json(result);
};

/** The harness's registered view components: basenames of src/mcp-views/*. */
const REGISTERED = new Set(["OrderDetailToolView", "card-grid", "empty"]);

/**
 * What a framework adapter would render, mirroring vue/resolver.ts getToolDisplay:
 * resolveView(toolName, result) -> { component?, display?, config? } -> registry lookup,
 * where an unregistered name falls back to the adapter's built-in raw-JSON view.
 */
function viewFor(toolName, result) {
  const spec = resolveView(toolName, result);
  const matched = getViewEntry(toolName)?.rules?.find((rule) => matchWhen(result, rule.when));
  const wanted = spec.component ?? spec.display;
  const rendered = REGISTERED.has(wanted)
    ? `${spec.component ? "component" : "display"} "${wanted}"`
    : `${wanted ?? "(no spec)"} → RawJsonView (nothing registered under that name)`;
  const actions = spec.config?.actions;
  return [
    rendered,
    matched ? `matched when="${matched.when}"` : null,
    spec.config ? `config=${json(spec.config)}` : null,
    actions ? `config.actions=${json(actions)} → no adapter renders it` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Fill a FormSpec the way a user would: prefills, then the first option / a literal. */
async function fillForm(spec, initial) {
  const values = { ...initial };
  // In dependency order, so each picker lists with the values chosen above it.
  for (const field of resolveSpec(spec, initial).fields) {
    if (values[field.name] !== undefined) continue;
    if (field.source) {
      const search = searchRequired(field.source) ? "1" : ""; // a user types something first
      const { options } = await loadOptions(field.source, values, { search });
      const first = options[0]?.value;
      values[field.name] = field.type === "multiselect" ? [first] : first;
    } else if (field.options?.length) values[field.name] = field.options[0].value;
    else if (field.type === "boolean") values[field.name] = true;
    else if (field.type === "number") values[field.name] = 19.9;
    else if (field.type === "integer") values[field.name] = 123;
    else values[field.name] = "demo";
  }
  return values;
}

/** Run one step the way an adapter would: autoRun, pick, or form. */
async function runStep(step) {
  if (step.kind === "select") {
    const chosen = step.selectFrom[0];
    console.log(`    user picks: ${json(chosen)}`);
    return { selection: chosen };
  }
  if (step.autoRun) {
    const result = await executeTool(step.toolName, step.inputs);
    console.log(`    autoRan ${step.toolName} → ${brief(result)}`);
    return { input: step.inputs, result };
  }
  const spec = step.form ?? schemaToFormSpec(getMcpToolByName(step.toolName));
  const values = await fillForm(spec, step.inputs);
  console.log(`    form submits: ${json(values)}`);
  const result = await executeTool(spec.tool, values, { idempotencyKey: newIdempotencyKey() });
  console.log(`    executeTool → ${json(result)}`);
  if (step.toolName) console.log(`    view for ${step.toolName}: ${viewFor(step.toolName, result)}`);
  return { input: values, result };
}

/** Run a WizardState to the end, printing each step like the UI would. */
async function runWizard(intent) {
  const state = buildWizard(intent);
  console.log(`  flow label: ${state.flow.label} · steps: ${state.flow.steps.length}`);
  let current = state;
  let guard = 0;
  while (!isDone(current)) {
    if (++guard > 12) throw new Error("wizard did not finish");
    const step = currentStep(current);
    const flags = [
      `kind=${step.kind}`,
      step.autoRun ? "autoRun" : null,
      step.readOnly ? "read-only" : "WRITE",
      step.form ? `form(${step.form.fields.map((f) => f.name).join(",")})` : null,
      step.selectFrom ? `options=${step.selectFrom.length}` : null,
      `action="${step.action.label}"${step.action.terminal ? " terminal" : ""}`,
    ].filter(Boolean);
    console.log(`  step ${step.stepId}: ${flags.join(" · ")}`);
    // Same shape the adapters use: advance from the latest state with the step's id.
    const contribution = await runStep(step);
    current = advanceWith(current, contribution, step.stepId);
    if (isDone(current)) console.log("  wizard done");
  }
  return current;
}

// ── 0. configure ──────────────────────────────────────────────────────────────
line("0. configureMcpCore (three JSON files + injected transport)");
const setup = await configureMcpCore({
  tools: `${base}/mcp-tools.json`,
  views: `${base}/mcp-views.json`,
  flows: `${base}/mcp-flows.json`,
  transport,
});
console.log(`  failed loads: ${json(setup.failed)}  (empty = all three loaded)`);

line("1. What the model is advertised");
const advertised = [...(await loadMcpTools()), ...getFlowsAsTools()];
for (const tool of advertised) {
  const flow = isFlowTool(tool);
  console.log(
    `  ${flow ? "FLOW " : "tool "}${tool.name.padEnd(24)} read=${isReadOnlyTool(tool)}  ${tool.description}`,
  );
}

// ── 2. read → view ────────────────────────────────────────────────────────────
line("2. chip: read → view  ({ tool_name, params })");
{
  const result = await executeTool("get_order", { order_id: 123 });
  console.log(`  result: ${brief(result)}`);
  console.log(`  getToolDisplay resolves to: ${viewFor("get_order", result)}`);
}

line("3. chip: read → list");
{
  const result = await executeTool("search_orders", { q: "widget" });
  console.log(`  ${json(result)}`);
  console.log(`  display: ${viewFor("search_orders", result)}`);
}

line("4. chip: no results");
{
  const result = await executeTool("search_orders", { q: "zzz" });
  console.log(`  display: ${viewFor("search_orders", result)}`);
}

// ── 5. write → form ───────────────────────────────────────────────────────────
line("5. chip: write → form  (schemaToFormSpec + ToolForm)");
{
  const meta = getMcpToolByName("create_order_refund");
  const spec = schemaToFormSpec(meta);
  console.log(`  FormSpec keys: ${json(Object.keys(spec))}  submitLabel=${json(spec.submitLabel)}`);
  for (const field of spec.fields) {
    console.log(
      `  field ${field.name}: type=${field.type} required=${field.required}${
        field.options ? ` options=${json(field.options.map((o) => o.value))}` : ""
      }${field.source ? ` x-source=${json(field.source)}` : ""}`,
    );
  }
  const values = await fillForm(spec, { order_id: 123 });
  const result = await executeTool(spec.tool, values, { idempotencyKey: newIdempotencyKey() });
  console.log(`  executeTool → ${json(result)}`);
  console.log(`  view: ${viewFor(spec.tool, result)}`);
}

// ── 6. flow → wizard ──────────────────────────────────────────────────────────
line("6. chip: wizard (selects)  flow update_order_carrier");
await runWizard({ tool_name: "update_order_carrier", params: { order_id: 124 } });

line("7. chip: wizard → form  flow refund_order");
await runWizard({ tool_name: "refund_order", params: { order_id: 125 } });

line("8. chip: model procedure  (reads then writes)");
await runWizard({
  procedure: [
    { tool: "search_orders", inputs: { q: "widget" } },
    { tool: "update_orders_carrier" },
  ],
});
console.log("  note: step 2's order_id/carrier came from nowhere — a procedure is a flat list of");
console.log("  steps, and nothing threads step 1's rows into step 2 unless the model writes a ref.");

line("8b. same procedure, threaded with a ref  ($.search_orders.result.0.id)");
await runWizard({
  procedure: [
    { tool: "search_orders", inputs: { q: "widget" } },
    { tool: "update_orders_carrier", inputs: { order_id: "$.search_orders.result.0.id", carrier: "PostNL" } },
  ],
});
console.log("  refs work here too, but the model must know the exact JSON path: a bare array is");
console.log("  [ … ] while a wrapped one is .result.items.0.id, and resolveRef does not unwrap lists.");

line("9. chip: illegal procedure  (write in the middle)");
try {
  await runWizard({
    procedure: [{ tool: "update_orders_carrier" }, { tool: "get_order", inputs: { order_id: 123 } }],
  });
  console.log("  UNEXPECTED: accepted");
} catch (error) {
  console.log(`  refused by buildWizard: ${error.message}`);
}

line("9b. an unresolvable `from` ref is not an error — it silently becomes a form");
{
  // Same class of bug I hit: mcp-flows.json said "from": "$.carrier.selection.carrier" while
  // a select step contributes { selection: <whole row> }, so the ref resolved to nothing and
  // the apply step rendered an empty carrier field. Nothing warned. Here is the same shape:
  // the flow's first step refs $.params.input.order_id, and I forgot to pass params.
  const step = currentStep(buildWizard({ tool_name: "update_order_carrier" }));
  console.log(
    `  step ${step.stepId}: kind=${step.kind} autoRun=${step.autoRun} readOnly=${step.readOnly} ` +
      `resolvedInputs=${json(step.inputs)}`,
  );
  console.log(
    `  renders a form for: ${
      step.form ? step.form.fields.map((f) => `${f.name}${f.required ? "*" : ""}`).join(", ") : "nothing"
    }`,
  );
  console.log("  no warning, no error — diagnose it by reading the request log yourself");
}

line("10. Requests the library built (what the transport saw)");
for (const call of callLog) {
  console.log(
    `  ${call.method.padEnd(5)} ${call.path.padEnd(34)} query=${json(call.query ?? {})} body=${json(call.body ?? {})}${call.idempotencyKey ? " idempotency" : ""}`,
  );
}

line("11. Guard rails");
try {
  advanceWith(buildWizard({ tool_name: "get_order", params: { order_id: 123 } }), { result: {} }, "nope");
  console.log("  advanceWith accepted an unknown step id (unexpected)");
} catch (error) {
  console.log(`  advanceWith with the wrong step id: ${error.message}`);
}
console.log(`  executeTool drops fields not in the schema: ${json(await executeTool("get_order", { order_id: 123, smuggled: "x" }))}`);

server.close();
