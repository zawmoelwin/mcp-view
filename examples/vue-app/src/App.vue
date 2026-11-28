<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from "vue";
import { callLog, onCall } from "../../shared/backend";
import { CHIPS, createChat } from "../../shared/chat";

type Status = Awaited<ReturnType<ReturnType<typeof createChat>["start"]>>;

const chat = createChat();
const entries = shallowRef(chat.entries);
const status = ref<Status | null>(null);
const draft = ref("");
// callLog is a plain array; copy it on each request so the template sees the change.
const calls = shallowRef([...callLog]);

const stops = [chat.subscribe((next) => (entries.value = next)), onCall(() => (calls.value = [...callLog]))];
onUnmounted(() => stops.forEach((stop) => stop()));
onMounted(() => void chat.start().then((started) => (status.value = started)));

function submit() {
  chat.send(draft.value);
  draft.value = "";
}
</script>

<template>
  <main class="app">
    <h1>mcp-view example — Vue</h1>
    <p class="muted">
      {{ status?.model
        ? `Chatting with ${status.model}.`
        : "No model: free text goes through a regex stand-in. Start the dev server with CLAUDE=1 to chat with Claude." }}
    </p>
    <p v-for="url in status?.failed" :key="url" role="alert">Couldn't load {{ url }}</p>

    <section class="chat">
      <div v-for="entry in entries" :key="entry.id" :class="['msg', entry.role]">
        <!-- Every tool call, whatever its shape: a view, a form, a flow or a procedure. -->
        <McpWizardRunner
          v-if="entry.role === 'wizard'"
          :intent="entry.intent"
          @done="(state) => chat.wizardDone(entry, state)"
        />
        <p v-else :role="entry.role === 'error' ? 'alert' : undefined">{{ entry.text }}</p>
      </div>
    </section>

    <form class="composer" @submit.prevent="submit">
      <input v-model="draft" placeholder="Ask about an order…" :disabled="!status" />
      <button type="submit" :disabled="!status">Send</button>
    </form>
    <div class="chips">
      <button v-for="chip in CHIPS" :key="chip.label" type="button" :disabled="!status" @click="chat.send(chip.text, chip.turn)">
        {{ chip.label }}
      </button>
    </div>

    <aside class="side">
      <h2>Tools the model sees</h2>
      <ul>
        <li v-for="tool in status?.tools" :key="tool.name">
          <code>{{ tool.name }}</code>
          <span v-if="tool.flow" class="badge flow">flow</span>
        </li>
      </ul>
      <h2>Requests the library built</h2>
      <ol class="calls">
        <li v-for="(call, i) in calls" :key="i">
          <code>{{ call.method }} {{ call.path }}</code>
          <span class="muted">
            {{ JSON.stringify(call.query) }}{{ call.body ? ` ${JSON.stringify(call.body)}` : "" }}
          </span>
          <span v-if="call.idempotencyKey" class="muted"> · idempotency</span>
        </li>
      </ol>
    </aside>
  </main>
</template>
