import { createApp } from "vue";
import { configureMcpVue, type ViewComponent } from "@zawmoelwin/mcp-view/vue";
import App from "./App.vue";
import "./styles.css";

// Same as the React entry: the glob path must be a literal written in this file (it is
// inlined at build time), and the folder has to be exactly `./mcp-views/*`. The registry
// keys by basename, so `card-grid.vue` is the display named "card-grid".
const globbed = import.meta.glob("./mcp-views/*", { eager: true });

const components: Record<string, ViewComponent> = {};
for (const [path, mod] of Object.entries(globbed)) {
  const name = path.split("/").pop()!.replace(/\.[^.]+$/, "");
  components[name] = (mod as { default: ViewComponent }).default;
}

configureMcpVue({ components });

createApp(App).mount("#root");
