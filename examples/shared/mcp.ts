/**
 * The whole library setup both apps share: where the three JSON files are, and the
 * transport that runs a request. Vite serves examples/fixtures/ as the apps' public dir.
 */
import { configureMcpCore } from "@zawmoelwin/mcp-view/core";
import { createTransport } from "./backend";

/** Resolves once the JSON files are loaded, with any URLs that failed; never rejects. */
export const mcpSetup = configureMcpCore({
  tools: "/mcp-tools.json",
  views: "/mcp-views.json",
  flows: "/mcp-flows.json",
  transport: createTransport({ delay: 250 }),
  // Open the app with ?strict to link params to pickers only through x-source. Without
  // it, an id param like order_id is also matched by name to a list tool (search_orders).
  strictSources: new URLSearchParams(location.search).has("strict"),
});
