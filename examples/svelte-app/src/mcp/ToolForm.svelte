<!--
  ToolForm for Svelte: core's createFormController bound to Svelte state, plus markup.
  Core does the rest: dependent fields clear, values are checked against the tool's
  schema, a write asks for confirmation, one idempotency key per set of values, one
  submit at a time, and the form locks after success.
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { createFormController, createFormGuard, type FormSpec, type FormSubmit } from "@zawmoelwin/mcp-view/core";
  import Input from "./Input.svelte";
  import OptionPicker from "./OptionPicker.svelte";

  type Props = { spec: FormSpec; initial?: Record<string, unknown>; submitLabel?: string; onSubmit: FormSubmit };
  let { spec, initial = {}, submitLabel, onSubmit }: Props = $props();

  // One guard for this slot, outside the controller: a form rebuilt mid-submit (a new spec
  // or prefill) still can't start a second submit.
  const guard = createFormGuard((values, submit) => onSubmit(values, submit));
  // Compare by JSON content, so an equal object from a parent update keeps the user's edits.
  const key = $derived(JSON.stringify([spec, initial]));
  // Rebuilt only when the key changes, not on a new but equal object.
  const form = $derived.by(() => (void key, untrack(() => createFormController({ spec, initial, guard }))));
  let f = $state.raw(untrack(() => form.get()));
  $effect(() => {
    f = form.get();
    return form.subscribe(() => (f = form.get()));
  });
</script>

<form aria-busy={f.pending} onsubmit={(e) => (e.preventDefault(), void form.submit())}>
  {#each f.spec.fields as field (field.name)}
    {@const onChange = (value: unknown) => form.setField(field.name, value)}
    <fieldset title={field.description} disabled={f.locked}>
      <legend>{field.label ?? field.name}{field.required ? " *" : ""}</legend>
      {#if field.type === "select" || field.type === "multiselect"}
        <OptionPicker {field} value={f.values[field.name]} values={f.values} {onChange} />
      {:else}
        <Input {field} value={f.values[field.name]} {onChange} />
      {/if}
    </fieldset>
  {/each}
  <!-- Prefilled values with no field are sent too: show them, so nothing goes unseen. -->
  {#if f.extra.length > 0}
    <fieldset disabled>
      <legend>Also sent</legend>
      <dl>
        {#each f.extra as name (name)}
          <dt>{name}</dt>
          <dd>{JSON.stringify(f.values[name])}</dd>
        {/each}
      </dl>
    </fieldset>
  {/if}
  <!-- The real tool from mcp-tools.json, not the model's labels. -->
  <p>Runs <code>{f.spec.tool}</code>{f.tool?.description ? `: ${f.tool.description}` : ""}</p>
  {#if f.confirming}
    <p role="status">This can change data. Check the values above, then confirm to run <code>{f.spec.tool}</code>.</p>
  {/if}
  {#if f.done && !f.pending && !f.error}<p role="status">Submitted</p>{/if}
  {#if f.error}<p role="alert">{f.error}</p>{/if}
  {#if f.confirming}<button type="button" onclick={form.cancelConfirm}>Back</button>{/if}
  <button type="submit" disabled={f.locked}>{f.confirming ? "Confirm" : (submitLabel ?? f.spec.submitLabel ?? "Submit")}</button>
</form>
