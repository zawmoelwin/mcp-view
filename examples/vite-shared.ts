/**
 * Vite settings both apps share:
 *  - the library is read from its source (../core, ../react, ../vue), so `npm run dev`
 *    picks up library changes without building dist/;
 *  - examples/fixtures/ is the public dir, so the apps serve the one copy of the JSON;
 *  - with CLAUDE=1, /api/chat runs the conversation on Claude, server-side (the browser
 *    never sees a key). Without it the apps use their regex stand-in.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { IncomingMessage } from "node:http";
import { fileURLToPath } from "node:url";
import type { Plugin, UserConfig } from "vite";

const repo = fileURLToPath(new URL("..", import.meta.url));

export function sharedConfig(framework: Plugin | Plugin[], port: number, dedupe: string[]): UserConfig {
  return {
    plugins: [framework, claudeChat()],
    publicDir: "../fixtures",
    server: { port },
    resolve: {
      alias: [
        { find: /^@zawmoelwin\/mcp-view\/(core|react|vue)$/, replacement: `${repo}$1/index.ts` },
        { find: /^@zawmoelwin\/mcp-view$/, replacement: `${repo}core/index.ts` },
      ],
      // The library source sits outside this app; make its `import "react"` / `"vue"`
      // resolve to the app's copy, or hooks and reactivity break across two copies.
      dedupe,
    },
  };
}

const MODEL = "claude-opus-5-5";
const SYSTEM = `You run an order back office for the user through tools.
When the user asks to see or change something, call the matching tool straight away, even with parameters missing: the app shows the user a form for anything you leave out, and asks them to confirm before anything changes. Prefer a flow tool when one fits the request.
After a tool result, reply in one or two sentences.`;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function claudeChat(): Plugin {
  return {
    name: "claude-chat",
    configureServer(server) {
      if (!process.env.CLAUDE) return;
      // Credentials as the SDK finds them: ANTHROPIC_API_KEY, or an `ant auth login` profile.
      const client = new Anthropic();
      server.middlewares.use("/api/chat", async (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.method === "GET") return void res.end(JSON.stringify({ model: MODEL }));
        try {
          // ponytail: the browser sends the tool list; a production server builds it from
          // mcp-tools.json itself and checks who is asking.
          const { messages, tools } = JSON.parse(await readBody(req));
          const response = await client.beta.messages.create({
            model: MODEL,
            max_tokens: 16000,
            // If the model declines on safety grounds, the API retries on a fallback model.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            system: SYSTEM,
            tools,
            // One tool call at a time: each becomes one wizard, and a newer wizard freezes the
            // older ones. A task that needs several tools is a flow or a procedure instead.
            tool_choice: { type: "auto", disable_parallel_tool_use: true },
            messages,
          });
          res.end(JSON.stringify(response));
        } catch (error) {
          res.statusCode = error instanceof Anthropic.APIError ? (error.status ?? 502) : 500;
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        }
      });
    },
  };
}
