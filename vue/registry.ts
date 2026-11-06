/**
 * Vue view registry — the ONLY place that knows about Vue components.
 * See core/registry.ts for how names map to components.
 */
import { createRegistry, type RegistryConfig } from "../core/registry";
import type { ViewComponent } from "./types";

export type VueViewConfig = RegistryConfig<ViewComponent>;

const registry = createRegistry<ViewComponent>();

export const configureMcpVue = registry.configure;
export const resolveComponent = registry.resolve;
