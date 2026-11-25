/**
 * Stand-in for the LLM. A real chat app asks a model for a tool call; here a regex
 * returns the same shapes the library accepts, so the two demos exercise the identical
 * set of library features.
 */
import type { McpIntent } from "@zawmoelwin/mcp-view/core";

/**
 * The only intent shapes `buildWizard`/`WizardRunner` accept:
 *   { tool_name, params }   a real tool OR a flow — flows are advertised as pseudo-tools,
 *                           so the two are indistinguishable here and at the model.
 *   { procedure: [...] }    an ad-hoc model-authored list of steps (see ProcedureStep).
 *   { form: {...} }         a form the model built itself.
 *
 * There is no `{ intent: "flow_name", input: {...} }` shape, even though flows are the
 * headline feature: you reach a flow by naming it as `tool_name` and telling the model it
 * is a tool (core's `isFlowIntent`/`getFlow` is how the UI finds out afterwards).
 */
export type Intent = McpIntent;

export type Turn = { reply: string; intent: Intent | null };

const orderIdIn = (text: string): number | null => {
  const m = text.match(/\b(\d{3,})\b/);
  return m ? Number(m[1]) : null;
};

/** Preloaded buttons so every feature of the library gets exercised deliberately. */
export const CHIPS: { label: string; text: string; turn: Turn }[] = [
  {
    label: "read → view",
    text: "show me order 123",
    turn: { reply: "Here's order 123.", intent: { tool_name: "get_order", params: { order_id: 123 } } },
  },
  {
    label: "read → list",
    text: "search orders for widget",
    turn: {
      reply: "Matching orders:",
      intent: { tool_name: "search_orders", params: { q: "widget" } },
    },
  },
  {
    label: "no results",
    text: "search orders for zzz",
    turn: {
      reply: "Nothing matched, but I'll show you what that looks like:",
      intent: { tool_name: "search_orders", params: { q: "zzz" } },
    },
  },
  {
    label: "write → form",
    text: "create a refund on order 123",
    turn: {
      reply: "Refunds change data, so fill this in and I'll send it.",
      intent: { tool_name: "create_order_refund", params: { order_id: 123 } },
    },
  },
  {
    label: "wizard (selects)",
    text: "change the carrier on order 124",
    turn: {
      reply: "I'll look the order up, then have you pick a line and a carrier.",
      intent: { tool_name: "update_order_carrier", params: { order_id: 124 } },
    },
  },
  {
    label: "wizard → form",
    text: "refund order 125",
    turn: {
      reply: "Looking up order 125 first, then you confirm the refund.",
      intent: { tool_name: "refund_order", params: { order_id: 125 } },
    },
  },
  {
    label: "model procedure",
    text: "search orders, then change a carrier",
    turn: {
      reply: "Searching, then you confirm the carrier change.",
      intent: {
        procedure: [
          { tool: "search_orders", inputs: { q: "widget" } },
          { tool: "update_orders_carrier" },
        ],
      },
    },
  },
  {
    label: "illegal procedure",
    text: "change a carrier, then show order 123",
    turn: {
      reply: "This one should be rejected — a write in the middle of the procedure.",
      intent: {
        procedure: [
          { tool: "update_orders_carrier" },
          { tool: "get_order", inputs: { order_id: 123 } },
        ],
      },
    },
  },
];

export function interpret(text: string): Turn {
  const t = text.toLowerCase();
  const id = orderIdIn(text);

  // Flow names are just tool names to the model, so a chat app prompts them alongside tools.
  if (/carrier|shipping|courier/.test(t) && id)
    return { reply: `Changing the carrier on order ${id}:`, intent: { tool_name: "update_order_carrier", params: { order_id: id } } };
  if (/refund/.test(t) && id)
    return { reply: `Refund for order ${id}:`, intent: { tool_name: "refund_order", params: { order_id: id } } };
  if (/search|find|list/.test(t)) {
    const q = (text.match(/for\s+(\S+)/i) ?? [])[1] ?? "";
    return { reply: "Matching orders:", intent: { tool_name: "search_orders", params: { q } } };
  }
  if (id) return { reply: `Here's order ${id}.`, intent: { tool_name: "get_order", params: { order_id: id } } };
  if (/reason/.test(t))
    return { reply: "Available refund reasons:", intent: { tool_name: "list_refund_reasons" } };
  return {
    reply:
      "Try \"show me order 123\", \"search orders for widget\", \"refund order 125\" or \"change the carrier on order 124\".",
    intent: null,
  };
}
