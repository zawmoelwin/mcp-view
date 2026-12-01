import { useEffect, useState } from "react";
import { WizardRunner } from "@zawmoelwin/mcp-view/react";
import { callLog, onCall } from "../../shared/backend";
import { CHIPS, createChat } from "../../shared/chat";

type Status = Awaited<ReturnType<ReturnType<typeof createChat>["start"]>>;

export default function App() {
  const [chat] = useState(createChat);
  const [entries, setEntries] = useState(chat.entries);
  const [status, setStatus] = useState<Status | null>(null);
  const [draft, setDraft] = useState("");
  const [, setCalls] = useState(0);

  useEffect(() => chat.subscribe(setEntries), [chat]);
  useEffect(() => onCall(() => setCalls((n) => n + 1)), []);
  useEffect(() => void chat.start().then(setStatus), [chat]);
  const ready = status !== null;

  return (
    <main className="app">
      <h1>mcp-view example — React</h1>
      <p className="muted">
        {status?.model
          ? `Chatting with ${status.model}.`
          : "No model: free text goes through a regex stand-in. Start the dev server with CLAUDE=1 to chat with Claude."}
      </p>
      {status?.failed.map((url) => <p key={url} role="alert">Couldn't load {url}</p>)}

      <section className="chat">
        {entries.map((entry) => (
          <div key={entry.id} className={`msg ${entry.role}`}>
            {entry.role === "wizard" ? (
              // Every tool call, whatever its shape: a view, a form, a flow or a procedure.
              <WizardRunner intent={entry.intent} onDone={(state) => chat.wizardDone(entry, state)} />
            ) : (
              <p role={entry.role === "error" ? "alert" : undefined}>{entry.text}</p>
            )}
          </div>
        ))}
      </section>

      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          chat.send(draft);
          setDraft("");
        }}
      >
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ask about an order…" disabled={!ready} />
        <button type="submit" disabled={!ready}>Send</button>
      </form>
      <div className="chips">
        {CHIPS.map((chip) => (
          <button key={chip.label} type="button" disabled={!ready} onClick={() => chat.send(chip.text, chip.turn)}>
            {chip.label}
          </button>
        ))}
      </div>

      <aside className="side">
        <h2>Tools the model sees</h2>
        <ul>
          {status?.tools.map((tool) => (
            <li key={tool.name}>
              <code>{tool.name}</code>
              {tool.flow && <span className="badge flow">flow</span>}
            </li>
          ))}
        </ul>
        <h2>Requests the library built</h2>
        <ol className="calls">
          {callLog.map((call, i) => (
            <li key={i}>
              <code>{call.method} {call.path}</code>{" "}
              <span className="muted">
                {JSON.stringify(call.query)}
                {call.body ? ` ${JSON.stringify(call.body)}` : ""}
              </span>
              {call.idempotencyKey && <span className="muted"> · idempotency</span>}
            </li>
          ))}
        </ol>
      </aside>
    </main>
  );
}
