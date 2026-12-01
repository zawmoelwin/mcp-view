import { createApp } from "vue";
import { McpView } from "@zawmoelwin/mcp-view/vue";
import App from "./App.vue";
import TagPicker from "./fields/TagPicker.vue";
import StepFrame from "./wizard/StepFrame.vue";
import "../../shared/styles.css";

createApp(App)
  .use(McpView, {
    // Views register by file name: mcp-views/card-grid.vue is the display "card-grid". The
    // glob must be a literal in this file (Vite inlines it at build time).
    viewModules: import.meta.glob("./mcp-views/*", { eager: true }),
    // Form fields by type; types not listed keep the built-in inputs.
    fields: { multiselect: TagPicker },
    // WizardRunner's pieces; unlisted ones (row picker, form, status, Back) keep the default.
    wizard: { Frame: StepFrame },
  })
  .mount("#root");
