/**
 * React view registry — the ONLY place that knows about React components.
 *
 * Maps a component NAME (from mcp-views.json, resolved by the core) to an actual
 * React component, via an import.meta.glob() of the view folder (hybrid) plus an
 * optional explicit overrides map that wins over the glob.
 */
import type { ViewComponent } from "./types";

let _viewModules: Record<string, unknown> = {};
let _components: Record<string, ViewComponent> = {};
let _globIndex: Record<string, ViewComponent> | null = null;

export type ReactViewConfig = {
  /** result of import.meta.glob("<view-folder>/*.tsx", { eager: true }) */
  viewModules?: Record<string, unknown>;
  /** explicit component overrides/additions, keyed by name (wins over the glob) */
  components?: Record<string, ViewComponent>;
};

export function configureMcpReact(cfg: ReactViewConfig): void {
  _viewModules = cfg.viewModules ?? {};
  _components = cfg.components ?? {};
  _globIndex = null;
}

function globIndex(): Record<string, ViewComponent> {
  if (_globIndex) return _globIndex;
  const index: Record<string, ViewComponent> = {};
  for (const [path, mod] of Object.entries(_viewModules)) {
    const base = path.split("/").pop()?.replace(/\.[^.]+$/, "");
    const comp = (mod as { default?: ViewComponent })?.default;
    if (base && comp) index[base] = comp;
  }
  _globIndex = index;
  return index;
}

/** Resolve a component NAME to a React component, or null if unknown. */
export function resolveComponent(name: string | undefined): ViewComponent | null {
  if (!name) return null;
  return _components[name] ?? globIndex()[name] ?? null; // explicit overrides win (hybrid)
}
