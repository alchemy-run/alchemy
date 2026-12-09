import { cronJobs, type Crons, makeFunctionReference } from "convex/server";
import * as Cron from "effect/Cron";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Args, FunctionDeclaration } from "./Function.ts";
import { type ModuleBase, ModuleTypeId } from "./Module.ts";

/** One entry of {@link CronsModule}: a function that Convex runs on a schedule. */
export interface CronJob {
  /** The name of the job. A push takes each name one time. */
  readonly name: string;
  /** A fixed interval, or a cron expression that Convex evaluates in UTC. */
  readonly schedule: Duration.Duration | Cron.Cron;
  /** The declaration of the mutation or action to run. */
  readonly function: FunctionDeclaration<"mutation" | "action">;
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
 * Convex.cronJob("clear old messages", Duration.hours(1), ClearMessages, { olderThanDays: 30 });
 * Convex.cronJob("weekly digest", Cron.parseUnsafe("0 9 * * 1"), SendDigest);
 * ```
 */
export const cronJob = <F extends FunctionDeclaration<"mutation" | "action">>(
  name: string,
  schedule: Duration.Duration | Cron.Cron,
  fn: F,
  ...args: CronJobArgs<F>
): CronJob => ({ name, schedule, function: fn, args: args[0] ?? {} });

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

export interface CronsModuleProps {
  /** The file that exports the class: `import.meta.url`. */
  readonly main: string;
  /** Every scheduled job of the app, each made with {@link cronJob}. */
  readonly jobs: ReadonlyArray<CronJob>;
}

/** What `Convex.Functions` reads from a class made with {@link CronsModule}. */
export interface AnyCronsModule extends ModuleBase {
  readonly kind: "crons";
  readonly jobs: ReadonlyArray<CronJob>;
  /** The default export of `crons.ts`. */
  readonly serve: () => Crons;
}

export interface CronsModuleClass extends AnyCronsModule {
  new (_: never): {};
}

/**
 * Exploration: `crons.ts` of the functions folder as a class. It lists the
 * scheduled jobs of the app. A job names a function by its declaration, so
 * the file needs no handler code. A push takes one crons module, and each
 * function that a job names must be in a module of the same push.
 *
 * **Example:** One job
 * ```typescript
 * export class Crons extends Convex.CronsModule<Crons>()({
 *   main: import.meta.url,
 *   jobs: [Convex.cronJob("clear old messages", Duration.hours(1), ClearMessages)],
 * }) {}
 * ```
 */
export const CronsModule =
  <_Self>() =>
  (props: CronsModuleProps): CronsModuleClass =>
    class {
      static readonly [ModuleTypeId]: typeof ModuleTypeId = ModuleTypeId;
      static readonly kind = "crons";
      static readonly main = props.main;
      static readonly jobs = props.jobs;
      static readonly serve = () => {
        const crons = cronJobs();
        for (const job of props.jobs) {
          const reference = makeFunctionReference<"mutation" | "action">(job.function.path);
          // oxlint-disable-next-line effecttsgo/schema-sync -- Convex reads the jobs from the value that the module exports
          const args: Record<string, unknown> = Schema.encodeUnknownSync(job.function.args)(
            job.args,
          );
          // Convex throws for a name that it has already, and for an invalid name.
          if (Cron.isCron(job.schedule)) {
            crons.cron(job.name, convexCronExpression(job.name, job.schedule), reference, args);
          } else {
            crons.interval(job.name, convexInterval(job.name, job.schedule), reference, args);
          }
        }
        return crons;
      };
    };
