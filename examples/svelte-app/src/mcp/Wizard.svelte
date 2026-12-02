<!--
  WizardRunner for Svelte: core's createWizardController bound to Svelte state, plus
  markup. Core keeps the safety rules: automatic reads run once and never a write, stop()
  cancels calls, a late result only lands on its own step, Back never passes a write or
  runs during a submit, onDone fires once, and an older unfinished wizard freezes.
  Mount one per tool call, in a {#key} on the call's id.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { createWizardController, previousPick, type McpIntent, type WizardState } from "@zawmoelwin/mcp-view/core";
  import { viewFor } from "./registry";
  import ToolForm from "./ToolForm.svelte";

  let { intent, onDone }: { intent: McpIntent; onDone?: (state: WizardState) => void } = $props();

  // svelte-ignore state_referenced_locally
  const wizard = createWizardController(intent, { onDone: (state) => onDone?.(state) });
  let w = $state.raw(wizard.get());
  onMount(() => {
    const off = wizard.subscribe(() => (w = wizard.get()));
    wizard.start();
    return () => (wizard.stop(), off());
  });

  // The select step's picked rows; back on this step, start from the earlier pick.
  let chosen = $state<number[]>([]);
  $effect.pre(() => {
    if (w.step?.kind === "select") chosen = previousPick(w.step);
  });
  const total = $derived(w.state?.flow.steps.length ?? 0);
</script>

{#if w.error}
  <p role="alert">{w.error}</p>
{:else}
  <!-- Frozen, not removed: what the user saw stays on screen. -->
  <fieldset class="wizard" disabled={w.frozen} aria-busy={w.loading}>
    {#if total > 1}
      <legend>{w.state?.flow.label} · {w.done ? "done" : `step ${(w.state?.stepIndex ?? 0) + 1} of ${total}`}</legend>
    {/if}
    {#if w.frozen}<p role="status">Closed: a newer request replaced this one.</p>{/if}

    {#each w.results as r (r.stepId)}
      {@const { View, config } = viewFor(r.toolName, r.result, r.view)}
      <View toolName={r.toolName} input={r.input} result={r.result} {config} />
    {/each}

    {#if w.step?.kind === "select"}
      {@const step = w.step}
      {@const rows = step.selectFrom ?? []}
      {@const multi = step.selectMode === "multi"}
      <form onsubmit={(e) => (e.preventDefault(), wizard.pick(multi ? chosen.map((i) => rows[i]) : rows[chosen[0]]))}>
        {#if rows.length === 0}<p>Nothing to choose from</p>{/if}
        <ul>
          {#each rows as _, i (i)}
            <li>
              <label>
                <input
                  type={multi ? "checkbox" : "radio"}
                  name={step.stepId}
                  checked={chosen.includes(i)}
                  onchange={() => (chosen = !multi ? [i] : chosen.includes(i) ? chosen.filter((c) => c !== i) : [...chosen, i])}
                />
                {step.selectLabels?.[i]}
              </label>
            </li>
          {/each}
        </ul>
        <button type="submit" disabled={chosen.length === 0}>{step.action.label}</button>
      </form>
    {:else if w.step?.autoRun}
      {#if w.loading}<p role="status">Loading…</p>{/if}
      {#if w.loadError}
        <p role="alert">{w.loadError}</p>
        <button type="button" onclick={wizard.retry}>Retry</button>
      {/if}
    {:else if w.step?.form}
      {#key w.step.stepId}
        <ToolForm
          spec={w.step.form}
          initial={{ ...w.step.inputs, ...w.step.previous?.input }}
          submitLabel={w.step.action.label}
          onSubmit={wizard.submit}
        />
      {/key}
    {/if}

    {#if w.canGoBack}<button type="button" onclick={wizard.back}>Back</button>{/if}
  </fieldset>
{/if}
