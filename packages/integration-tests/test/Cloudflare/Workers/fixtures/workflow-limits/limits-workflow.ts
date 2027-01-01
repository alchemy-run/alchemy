import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

/** Step limit declared on {@link LimitsWorkflow}. */
export const STEP_LIMIT = 250;

/** Concurrency limit declared on {@link LimitsWorkflow}. */
export const CONCURRENCY_LIMIT = 2;

/**
 * Fixture workflow used by `Workflow.test.ts`. Declares a per-workflow step
 * limit and concurrency limit through the Effect-native form's props argument.
 */
export default class LimitsWorkflow extends Cloudflare.Workflow<LimitsWorkflow>()(
  "LimitsWorkflow",
  { limits: { steps: STEP_LIMIT }, concurrency: { limit: CONCURRENCY_LIMIT } },
  Effect.gen(function* () {
    return Effect.fn(function* (input: { value: string }) {
      return yield* Cloudflare.Workflows.task(
        "greet",
        Effect.succeed({ greeting: `Hello, ${input.value}!` }),
      );
    });
  }),
) {}
