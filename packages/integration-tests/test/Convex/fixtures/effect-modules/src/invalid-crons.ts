// Jobs that a deploy must refuse. Each names the fault it has.
import * as Convex from "@alchemy.run/convex/Server";
import * as Cron from "effect/Cron";
import * as Duration from "effect/Duration";
import * as Schema from "effect/Schema";
import { AddMessage, ListMessages } from "./messages.ts";

/** A mutation that no module serves. */
export class Ghost extends Convex.Mutation<Ghost>()("ghost:run", {
  args: Schema.Struct({}),
}) {}

const tick = { channel: "cron", body: "tick" };

/** A job for a function that is in no module of the push. The types of `crons` refuse it too. */
export const UnknownFunction = [Convex.cronJob("haunt", Duration.minutes(1), Ghost)] as const;

/** A job for a query. The types refuse it too. */
export const QueryJob = [
  // @ts-expect-error a query cannot be scheduled
  Convex.cronJob("read", Duration.minutes(1), ListMessages, { channel: "cron" }),
] as const;

/** An interval that is not a whole number of seconds. */
export const HalfSecond = [
  Convex.cronJob("fast", Duration.millis(1500), AddMessage, tick),
] as const;

/** A cron expression with a time zone. */
export const WithZone = [
  Convex.cronJob("local", Cron.parseUnsafe("0 9 * * *", "Europe/Berlin"), AddMessage, tick),
] as const;

/** A cron expression with a seconds field. */
export const WithSeconds = [
  Convex.cronJob("precise", Cron.parseUnsafe("30 0 9 * * *"), AddMessage, tick),
] as const;

/** A cron expression that limits the day of the month and the day of the week. */
export const BothDays = [
  Convex.cronJob("both", Cron.parseUnsafe("0 9 13 * 5"), AddMessage, tick),
] as const;

/** A name that Convex does not take: it has a character outside ASCII. */
export const BadName = [Convex.cronJob("tick ✓", Duration.minutes(1), AddMessage, tick)] as const;

/** Arguments that the schema of the function refuses. The types refuse them too. */
export const WrongArgs = [
  // @ts-expect-error `body` is missing
  Convex.cronJob("short", Duration.minutes(1), AddMessage, { channel: "cron" }),
] as const;
