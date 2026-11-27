import { createApp } from "vue";
import { McpView } from "@zawmoelwin/mcp-view/vue";
import App from "./App.vue";
import "./styles.css";

// Same as the React entry: the glob path must be a literal written in this file (it is
// inlined at build time), and the folder has to be exactly `./mcp-views/*`. The registry
// keys by basename, so `card-grid.vue` is the display named "card-grid". McpView also
// registers <McpToolForm> and <McpWizardRunner> for every template.
createApp(App)
  .use(McpView, { viewModules: import.meta.glob("./mcp-views/*", { eager: true }) })
  .mount("#root");
