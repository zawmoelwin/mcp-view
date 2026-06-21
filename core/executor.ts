/**
 * Tool executor — derives a transport-neutral request from a tool's _meta + schema
 * and hands it to the injected transport. No HTTP client here.
 */
import { getCoreConfig, getMcpToolByName } from "./config";
import type { McpToolMeta } from "./types";

function fillPath(path: string, input: Record<string, unknown>): string {
  return path.replace(/\{([^}]+)\}/g, (_, key) =>
    input[key] != null ? String(input[key]) : `{${key}}`,
  );
}

function separateParams(tool: McpToolMeta, input: Record<string, unknown>) {
  const props = tool.inputSchema?.properties ?? {};
  const pathKeys = new Set(Object.keys(props).filter((k) => props[k]._in === "path"));
  const bodyKeys = new Set(Object.keys(props).filter((k) => props[k]._in === "body"));

  const query: Record<string, unknown> = {};
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (pathKeys.has(k)) continue;
    if (bodyKeys.has(k)) body[k] = v;
    else query[k] = v;
  }
  return { query, body };
}

export async function executeTool(
  toolName: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const tool = getMcpToolByName(toolName);
  if (!tool) throw new Error(`Unknown tool: ${toolName}`);

  const { method, path } = tool._meta;
  const filledPath = fillPath(path.replace("/api/v1", ""), input);
  const { query, body } = separateParams(tool, input);

  return getCoreConfig().transport({
    method,
    path: filledPath,
    query,
    body: Object.keys(body).length > 0 ? body : null,
  });
}
