import type { Plugin } from "vue";
import { ToolForm } from "./form";
import { configureMcpVue, type VueViewConfig } from "./registry";
import { WizardRunner } from "./wizard";

/**
 * `app.use(McpView, { viewModules: import.meta.glob("./mcp-views/*", { eager: true }) })`:
 * registers <McpToolForm> and <McpWizardRunner> globally and, when given, the view
 * components (same config as configureMcpVue). Importing the components works too.
 */
export const McpView: Plugin<[VueViewConfig?]> = {
  install(app, config) {
    if (config) configureMcpVue(config);
    app.component("McpToolForm", ToolForm);
    app.component("McpWizardRunner", WizardRunner);
  },
};

declare module "vue" {
  interface GlobalComponents {
    McpToolForm: typeof ToolForm;
    McpWizardRunner: typeof WizardRunner;
  }
}
