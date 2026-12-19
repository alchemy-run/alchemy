import * as AI from "@alchemy.run/ai";
import * as AIDaytona from "@alchemy.run/ai/Daytona";
import * as Daytona from "@alchemy.run/daytona";
import * as Layer from "effect/Layer";

/**
 * Daytona finds a sandbox by its name and stops it on `suspend`, keeping
 * its disk. Daytona stops a sandbox idle for fifteen minutes, or eight hours
 * after it starts, and the next `open` starts it again.
 */
export const DaytonaSandbox = AIDaytona.Sandboxes(
  Daytona.Image("DaytonaBase", { image: "node:22-bookworm" }),
).pipe(Layer.provide(AI.EphemeralWorkspaces));
