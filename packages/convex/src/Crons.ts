import { type Crons as ConvexCrons, cronJobs, makeFunctionReference } from "convex/server";
import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";
import type { Args, FunctionDeclaration } from "./Function.ts";

type Schedulable = FunctionDeclaration<"mutation" | "action">;

/** Arguments are optional when the function takes none. */
type ArgsOf<F extends Schedulable> = {} extends Args<F> ? [args?: Args<F>] : [args: Args<F>];

/** A recurring run of a mutation or action. Pass it to {@link crons}. */
export interface CronJob {
  readonly schedule:
    | { readonly _tag: "Every"; readonly seconds: number }
    | { readonly _tag: "Cron"; readonly expression: string };
  readonly fn: Schedulable;
  readonly args: Record<string, unknown>;
}

// `convex/crons.ts` is evaluated when Convex loads it, outside any Effect:
// arguments that fail their schema fail the push, which is when to find out.
const encodeArgs = (fn: Schedulable, args: unknown) =>
  // oxlint-disable-next-line effecttsgo/schema-sync -- module-load boundary, see above
  Schema.encodeSync(fn.args)(args ?? {}) as Record<string, unknown>;

/**
 * Run a mutation or action every `interval`, a whole number of seconds or
 * more. The first run is one interval after the push.
 *
 * **Example:** Clear stale sessions every hour
 * ```typescript
 * Convex.every("1 hour", ClearStaleSessions)
 * ```
 */
export const every = <F extends Schedulable>(
  interval: Duration.Input,
  fn: F,
  ...args: ArgsOf<F>
): CronJob => ({
  schedule: {
    _tag: "Every",
    seconds: Math.round(Duration.toSeconds(Duration.fromInputUnsafe(interval))),
  },
  fn,
  args: encodeArgs(fn, args[0]),
});

/**
 * Run a mutation or action on a cron expression, in UTC, at minute
 * granularity: `"0 9 * * 1"` is 09:00 UTC every Monday.
 *
 * **Example:** A weekly digest
 * ```typescript
 * Convex.cron("0 9 * * 1", SendDigest, { audience: "everyone" })
 * ```
 */
export const cron = <F extends Schedulable>(
  expression: string,
  fn: F,
  ...args: ArgsOf<F>
): CronJob => ({
  schedule: { _tag: "Cron", expression },
  fn,
  args: encodeArgs(fn, args[0]),
});

/**
 * The `convex/crons.ts` default export: each job, keyed by its name. Convex
 * runs them with the arguments encoded by the function's schema, and shows
 * each by name in the dashboard.
 *
 * ### Scheduling Recurring Work
 * **Example:** `convex/crons.ts`
 * ```typescript
 * import * as Convex from "@alchemy.run/convex/Server";
 * import { ClearStaleSessions, SendDigest } from "../src/jobs.ts";
 *
 * export default Convex.crons({
 *   "clear stale sessions": Convex.every("1 hour", ClearStaleSessions),
 *   "weekly digest": Convex.cron("0 9 * * 1", SendDigest),
 * });
 * ```
 *
 * @primitive
 * @product Functions
 */
export const crons = (jobs: Record<string, CronJob>): ConvexCrons => {
  const scheduled = cronJobs();
  for (const [name, job] of Object.entries(jobs)) {
    // The reference is typed by the declaration, not Convex's generated API.
    const reference = makeFunctionReference<"mutation" | "action", any>(job.fn.path);
    if (job.schedule._tag === "Every") {
      scheduled.interval(name, { seconds: job.schedule.seconds }, reference, job.args);
    } else {
      scheduled.cron(name, job.schedule.expression, reference, job.args);
    }
  }
  return scheduled;
};
