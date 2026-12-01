/**
 * Vue view resolution: (toolName, result) --(core resolveView)--> name --(registry)--> component.
 * Falls back to a built-in raw-JSON renderer so a missing view never crashes.
 */
import { defineComponent, h } from "vue";
import { getViewKey, resolveView, safeStringify } from "../core";
import { resolveComponent } from "./registry";
import type { ViewComponent } from "./types";

const RawJsonView = defineComponent({
  name: "RawJsonView",
  props: {
    result: { type: null, required: false, default: undefined },
  },
  setup(props) {
    return () =>
      h(
        "pre",
        { class: "text-xs overflow-auto whitespace-pre-wrap bg-muted rounded-md p-3 max-h-96" },
        safeStringify(props.result),
      );
  },
}) as ViewComponent;

/** @deprecated Ignores `_default` and `rules`; use getToolDisplay(toolName, result). */
export function getToolView(toolName: string): ViewComponent {
  return resolveComponent(getViewKey(toolName)) ?? RawJsonView;
}

/** Resolve a view component by its NAME (used by the wizard to render step views). */
export function getViewByName(name: string | undefined): ViewComponent {
  return resolveComponent(name) ?? RawJsonView;
}

/**
 * Shape-aware resolution: pick the component + config for a tool's response using
 * the (expanded) mcp-views.json entry. `component` and `display` are both resolved
 * as registry names — register the actual components in your adapter. Falls back to
 * the raw-JSON view.
 */
export function getToolDisplay(
  toolName: string,
  result: unknown,
): { Component: ViewComponent; config?: Record<string, unknown> } {
  const spec = resolveView(toolName, result);
  const Component =
    resolveComponent(spec.component) ?? resolveComponent(spec.display) ?? RawJsonView;
  return { Component, config: spec.config };
}
