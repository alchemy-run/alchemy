import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

/**
 * A Workflow of its own for `/workflow/burst/`: Cloudflare rate-limits starts
 * per Workflow, so a burst here leaves {@link TestWorkflow}'s starts alone.
 */
export default class BurstWorkflow extends Cloudflare.Workflow<BurstWorkflow>()(
  "BurstWorkflow",
  Effect.gen(function* () {
    return Effect.fn(function* () {
      return "started";
    });
  }),
) {}
