import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    // Agnostic core — pure TS, zero runtime deps.
    core: "core/index.ts",
    // React adapter — depends on `react` (peer).
    react: "react/index.ts",
    // Vue adapter — depends on `vue` (peer).
    vue: "vue/index.ts",
  },
  format: ["esm"],
  dts: true,
  clean: true,
  // `react` and `vue` are peer dependencies; never bundle them.
  external: ["react", "react/jsx-runtime", "vue"],
});
