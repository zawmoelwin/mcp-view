import { useEffect, useState } from "react";
import { ToolForm, WizardRunner, getToolDisplay } from "@zawmoelwin/mcp-view/react";
import {
  executeTool,
  getFlow,
  getFlowsAsTools,
  getMcpToolByName,
  isFlowTool,
  isReadOnlyTool,
  schemaToFormSpec,
} from "@zawmoelwin/mcp-view/core";
import type { McpIntent } from "@zawmoelwin/mcp-view/core";
import { CHIPS, interpret } from "./llm";
import type { Intent, Turn } from "./llm";
import { callLog, mcpSetup } from "./mcp";

let seq = 0;
const uid = () => `m${++seq}`;
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

// `Omit` does not distribute over unions, so Omit<Entry, "id"> would keep only the shared
// keys; every member needs its own Omit.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type Entry =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; text: string }
  | { id: string; role: "result"; tool: string; input: Record<string, unknown>; result: unknown }
  | { id: string; role: "form"; tool: string; params: Record<string, unknown> }
  | { id: string; role: "wizard"; intent: McpIntent }
  | { id: string; role: "error"; text: string };

type NewEntry = DistributiveOmit<Entry, "id">;

function ResultView({
  tool,
  input,
  result,
}: {
  tool: string;
  input: Record<string, unknown>;
  result: unknown;
}) {
  // The one line that turns a tool result into a domain view: mcp-views.json decides.
  const { Component, config } = getToolDisplay(tool, result);
  return <Component toolName={tool} input={input} result={result} config={config} />;
}

function ToolCallForm({
  tool,
  params,
  onDone,
}: {
  tool: string;
  params: Record<string, unknown>;
  onDone: (tool: string, values: Record<string, unknown>, result: unknown) => void;
}) {
  const spec = schemaToFormSpec(getMcpToolByName(tool)!);
  return (
    <ToolForm
      spec={spec}
      initial={params}
      submitLabel={spec.submitLabel ?? "Run"}
      onSubmit={async (values, { idempotencyKey }) => {
        const result = await executeTool(spec.tool, values, { idempotencyKey });
        onDone(spec.tool, values, result);
      }}
    />
  );
}

export default function App() {
  const [entries, setEntries] = useState<Entry[]>([
    {
      id: uid(),
      role: "assistant",
      text: "Ask me about orders: \"show me order 123\", \"search orders for widget\", \"refund order 125\", \"change the carrier on order 124\".",
    },
  ]);
  const [draft, setDraft] = useState("search orders for widget");
  const [ready, setReady] = useState(false);
  const [notices, setNotices] = useState<string[]>([]);
  const [advertised, setAdvertised] = useState<{ name: string; label?: string; flow?: boolean }[]>([]);

  const add = (entry: NewEntry) =>
    setEntries((all) => [...all, { ...entry, id: uid() } as Entry]);

  useEffect(() => {
    mcpSetup.then(({ failed }) => {
      if (failed.length) setNotices((n) => [...n, `Couldn't load ${failed.join(", ")}`]);
      setAdvertised(
        getFlowsAsTools().map((t) => ({
          name: t.name,
          // A flow's label reaches the model as its description; `_meta.tags` flags it as a
          // pseudo-tool (there is no `_meta.label`/`_meta.pseudo` in the types).
          label: t.description,
          flow: isFlowTool(t),
        })),
      );
      setReady(true);
    });
  }, []);

  async function runIntent(intent: Intent, reply: string) {
    add({ role: "assistant", text: reply });
    // A flow call and a plain tool call are the SAME shape ({ tool_name, params }), so the
    // host has to look the flow up itself before it can choose the wizard UI. (core exports
    // `isFlowIntent`, but it is deprecated in favour of `getFlow(name) !== undefined`.)
    // Handing every intent to WizardRunner instead is what the library suggests — buildWizard
    // covers all four shapes — but then a plain read renders inside a wizard shell.
    if ("procedure" in intent || "form" in intent || getFlow(intent.tool_name)) {
      add({ role: "wizard", intent });
      return;
    }
    const tool = intent.tool_name;
    // isReadOnlyTool and schemaToFormSpec take a McpToolMeta, not a name, so every call from
    // an LLM-provided name goes through getMcpToolByName first (and `!`, since it can miss).
    if (isReadOnlyTool(getMcpToolByName(tool))) {
      const input = intent.params ?? {};
      try {
        const result = await executeTool(tool, input);
        add({ role: "result", tool, input, result });
      } catch (e) {
        add({ role: "error", text: text(e) });
      }
    } else {
      add({ role: "form", tool, params: intent.params ?? {} });
    }
  }

  function send(textValue: string, preset?: Turn) {
    const trimmed = textValue.trim();
    if (!trimmed) return;
    add({ role: "user", text: trimmed });
    setDraft("");
    const { reply, intent } = preset ?? interpret(trimmed);
    if (!intent) {
      add({ role: "assistant", text: reply });
      return;
    }
    void runIntent(intent, reply);
  }

  const onFormDone = (tool: string, _values: Record<string, unknown>, result: unknown) =>
    add({ role: "result", tool, input: _values, result });

  const onWizardDone = (intent: McpIntent) => (state: { flow: { label?: string } }) =>
    add({ role: "assistant", text: `Finished: ${state.flow.label ?? "procedure"}.` });

  return (
    <main className="app">
      <h1>mcp-view harness — React chat</h1>
      <p className="muted">
        Chat is the only UI. Tool results, forms and wizards are rendered from the JSON the
        library loads; <code>WizardRunner</code> and <code>ToolForm</code> come from the library.
      </p>
      {notices.map((n, i) => (
        <p key={i} role="alert">
          {n}
        </p>
      ))}

      <section className="chat">
        {entries.map((e) => (
          <div key={e.id} className={`msg ${e.role}`}>
            {e.role === "user" && <p>{e.text}</p>}
            {e.role === "assistant" && <p>{e.text}</p>}
            {e.role === "error" && (
              <p role="alert" className="error">
                {e.text}
              </p>
            )}
            {e.role === "result" && (
              <ResultView tool={e.tool} input={e.input} result={e.result} />
            )}
            {e.role === "form" && ready && (
              <ToolCallForm tool={e.tool} params={e.params} onDone={onFormDone} />
            )}
            {e.role === "wizard" && ready && (
              <WizardRunner intent={e.intent} onDone={onWizardDone(e.intent)} />
            )}
          </div>
        ))}
      </section>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask about an order…"
          disabled={!ready}
        />
        <button type="submit" disabled={!ready}>
          Send
        </button>
      </form>

      <div className="chips">
        {CHIPS.map((c) => (
          <button key={c.label} type="button" disabled={!ready} onClick={() => send(c.text, c.turn)}>
            {c.label}
          </button>
        ))}
      </div>
      <p className="muted">
        Each chip sends its own preset text and hands over the exact intent from <code>llm.ts</code>;
        free text goes through the regex stand-in instead.
      </p>

      <aside className="side">
        <h2>Advertised to the model</h2>
        <ul>
          {advertised.map((t) => (
            <li key={t.name}>
              <code>{t.name}</code>
              {t.flow && <span className="badge flow">flow</span>}
            </li>
          ))}
        </ul>
        <h2>Calls the framework built</h2>
        <ol className="calls">
          {callLog.map((c, i) => (
            <li key={i}>
              <code>
                {c.method} {c.path}
              </code>{" "}
              <span className="muted">
                {JSON.stringify(c.query)}
                {c.body ? ` ${JSON.stringify(c.body)}` : ""}
              </span>
              {c.idempotencyKey && <span className="muted"> · idempotency</span>}
            </li>
          ))}
        </ol>
      </aside>
    </main>
  );
}
