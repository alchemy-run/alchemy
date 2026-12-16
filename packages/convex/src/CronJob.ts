import {
  type CronJob as ConvexCronJob,
  cronJobs,
  type Crons,
  makeFunctionReference,
} from "convex/server";
import type { JSONValue } from "convex/values";
import * as Cron from "effect/Cron";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Args, FunctionDeclaration } from "./Function.ts";

/**
 * One entry of `crons` of `Convex.Functions`: a function that Convex runs on
 * a schedule. Its key in `crons` is the name of the job.
 */
export interface CronJob<Path extends string = string> {
  /** A fixed interval, or a cron expression that Convex evaluates in UTC. */
  readonly schedule: Duration.Duration | Cron.Cron;
  /** The declaration of the mutation or action to run. */
  readonly function: FunctionDeclaration<"mutation" | "action", Path>;
  /** The arguments, as the declaration's schema decodes them. */
  readonly args: unknown;
}

/** The arguments of a job: none when every argument of the function is optional. */
type CronJobArgs<F extends FunctionDeclaration> =
  {} extends Args<F> ? [args?: Args<F>] : [args: Args<F>];

/**
 * A function that Convex runs on a schedule. A `Duration` is an interval of
 * whole seconds. A `Cron` is evaluated in UTC, to the minute.
 *
 * **Example:** Every hour, and every Monday at 09:00 UTC
 * ```typescript
 * crons: {
 *   "clear old messages": Convex.cronJob(Duration.hours(1), ClearMessages, { olderThanDays: 30 }),
 *   "weekly digest": Convex.cronJob(Cron.parseUnsafe("0 9 * * 1"), SendDigest),
 * }
 * ```
 */
export const cronJob = <F extends FunctionDeclaration<"mutation" | "action">>(
  schedule: Duration.Duration | Cron.Cron,
  fn: F,
  ...args: CronJobArgs<F>
): CronJob<F["path"]> => ({ schedule, function: fn, args: args[0] ?? {} });

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

const cronField = (values: ReadonlySet<number>, show: (value: number) => string = String) =>
  values.size === 0
    ? "*"
    : [...values]
        .toSorted((a, b) => a - b)
        .map(show)
        .join(",");

/**
 * The cron expression of Convex for `cron`: minute, hour, day of the month,
 * month, day of the week. Throws for what Convex cannot run.
 */
export const convexCronExpression = (name: string, cron: Cron.Cron): string => {
  const refuse = (why: string) => new Error(`The cron job "${name}" ${why}`);
  if (Option.isSome(cron.tz)) {
    const zone = cron.tz.value;
    const utc =
      zone._tag === "Offset" ? zone.offset === 0 : zone.id === "UTC" || zone.id === "Etc/UTC";
    if (!utc) {
      throw refuse("has a time zone. Convex evaluates a cron expression in UTC. Remove the zone.");
    }
  }
  if (cron.seconds.size !== 1 || !cron.seconds.has(0)) {
    throw refuse(
      "has a seconds field. A cron expression of Convex starts at the minute. Use a `Duration` for an interval below one minute.",
    );
  }
  if (cron.days.size > 0 && cron.weekdays.size > 0) {
    throw refuse(
      "limits both the day of the month and the day of the week. Cron parsers do not agree on what that means. Limit one of them.",
    );
  }
  return [
    cronField(cron.minutes),
    cronField(cron.hours),
    cronField(cron.days),
    cronField(cron.months),
    // By name: parsers do not agree on the number of Sunday.
    cronField(cron.weekdays, (day) => WEEKDAYS[day] ?? String(day)),
  ].join(" ");
};

/** An interval as `crons.interval` of Convex takes it. */
type Interval = Parameters<Crons["interval"]>[1];

/** The interval of Convex for `duration`: whole hours, minutes or seconds. Throws for another duration. */
export const convexInterval = (name: string, duration: Duration.Duration): Interval => {
  const millis = Duration.toMillis(duration);
  const seconds = millis / 1000;
  if (!Number.isInteger(seconds) || seconds <= 0) {
    throw new Error(
      `The cron job "${name}" has an interval of ${Duration.format(duration)}. Convex takes a whole number of seconds, above zero.`,
    );
  }
  if (seconds % 3600 === 0) return { hours: seconds / 3600 };
  if (seconds % 60 === 0) return { minutes: seconds / 60 };
  return { seconds };
};

/**
 * Convex's own list of jobs: what `cronJobs()` of `convex/server` returns,
 * with the jobs that were added to it. `crons` of `Convex.Functions` takes
 * it in place of jobs made with {@link cronJob}.
 */
export interface ConvexCronJobs {
  readonly isCrons: true;
  readonly crons: Readonly<Record<string, ConvexCronJob>>;
}

/** Whether a value is Convex's own list of jobs. */
export const isConvexCronJobs = (value: unknown): value is ConvexCronJobs =>
  typeof value === "object" &&
  value !== null &&
  "isCrons" in value &&
  value.isCrons === true &&
  "crons" in value &&
  typeof value.crons === "object" &&
  value.crons !== null;

/**
 * A job as plain data: what the generated `crons` module is written from. It
 * is a part of the resource's props, so the arguments are in the state.
 */
export interface CronJobSpec {
  readonly name: string;
  /** The path of the function, such as `messages:add`. */
  readonly path: string;
  /** The encoded arguments, in the JSON form of Convex values. */
  readonly args: JSONValue;
  readonly schedule: ConvexCronJob["schedule"];
}

/** The jobs of Convex's own list, as plain data. */
export const convexCronJobSpecs = (jobs: ConvexCronJobs): ReadonlyArray<CronJobSpec> =>
  Object.entries(jobs.crons).map(([name, job]) => {
    // Convex keeps the arguments as a list of one JSON value.
    const [args] = Array.isArray(job.args) ? job.args : [job.args];
    return { name, path: job.name, args: args ?? {}, schedule: job.schedule };
  });

/**
 * What Convex makes of `jobs`, as plain data. Throws when Convex refuses a
 * job: an invalid name, arguments that the schema of the function refuses,
 * or a schedule that it cannot run.
 */
export const cronJobSpecs = (
  jobs: Readonly<Record<string, CronJob>>,
): ReadonlyArray<CronJobSpec> => {
  const crons = cronJobs();
  for (const [name, job] of Object.entries(jobs)) {
    const reference = makeFunctionReference<"mutation" | "action">(job.function.path);
    // oxlint-disable-next-line effecttsgo/schema-sync -- Convex's own list of jobs is filled by plain calls
    const args: Record<string, unknown> = Schema.encodeUnknownSync(job.function.args)(job.args);
    if (Cron.isCron(job.schedule)) {
      crons.cron(name, convexCronExpression(name, job.schedule), reference, args);
    } else {
      crons.interval(name, convexInterval(name, job.schedule), reference, args);
    }
  }
  return convexCronJobSpecs(crons);
};
