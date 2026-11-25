<script setup lang="ts">
// Vue mirror of react-app/src/App.tsx. Chat is the only UI; forms and wizards come from
// ./components — the Vue adapter ships neither, so the app has its own copies.
import { computed, onMounted, ref } from "vue";
import {
  executeTool,
  getFlow,
  getFlowsAsTools,
  getMcpToolByName,
  isFlowTool,
  isReadOnlyTool,
  schemaToFormSpec,
  type FormSpec,
  type McpIntent,
  type WizardState,
} from "@zawmoelwin/mcp-view/core";
import { getToolDisplay } from "@zawmoelwin/mcp-view/vue";
import { CHIPS, interpret } from "./llm";
import type { Intent, Turn } from "./llm";
import { callLog, mcpSetup } from "./mcp";
import ToolForm from "./components/ToolForm.vue";
import WizardRunner from "./components/WizardRunner.vue";

let seq = 0;
const uid = () => `m${++seq}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Same Omit-over-union trap as the React app (see react-app/src/App.tsx).
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type Entry =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; text: string }
  | { id: string; role: "result"; tool: string; input: Record<string, unknown>; result: unknown }
  | { id: string; role: "form"; tool: string; params: Record<string, unknown> }
  | { id: string; role: "wizard"; intent: McpIntent }
  | { id: string; role: "error"; text: string };

type NewEntry = DistributiveOmit<Entry, "id">;

type Display = ReturnType<typeof getToolDisplay>;

const entries = ref<Entry[]>([
  {
    id: uid(),
    role: "assistant",
    text: 'Ask me about orders: "show me order 123", "search orders for widget", "refund order 125", "change the carrier on order 124".',
  },
]);
const draft = ref("search orders for widget");
const ready = ref(false);
const notices = ref<string[]>([]);
const advertised = ref<{ name: string; label?: string; flow?: boolean }[]>([]);

const add = (entry: NewEntry) => {
  entries.value = [...entries.value, { ...entry, id: uid() } as Entry];
};

// vue-tsc will not narrow `entry` through a wrapper object across `v-else-if` branches, so the
// helper data has to travel inside a discriminated row: the `kind` tag is what narrows it.
// (In React the same problem is solved by rendering each kind in its own component.)
type Row =
  | { id: string; kind: "text"; text: string }
  | { id: string; kind: "alert"; text: string }
  | { id: string; kind: "result"; tool: string; input: Record<string, unknown>; result: unknown; view: Display }
  | { id: string; kind: "form"; tool: string; params: Record<string, unknown>; spec: FormSpec }
  | { id: string; kind: "wizard"; intent: McpIntent };

// React re-renders on every state change, so it can read the core's plain `callLog` array in
// the template. Vue only tracks reactive sources, so the log has to be snapshotted per render.
const rows = computed(() => {
  void entries.value.length;
  return {
    calls: [...callLog],
    chat: entries.value.map((entry): Row => {
      switch (entry.role) {
        case "result":
          // The one line that turns a tool result into a domain view: mcp-views.json decides.
          return { id: entry.id, kind: "result", tool: entry.tool, input: entry.input, result: entry.result, view: getToolDisplay(entry.tool, entry.result) };
        case "form":
          // A FormSpec is React's `useMemo`-style local computation; Vue computes it in bulk here.
          return {
            id: entry.id,
            kind: "form",
            tool: entry.tool,
            params: entry.params,
            spec: schemaToFormSpec(getMcpToolByName(entry.tool)!),
          };
        case "wizard":
          return { id: entry.id, kind: "wizard", intent: entry.intent };
        case "error":
          return { id: entry.id, kind: "alert", text: entry.text };
        default:
          return { id: entry.id, kind: "text", text: entry.text };
      }
    }),
  };
});

onMounted(() => {
  void mcpSetup.then(({ failed }) => {
    if (failed.length) notices.value = [...notices.value, `Couldn't load ${failed.join(", ")}`];
    advertised.value = getFlowsAsTools().map((tool) => ({
      name: tool.name,
      // A flow's label reaches the model as its description; `_meta.tags` flags it as a
      // pseudo-tool (there is no `_meta.label`/`_meta.pseudo` in the types).
      label: tool.description,
      flow: isFlowTool(tool),
    }));
    ready.value = true;
  });
});

const runIntent = async (intent: Intent, reply: string) => {
  add({ role: "assistant", text: reply });
  // Same shape problem as the React app: a flow call and a plain tool call are both
  // { tool_name, params }, so the host looks the flow up before choosing the wizard UI.
  if ("procedure" in intent || "form" in intent || getFlow(intent.tool_name)) {
    add({ role: "wizard", intent });
    return;
  }
  const tool = intent.tool_name;
  // isReadOnlyTool and schemaToFormSpec take a McpToolMeta, not a name, so every call from an
  // LLM-provided name goes through getMcpToolByName first (and `!`, since it can miss).
  if (isReadOnlyTool(getMcpToolByName(tool))) {
    const input = intent.params ?? {};
    try {
      add({ role: "result", tool, input, result: await executeTool(tool, input) });
    } catch (error) {
      add({ role: "error", text: message(error) });
    }
  } else {
    add({ role: "form", tool, params: intent.params ?? {} });
  }
};

const send = (value: string, preset?: Turn) => {
  const trimmed = value.trim();
  if (!trimmed) return;
  add({ role: "user", text: trimmed });
  draft.value = "";
  const { reply, intent } = preset ?? interpret(trimmed);
  if (!intent) {
    add({ role: "assistant", text: reply });
    return;
  }
  void runIntent(intent, reply);
};

const onFormDone = (tool: string, values: Record<string, unknown>, result: unknown) =>
  add({ role: "result", tool, input: values, result });

const onWizardDone = (_intent: McpIntent) => (state: WizardState) =>
  add({ role: "assistant", text: `Finished: ${state.flow.label ?? "procedure"}.` });
</script>

<template>
  <main class="app">
    <h1>mcp-view harness — Vue chat</h1>
    <p class="muted">
      Chat is the only UI. Tool results, forms and wizards are rendered from the JSON the library
      loads; the result views come from the Vue adapter, but <code>ToolForm</code> and
      <code>WizardRunner</code> are local components because the Vue adapter does not ship them.
    </p>
    <p v-for="(notice, index) in notices" :key="index" role="alert">{{ notice }}</p>

    <section class="chat">
      <div v-for="row in rows.chat" :key="row.id" :class="['msg', row.kind === 'alert' ? 'error' : row.kind]">
        <p v-if="row.kind === 'text'">
          {{ row.text }}
        </p>
        <p v-else-if="row.kind === 'alert'" role="alert" class="error">
          {{ row.text }}
        </p>
        <component
          v-else-if="row.kind === 'result'"
          :is="row.view.Component"
          :tool-name="row.tool"
          :input="row.input"
          :result="row.result"
          :config="row.view.config"
        />
        <ToolForm
          v-else-if="row.kind === 'form' && ready"
          :spec="row.spec"
          :initial="row.params"
          :submit-label="row.spec.submitLabel ?? 'Run'"
          :on-submit="
            async (values, { idempotencyKey }) =>
              onFormDone(
                row.tool,
                values,
                await executeTool(row.tool, values, { idempotencyKey }),
              )
          "
        />
        <WizardRunner
          v-else-if="row.kind === 'wizard' && ready"
          :intent="row.intent"
          :on-done="onWizardDone(row.intent)"
        />
      </div>
    </section>

    <form class="composer" @submit.prevent="send(draft)">
      <input v-model="draft" placeholder="Ask about an order…" :disabled="!ready" />
      <button type="submit" :disabled="!ready">Send</button>
    </form>

    <div class="chips">
      <button
        v-for="chip in CHIPS"
        :key="chip.label"
        type="button"
        :disabled="!ready"
        @click="send(chip.text, chip.turn)"
      >
        {{ chip.label }}
      </button>
    </div>
    <p class="muted">
      Each chip sends its own preset text and hands over the exact intent from
      <code>llm.ts</code>; free text goes through the regex stand-in instead.
    </p>

    <aside class="side">
      <h2>Advertised to the model</h2>
      <ul>
        <li v-for="tool in advertised" :key="tool.name">
          <code>{{ tool.name }}</code>
          <span v-if="tool.flow" class="badge flow">flow</span>
        </li>
      </ul>
      <h2>Calls the framework built</h2>
      <ol class="calls">
        <li v-for="(call, index) in rows.calls" :key="index">
          <code>{{ call.method }} {{ call.path }}</code>
          <span class="muted">
            {{ JSON.stringify(call.query) }}
            {{ call.body ? ` ${JSON.stringify(call.body)}` : "" }}
          </span>
          <span v-if="call.idempotencyKey" class="muted"> · idempotency</span>
        </li>
      </ol>
    </aside>
  </main>
</template>
