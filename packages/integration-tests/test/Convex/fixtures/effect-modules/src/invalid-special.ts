// Schema, crons and HTTP classes that a deploy must refuse. Each names the fault it has.
import * as Convex from "@alchemy.run/convex/Server";
import * as Cron from "effect/Cron";
import * as Duration from "effect/Duration";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";
import { AddMessage, ListMessages, Messages } from "./messages.ts";

/** A second schema for the same push. */
export class SecondSchema extends Convex.SchemaModule<SecondSchema>()({
  main: import.meta.url,
  tables: [Messages],
}) {}

/** One table two times. */
export class TableTwice extends Convex.SchemaModule<TableTwice>()({
  main: import.meta.url,
  tables: [Messages, Messages],
}) {}

/** A mutation that no module serves. */
export class Ghost extends Convex.Mutation<Ghost>()("ghost:run", {
  args: Schema.Struct({}),
}) {}

const tick = { channel: "cron", body: "tick" };

/** A job for a function that is in no module of the push. */
export class CronsUnknownFunction extends Convex.CronsModule<CronsUnknownFunction>()({
  main: import.meta.url,
  jobs: [Convex.cronJob("haunt", Duration.minutes(1), Ghost)],
}) {}

/** A job for a query. The types refuse it too. */
export class CronsQuery extends Convex.CronsModule<CronsQuery>()({
  main: import.meta.url,
  // @ts-expect-error a query cannot be scheduled
  jobs: [Convex.cronJob("read", Duration.minutes(1), ListMessages, { channel: "cron" })],
}) {}

/** An interval that is not a whole number of seconds. */
export class CronsHalfSecond extends Convex.CronsModule<CronsHalfSecond>()({
  main: import.meta.url,
  jobs: [Convex.cronJob("fast", Duration.millis(1500), AddMessage, tick)],
}) {}

/** A cron expression with a time zone. */
export class CronsWithZone extends Convex.CronsModule<CronsWithZone>()({
  main: import.meta.url,
  jobs: [Convex.cronJob("local", Cron.parseUnsafe("0 9 * * *", "Europe/Berlin"), AddMessage, tick)],
}) {}

/** A cron expression with a seconds field. */
export class CronsWithSeconds extends Convex.CronsModule<CronsWithSeconds>()({
  main: import.meta.url,
  jobs: [Convex.cronJob("precise", Cron.parseUnsafe("30 0 9 * * *"), AddMessage, tick)],
}) {}

/** A cron expression that limits the day of the month and the day of the week. */
export class CronsBothDays extends Convex.CronsModule<CronsBothDays>()({
  main: import.meta.url,
  jobs: [Convex.cronJob("both", Cron.parseUnsafe("0 9 13 * 5"), AddMessage, tick)],
}) {}

/** Two jobs with one name. */
export class CronsSameName extends Convex.CronsModule<CronsSameName>()({
  main: import.meta.url,
  jobs: [
    Convex.cronJob("tick", Duration.minutes(1), AddMessage, tick),
    Convex.cronJob("tick", Duration.minutes(2), AddMessage, tick),
  ],
}) {}

/** Arguments that the schema of the function refuses. The types refuse them too. */
export class CronsWrongArgs extends Convex.CronsModule<CronsWrongArgs>()({
  main: import.meta.url,
  // @ts-expect-error `body` is missing
  jobs: [Convex.cronJob("short", Duration.minutes(1), AddMessage, { channel: "cron" })],
}) {}

/** A second list of jobs for the same push. */
export class SecondCrons extends Convex.CronsModule<SecondCrons>()({
  main: import.meta.url,
  jobs: [Convex.cronJob("again", Duration.minutes(1), AddMessage, tick)],
}) {}

/** A second router for the same push. */
export class SecondHttp extends Convex.HttpModule<SecondHttp>()(
  { main: import.meta.url },
  HttpRouter.add("GET", "/again", HttpServerResponse.text("again")),
) {}
