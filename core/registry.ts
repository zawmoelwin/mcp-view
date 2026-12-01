/**
 * Name → component registry shared by the UI adapters. Generic over the component
 * type, so the core stays framework-free.
 *
 * Maps a component NAME (from mcp-views.json, resolved by the core) to an actual
 * component, via an import.meta.glob() of the view folder (hybrid) plus an
 * optional explicit overrides map that wins over the glob.
 */
export type RegistryConfig<C> = {
  /** result of import.meta.glob("<view-folder>/*", { eager: true }) */
  viewModules?: Record<string, unknown>;
  /** explicit component overrides/additions, keyed by name (wins over the glob) */
  components?: Record<string, C>;
};

export function createRegistry<C>() {
  let components: Record<string, C> = {};

  return {
    configure(cfg: RegistryConfig<C>): void {
      const index: Record<string, C> = {};
      for (const [path, mod] of Object.entries(cfg.viewModules ?? {})) {
        const base = path.split("/").pop()?.replace(/\.[^.]+$/, "");
        const comp = (mod as { default?: C })?.default;
        if (base && comp) index[base] = comp;
      }
      components = { ...index, ...cfg.components }; // explicit overrides win (hybrid)
    },

    /** Resolve a component NAME to a component, or null if unknown. */
    resolve(name: string | undefined): C | null {
      // Own keys only: an LLM-chosen name like "constructor" must not resolve to Object.
      return (name && Object.hasOwn(components, name) && components[name]) || null;
    },
  };
}
