<script lang="ts">
  import { onMount } from "svelte";
  import { callLog, onCall } from "../../shared/backend";
  import { CHIPS, createChat } from "../../shared/chat";
  import Wizard from "./mcp/Wizard.svelte";

  type Status = Awaited<ReturnType<ReturnType<typeof createChat>["start"]>>;

  const chat = createChat();
  let entries = $state.raw(chat.entries);
  let status = $state.raw<Status | null>(null);
  let draft = $state("");
  // callLog is a plain array; copy it on each request so the template sees the change.
  let calls = $state.raw([...callLog]);

  onMount(() => {
    const stops = [chat.subscribe((next) => (entries = next)), onCall(() => (calls = [...callLog]))];
    void chat.start().then((started) => (status = started));
    return () => stops.forEach((stop) => stop());
  });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    chat.send(draft);
    draft = "";
  }
</script>

<main class="app">
  <h1>mcp-view example — Svelte</h1>
  <p class="muted">
    {status?.model
      ? `Chatting with ${status.model}.`
      : "No model: free text goes through a regex stand-in. Start the dev server with CLAUDE=1 to chat with Claude."}
  </p>
  <p class="muted">
    No Svelte adapter ships with the library: <code>src/mcp/</code> binds core's
    <code>createWizardController</code> and <code>createFormController</code> in a few files.
  </p>
  {#each status?.failed ?? [] as url (url)}<p role="alert">Couldn't load {url}</p>{/each}

  <section class="chat">
    {#each entries as entry (entry.id)}
      <div class="msg {entry.role}">
        {#if entry.role === "wizard"}
          <!-- Every tool call, whatever its shape: a view, a form, a flow or a procedure. -->
          <Wizard intent={entry.intent} onDone={(state) => chat.wizardDone(entry, state)} />
        {:else}
          <p role={entry.role === "error" ? "alert" : undefined}>{entry.text}</p>
        {/if}
      </div>
    {/each}
  </section>

  <form class="composer" onsubmit={submit}>
    <input bind:value={draft} placeholder="Ask about an order…" disabled={!status} />
    <button type="submit" disabled={!status}>Send</button>
  </form>
  <div class="chips">
    {#each CHIPS as chip (chip.label)}
      <button type="button" disabled={!status} onclick={() => chat.send(chip.text, chip.turn)}>{chip.label}</button>
    {/each}
  </div>

  <aside class="side">
    <h2>Tools the model sees</h2>
    <ul>
      {#each status?.tools ?? [] as tool (tool.name)}
        <li><code>{tool.name}</code>{#if tool.flow}<span class="badge flow">flow</span>{/if}</li>
      {/each}
    </ul>
    <h2>Requests the library built</h2>
    <ol class="calls">
      {#each calls as call, i (i)}
        <li>
          <code>{call.method} {call.path}</code>
          <span class="muted">{JSON.stringify(call.query)}{call.body ? ` ${JSON.stringify(call.body)}` : ""}</span>
          {#if call.idempotencyKey}<span class="muted"> · idempotency</span>{/if}
        </li>
      {/each}
    </ol>
  </aside>
</main>
