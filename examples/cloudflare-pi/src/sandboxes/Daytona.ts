import * as AIDaytona from "@alchemy.run/ai/Daytona";
import * as Daytona from "@alchemy.run/daytona";

/**
 * Daytona finds a sandbox by its name and stops it on `suspend`, keeping
 * its disk. Daytona stops a sandbox idle for fifteen minutes, or eight hours
 * after it starts, and the next `open` starts it again.
 */
export const DaytonaSandbox = AIDaytona.Sandboxes(
  Daytona.Image("DaytonaBase", { image: "node:22-bookworm" }),
);
