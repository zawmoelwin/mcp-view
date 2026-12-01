/**
 * React view registry — the ONLY place that knows about React components.
 * See core/registry.ts for how names map to components.
 */
import type { ComponentType } from "react";
import { createRegistry, type RegistryConfig } from "../core/registry";
import type { FieldComponentProps, FormFieldSpec } from "../core/types";
import type { ViewComponent } from "./types";
import type { WizardComponents } from "./wizard";

export type FieldComponent = ComponentType<FieldComponentProps>;

export type ReactViewConfig = RegistryConfig<ViewComponent> & {
  /** Form field components by field type; unlisted types use the built-in inputs. */
  fields?: Partial<Record<FormFieldSpec["type"], FieldComponent>>;
  /** WizardRunner's pieces (row picker, form, status, Back, frame); unlisted ones keep the default. */
  wizard?: Partial<WizardComponents>;
};

const registry = createRegistry<ViewComponent>();
let fields: ReactViewConfig["fields"] = {};
let wizard: Partial<WizardComponents> = {};

export function configureMcpReact(cfg: ReactViewConfig): void {
  registry.configure(cfg);
  fields = { ...cfg.fields };
  wizard = { ...cfg.wizard };
}

/** The app-wide WizardRunner pieces set with configureMcpReact({ wizard }). */
export const resolveWizardComponents = (): Partial<WizardComponents> => wizard;

export const resolveComponent = registry.resolve;

/** The host's component for a field type, or null for the built-in one. */
export const resolveField = (type: FormFieldSpec["type"]): FieldComponent | null =>
  (Object.hasOwn(fields!, type) && fields![type]) || null;
