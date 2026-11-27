/**
 * Vue view registry — the ONLY place that knows about Vue components.
 * See core/registry.ts for how names map to components.
 */
import type { Component } from "vue";
import { createRegistry, type RegistryConfig } from "../core/registry";
import type { FormFieldSpec } from "../core/types";
import type { ViewComponent } from "./types";

/** Receives FieldComponentProps (from core) as props. */
export type FieldComponent = Component;

export type VueViewConfig = RegistryConfig<ViewComponent> & {
  /** Form field components by field type; unlisted types use the built-in inputs. */
  fields?: Partial<Record<FormFieldSpec["type"], FieldComponent>>;
};

const registry = createRegistry<ViewComponent>();
let fields: VueViewConfig["fields"] = {};

export function configureMcpVue(cfg: VueViewConfig): void {
  registry.configure(cfg);
  fields = { ...cfg.fields };
}

export const resolveComponent = registry.resolve;

/** The host's component for a field type, or null for the built-in one. */
export const resolveField = (type: FormFieldSpec["type"]): FieldComponent | null =>
  (Object.hasOwn(fields!, type) && fields![type]) || null;
