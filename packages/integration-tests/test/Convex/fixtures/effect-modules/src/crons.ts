// `crons.ts` of the app, as data. A job has its name as the key, and names a
// function by its declaration.
import * as Convex from "@alchemy.run/convex/Server";
import * as Cron from "effect/Cron";
import * as Duration from "effect/Duration";
import { AddMessage } from "./messages.ts";

export const AppCrons = {
  tick: Convex.cronJob(Duration.seconds(1), AddMessage, { channel: "cron", body: "tick" }),
  // Monday at 09:00 UTC.
  weekly: Convex.cronJob(Cron.parseUnsafe("0 9 * * 1"), AddMessage, {
    channel: "weekly",
    body: "monday",
  }),
};
