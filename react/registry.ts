/**
 * React view registry — the ONLY place that knows about React components.
 * See core/registry.ts for how names map to components.
 */
import type { ComponentType } from "react";
import { createRegistry, type RegistryConfig } from "../core/registry";
import type { FieldComponentProps, FormFieldSpec } from "../core/types";
import type { ViewComponent } from "./types";

export type FieldComponent = ComponentType<FieldComponentProps>;

export type ReactViewConfig = RegistryConfig<ViewComponent> & {
  /** Form field components by field type; unlisted types use the built-in inputs. */
  fields?: Partial<Record<FormFieldSpec["type"], FieldComponent>>;
};

const registry = createRegistry<ViewComponent>();
let fields: ReactViewConfig["fields"] = {};

export function configureMcpReact(cfg: ReactViewConfig): void {
  registry.configure(cfg);
  fields = { ...cfg.fields };
}

export const resolveComponent = registry.resolve;

/** The host's component for a field type, or null for the built-in one. */
export const resolveField = (type: FormFieldSpec["type"]): FieldComponent | null =>
  (Object.hasOwn(fields!, type) && fields![type]) || null;
