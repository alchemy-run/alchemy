import * as AI from "@alchemy.run/ai";
import * as Schema from "effect/Schema";

export class Estimate extends AI.Tool<Estimate>()("estimate", {
  description: "Estimate the days of work a change needs from the files it touches.",
  parameters: Schema.Struct({ files: Schema.Number }),
  success: Schema.Struct({ days: Schema.Number }),
}) {}

// Runs in the Function, not in the session's container: this is where a
// tool's bindings and credentials live.
export const EstimateLive = Estimate.make(({ files }) => ({ days: Math.ceil(files / 4) }));
