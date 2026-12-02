<!-- The built-in inputs for one field: checkbox, date, number, text, or JSON in a textarea. -->
<script lang="ts">
  import { untrack } from "svelte";
  import { fromDateInput, toDateInput, type FormFieldSpec } from "@zawmoelwin/mcp-view/core";

  let { field, value, onChange }: { field: FormFieldSpec; value: unknown; onChange: (value: unknown) => void } = $props();
  const name = $derived(field.label ?? field.name);
  const numeric = $derived(field.type === "integer" || field.type === "number");
  // JSON: keep the text the user typed, even while it doesn't parse yet. Starts from the
  // first value only; a new prefill remounts the form.
  let raw = $state(untrack(() => (value == null ? "" : JSON.stringify(value, null, 2))));
</script>

{#if field.type === "boolean"}
  <input type="checkbox" aria-label={name} checked={value === true} onchange={(e) => onChange(e.currentTarget.checked)} />
{:else if field.type === "date" || field.type === "datetime"}
  <input
    aria-label={name}
    type={field.type === "date" ? "date" : "datetime-local"}
    value={toDateInput(field.type, value)}
    oninput={(e) => onChange(fromDateInput(field.type, e.currentTarget.value))}
  />
{:else if field.type === "json"}
  <textarea
    aria-label={name}
    rows={Math.min(12, raw.split("\n").length + 1)}
    value={raw}
    oninput={(e) => {
      raw = e.currentTarget.value;
      try {
        onChange(raw.trim() ? JSON.parse(raw) : undefined);
        e.currentTarget.setCustomValidity("");
      } catch {
        e.currentTarget.setCustomValidity("Invalid JSON");
      }
    }}
  ></textarea>
{:else}
  <input
    aria-label={name}
    type={numeric ? "number" : "text"}
    step={field.type === "integer" ? 1 : "any"}
    min={numeric ? field.minimum : undefined}
    max={numeric ? field.maximum : undefined}
    minlength={numeric ? undefined : field.minLength}
    maxlength={numeric ? undefined : field.maxLength}
    value={value == null ? "" : String(value)}
    oninput={(e) => {
      const text = e.currentTarget.value;
      onChange(text === "" ? undefined : numeric ? Number(text) : text);
    }}
  />
{/if}
