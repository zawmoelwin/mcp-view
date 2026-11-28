import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { configureMcpReact } from "@zawmoelwin/mcp-view/react";
import App from "./App";
import TagPicker from "./fields/TagPicker";
import "../../shared/styles.css";

configureMcpReact({
  // Views register by file name: mcp-views/card-grid.tsx is the display "card-grid". The
  // glob must be a literal in this file (Vite inlines it at build time).
  viewModules: import.meta.glob("./mcp-views/*", { eager: true }),
  // Form fields by type; types not listed keep the built-in inputs.
  fields: { multiselect: TagPicker },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
