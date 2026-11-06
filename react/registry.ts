/**
 * React view registry — the ONLY place that knows about React components.
 * See core/registry.ts for how names map to components.
 */
import { createRegistry, type RegistryConfig } from "../core/registry";
import type { ViewComponent } from "./types";

export type ReactViewConfig = RegistryConfig<ViewComponent>;

const registry = createRegistry<ViewComponent>();

export const configureMcpReact = registry.configure;
export const resolveComponent = registry.resolve;
