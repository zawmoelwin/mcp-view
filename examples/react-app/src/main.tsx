import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { configureMcpReact } from "@zawmoelwin/mcp-view/react";
import App from "./App";
import "./styles.css";

// The glob path must be a literal written in this file (it is inlined at build time),
// and the folder name has to be exactly `./mcp-views/*`. Views register by basename.
configureMcpReact({ viewModules: import.meta.glob("./mcp-views/*", { eager: true }) });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
