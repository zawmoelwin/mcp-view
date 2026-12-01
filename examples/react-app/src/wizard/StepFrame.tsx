import type { WizardComponents } from "@zawmoelwin/mcp-view/react";

/**
 * Replaces WizardRunner's frame app-wide (main.tsx): a "step 2 of 4" header over the
 * built-in steps. It gets the whole wizard controller; everything inside stays default.
 */
const StepFrame: WizardComponents["Frame"] = ({ frozen, busy, wizard, children }) => {
  const total = wizard.state?.flow.steps.length ?? 0;
  const at = (wizard.state?.stepIndex ?? 0) + 1;
  return (
    <fieldset className="wizard" disabled={frozen} aria-busy={busy}>
      {total > 1 && (
        <legend>
          {wizard.state!.flow.label} · {wizard.done ? "done" : `step ${at} of ${total}`}
        </legend>
      )}
      {frozen && <p role="status">Closed: a newer request replaced this one.</p>}
      {children}
    </fieldset>
  );
};

export default StepFrame;
