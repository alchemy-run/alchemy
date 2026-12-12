import * as Context from "effect/Context";

/**
 * The secrets of a running effectful Action (`event.secrets`). Auth0 hands
 * them to every call rather than the process environment, so the Action's
 * bootstrap provides them here when it builds the program, and the
 * Action's `RuntimeContext.get` reads them back. Empty outside an Action.
 */
export const ActionSecrets = Context.Reference<Readonly<Record<string, string | undefined>>>(
  "Auth0.ActionSecrets",
  { defaultValue: () => ({}) },
);
