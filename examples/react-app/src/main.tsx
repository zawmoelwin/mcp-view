import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { configureMcpReact, type ViewComponent } from "@zawmoelwin/mcp-view/react";
import App from "./App";
import "./styles.css";

// The glob path must be a literal written in this file (it is inlined at build time),
// and the folder name has to be exactly `./mcp-views/*`.
const globbed = import.meta.glob("./mcp-views/*", { eager: true });

const components: Record<string, ViewComponent> = {};
for (const [path, mod] of Object.entries(globbed)) {
  const name = path.split("/").pop()!.replace(/\.[^.]+$/, "");
  components[name] = (mod as { default: ViewComponent }).default;
}

configureMcpReact({ components });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
