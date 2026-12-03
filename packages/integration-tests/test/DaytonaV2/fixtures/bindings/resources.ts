import * as DaytonaV2 from "@alchemy.run/daytona-v2";

/** The host program runs with `node`; the platform default image has none. */
export const NodeImage = DaytonaV2.Image("Node", { image: "node:22-bookworm-slim" });

/**
 * A sandbox the host reaches through `ConnectSandbox` and snapshots through
 * `CreateSnapshot` (capture needs a persistent sandbox).
 */
export const Target = DaytonaV2.Sandbox("Target", { persistent: true });
