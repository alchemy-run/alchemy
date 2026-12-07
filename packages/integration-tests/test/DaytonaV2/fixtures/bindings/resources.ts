import * as DaytonaV2 from "@alchemy.run/daytona/v2";

/** The host program runs with `node`; the platform default image has none. */
export const NodeImage = DaytonaV2.Image("Node", { image: "node:22-bookworm-slim" });

/**
 * A sandbox the host reaches through `ConnectSandbox` and snapshots through
 * `CreateSnapshot` (capture needs a persistent sandbox).
 */
export const Target = DaytonaV2.Sandbox("Target", { persistent: true });

/** A runtime-created object's name, unique per test stage so users and worktrees don't collide. */
export const fxName = (stage: string, what: string) =>
  `alchemy-fx-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${what}`;

/** The probe secret's name (secret names are env-var shaped). */
export const fxSecretName = (stage: string) =>
  `ALCHEMY_FX_${stage.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_PROBE`;
