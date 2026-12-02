import { mount } from "svelte";
import App from "./App.svelte";
import { configureMcpSvelte } from "./mcp/registry";
import "../../shared/styles.css";

// Views register by file name, like the React and Vue apps: mcp-views/card-grid.svelte is
// the display "card-grid". The glob must be a literal in this file.
configureMcpSvelte({ viewModules: import.meta.glob("./mcp-views/*.svelte", { eager: true }) });

mount(App, { target: document.getElementById("root")! });
