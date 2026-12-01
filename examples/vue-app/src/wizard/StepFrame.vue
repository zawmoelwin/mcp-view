<script setup lang="ts">
// Replaces WizardRunner's frame app-wide (main.ts): a "step 2 of 4" header over the
// built-in steps. It gets the whole wizard controller; everything inside stays default.
import { computed } from "vue";
import type { WizardController } from "@zawmoelwin/mcp-view/vue";

const props = defineProps<{ frozen: boolean; busy: boolean; wizard: WizardController }>();
const total = computed(() => props.wizard.state?.flow.steps.length ?? 0);
const at = computed(() => (props.wizard.state?.stepIndex ?? 0) + 1);
</script>

<template>
  <fieldset class="wizard" :disabled="frozen" :aria-busy="busy">
    <legend v-if="total > 1">
      {{ wizard.state!.flow.label }} · {{ wizard.done ? "done" : `step ${at} of ${total}` }}
    </legend>
    <p v-if="frozen" role="status">Closed: a newer request replaced this one.</p>
    <slot />
  </fieldset>
</template>
