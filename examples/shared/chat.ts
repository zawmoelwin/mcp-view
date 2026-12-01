/**
 * The chat both apps render: a list of entries, where a tool call is just an intent for
 * <WizardRunner>. Free text goes to Claude when the dev server has it (see
 * ../vite-claude.ts), else to a regex stand-in; the chips send fixed intents.
 */
import type Anthropic from "@anthropic-ai/sdk";
import {
  getFlowsAsTools,
  loadMcpTools,
  resultForModel,
  type McpIntent,
  type McpToolMeta,
  type WizardState,
} from "@zawmoelwin/mcp-view/core";
import { mcpSetup } from "./mcp";

type Message = Anthropic.Beta.BetaMessageParam;

export type Entry =
  | { id: string; role: "user" | "assistant" | "error"; text: string }
  /** A tool call: render <WizardRunner intent={entry.intent} />. `toolUseId` when the model made it. */
  | { id: string; role: "wizard"; intent: McpIntent; toolUseId?: string };

type Turn = { reply: string; intent: McpIntent | null };

/** Fixed requests, one per library feature, so each can be tried without a model. */
export const CHIPS: { label: string; text: string; turn: Turn }[] = [
  { label: "read → view", text: "show me order 123",
    turn: { reply: "Here's order 123.", intent: { tool_name: "get_order", params: { order_id: 123 } } } },
  { label: "read → list", text: "search orders for widget",
    turn: { reply: "Matching orders:", intent: { tool_name: "search_orders", params: { q: "widget" } } } },
  { label: "no results", text: "search orders for zzz",
    turn: { reply: "Nothing matched:", intent: { tool_name: "search_orders", params: { q: "zzz" } } } },
  { label: "write → form", text: "create a refund on order 123",
    turn: { reply: "Refunds change data, so fill this in and I'll send it.",
      intent: { tool_name: "create_order_refund", params: { order_id: 123 } } } },
  { label: "pickers: business → customer → orders", text: "send a customer a notice",
    // Only the tool name: the form asks for the business, then the customer (search,
    // "Load more", status and date filters), then their orders in the host's TagPicker.
    turn: { reply: "Pick who to notify; each list narrows the next.", intent: { tool_name: "send_customer_notice" } } },
  { label: "flow with Back", text: "change the carrier on order 124",
    turn: { reply: "Pick the lines, then a carrier. Back takes you to the lines again.",
      intent: { tool_name: "update_order_carrier", params: { order_id: 124 } } } },
  { label: "flow → form", text: "refund order 125",
    turn: { reply: "Here's order 125; confirm the refund below.", intent: { tool_name: "refund_order", params: { order_id: 125 } } } },
  { label: "flow: search → pick → refund", text: "refund a widget order",
    // Several tools composed in mcp-flows.json: the search's rows feed the picker, the
    // picked row's id feeds the refund. One tool call, so one wizard.
    turn: { reply: "Pick the order to refund.", intent: { tool_name: "refund_from_search", params: { q: "widget" } } } },
  { label: "model procedure", text: "search orders, then change a carrier",
    turn: { reply: "Searching, then you confirm the carrier change.", intent: { procedure: [
      { tool: "search_orders", inputs: { q: "widget" } },
      { tool: "update_orders_carrier" },
    ] } } },
  { label: "refused procedure", text: "change a carrier, then show order 123",
    turn: { reply: "This one is refused: it writes before its last step.", intent: { procedure: [
      { tool: "update_orders_carrier" },
      { tool: "get_order", inputs: { order_id: 123 } },
    ] } } },
];

const GREETING = 'Ask about orders: "show me order 123", "refund order 125", "change the carrier on order 124", "notify a customer".';

/** Without a model: a few patterns that produce the same intents Claude would. */
function interpret(text: string): Turn {
  const t = text.toLowerCase();
  const id = Number(text.match(/\b(\d{3,})\b/)?.[1]) || null;
  if (/carrier|shipping|courier/.test(t) && id)
    return { reply: `Changing the carrier on order ${id}:`, intent: { tool_name: "update_order_carrier", params: { order_id: id } } };
  if (/refund/.test(t) && id)
    return { reply: `Refund for order ${id}:`, intent: { tool_name: "refund_order", params: { order_id: id } } };
  if (/notice|notify|message/.test(t)) return { reply: "Who should hear from us?", intent: { tool_name: "send_customer_notice" } };
  if (/search|find|list/.test(t))
    return { reply: "Matching orders:", intent: { tool_name: "search_orders", params: { q: text.match(/for\s+(\S+)/i)?.[1] ?? "" } } };
  if (id) return { reply: `Here's order ${id}.`, intent: { tool_name: "get_order", params: { order_id: id } } };
  return { reply: GREETING, intent: null };
}

// `_in` and `x-source` are for the library; the model gets plain JSON Schema.
function modelSchema(tool: McpToolMeta): Anthropic.Tool.InputSchema {
  const properties = Object.fromEntries(
    Object.entries(tool.inputSchema?.properties ?? {}).map(([name, prop]) => [
      name,
      Object.fromEntries(Object.entries(prop).filter(([key]) => !key.startsWith("_") && !key.startsWith("x-"))),
    ]),
  );
  return { type: "object", properties, required: tool.inputSchema?.required ?? [] };
}

/** What the model may call: every tool in mcp-tools.json and every flow, as Messages API tools. */
export async function modelTools(): Promise<Anthropic.Tool[]> {
  const tools = [...(await loadMcpTools()), ...getFlowsAsTools()];
  return tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: modelSchema(tool) }));
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export function createChat() {
  let entries: Entry[] = [{ id: "m0", role: "assistant", text: GREETING }];
  const listeners = new Set<(entries: Entry[]) => void>();
  const add = (entry: DistributiveOmit<Entry, "id">) => {
    entries = [...entries, { ...entry, id: `m${entries.length}` } as Entry];
    listeners.forEach((listener) => listener(entries));
  };

  let model: string | null = null;
  let tools: Anthropic.Tool[] = [];
  // The conversation as the Messages API sees it. Assistant turns go back unchanged
  // (thinking and fallback blocks included); each tool call gets exactly one result, and
  // all results for one assistant turn go back together in the next user message.
  const history: Message[] = [];
  const openToolUses = new Set<string>();
  // Calls answered as abandoned whose wizard is still live (the user only typed): if the
  // user finishes one anyway, its write happened, so the model is told in a note.
  const abandoned = new Set<string>();
  // The next user message: tool results first (the API wants them before any text), then notes.
  const results: Anthropic.Beta.BetaContentBlockParam[] = [];
  const notes: Anthropic.Beta.BetaContentBlockParam[] = [];
  let busy = false;

  // Text the user sent while a request was in flight: it waits for that reply, then goes
  // out as one turn, so requests never overlap and each sees the reply before it.
  const typedWhileBusy: string[] = [];

  /** Send the user's text now: close calls they left open, then the text after any results and notes. */
  function sendTyped(text: string) {
    // Tool calls the user left unfinished still need their results before the next turn.
    for (const id of openToolUses) {
      results.push({ type: "tool_result", tool_use_id: id, content: "The user moved on without finishing this.", is_error: true });
      abandoned.add(id);
    }
    openToolUses.clear();
    void ask([...results.splice(0), ...notes.splice(0), { type: "text", text }], true);
  }

  // Send what's waiting once no call is open and no request is in flight.
  function flush() {
    if (busy || openToolUses.size > 0 || results.length + notes.length === 0) return;
    void ask([...results.splice(0), ...notes.splice(0)]);
  }

  /** `typed`: the last block is the user's own text, the only part a failed request may drop. */
  async function ask(content: Anthropic.Beta.BetaContentBlockParam[], typed = false) {
    history.push({ role: "user", content });
    busy = true;
    // A refused or failed request drops only what the user typed. Tool results answer
    // earlier tool_use blocks and their tracking is already cleared, so dropping them would
    // leave those calls unanswered for good; they stay, with any notes sent alongside.
    // The API combines consecutive user turns, so the next message joins them.
    const unsend = () => {
      const kept = typed ? content.slice(0, -1) : content;
      if (kept.length > 0) history[history.length - 1] = { role: "user", content: kept };
      else history.pop();
    };
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: history, tools }),
      });
      const response = await res.json();
      if (!res.ok) throw new Error(response.error ?? res.statusText);
      if (response.stop_reason === "refusal") {
        unsend();
        add({ role: "error", text: "The model declined that request." });
        return;
      }
      const message = response as Anthropic.Beta.BetaMessage;
      history.push({ role: "assistant", content: message.content });
      for (const block of message.content) {
        if (block.type === "text" && block.text.trim()) add({ role: "assistant", text: block.text });
        if (block.type === "tool_use") {
          openToolUses.add(block.id);
          add({ role: "wizard", intent: { tool_name: block.name, params: block.input as Record<string, unknown> }, toolUseId: block.id });
        }
      }
    } catch (error) {
      unsend();
      add({ role: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      busy = false;
      // Text typed meanwhile goes first (it carries any waiting results), else the results.
      if (typedWhileBusy.length > 0) sendTyped(typedWhileBusy.splice(0).join("\n\n"));
      else flush();
    }
  }

  return {
    get entries() {
      return entries;
    },
    subscribe(listener: (entries: Entry[]) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** Load the JSON configs and see whether the dev server has a model. */
    async start() {
      const { failed } = await mcpSetup;
      tools = await modelTools();
      model = await fetch("/api/chat").then((res) => (res.ok ? res.json() : null)).then((info) => info?.model ?? null, () => null);
      const flows = new Set(getFlowsAsTools().map((tool) => tool.name));
      return { model, failed, tools: tools.map((tool) => ({ name: tool.name, flow: flows.has(tool.name) })) };
    },

    send(text: string, preset?: Turn) {
      const trimmed = text.trim();
      if (!trimmed) return;
      add({ role: "user", text: trimmed });
      if (preset || !model) {
        const turn = preset ?? interpret(trimmed);
        add({ role: "assistant", text: turn.reply });
        if (turn.intent) add({ role: "wizard", intent: turn.intent });
        return;
      }
      if (busy) typedWhileBusy.push(trimmed);
      else sendTyped(trimmed);
    },

    /** <WizardRunner onDone>: hand the result to the model, which replies about it. */
    wizardDone(entry: Extract<Entry, { role: "wizard" }>, state: WizardState) {
      if (!entry.toolUseId) {
        add({ role: "assistant", text: `Done: ${state.flow.label}.` });
        return;
      }
      // resultForModel is undefined with keepResultsLocal: the model then only hears it's done.
      const result = JSON.stringify(resultForModel(state.context) ?? "Done; the result is on the user's screen.");
      if (openToolUses.delete(entry.toolUseId)) {
        results.push({ type: "tool_result", tool_use_id: entry.toolUseId, content: result });
      } else if (abandoned.delete(entry.toolUseId)) {
        const name = "tool_name" in entry.intent ? entry.intent.tool_name : "earlier";
        notes.push({ type: "text", text: `(The user went back and finished the ${name} call after all. Result: ${result})` });
      } else return;
      // Waits for the turn's other tool calls: the API wants all their results in one message.
      flush();
    },
  };
}
