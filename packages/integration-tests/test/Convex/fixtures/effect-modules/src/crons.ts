// `crons.ts` of the app. A job names a function by its declaration, so this
// file imports no handler code.
import * as Convex from "@alchemy.run/convex/Server";
import * as Cron from "effect/Cron";
import * as Duration from "effect/Duration";
import { AddMessage } from "./messages.ts";

export class AppCrons extends Convex.CronsModule<AppCrons>()({
  main: import.meta.url,
  jobs: [
    Convex.cronJob("tick", Duration.seconds(1), AddMessage, { channel: "cron", body: "tick" }),
    // Monday at 09:00 UTC.
    Convex.cronJob("weekly", Cron.parseUnsafe("0 9 * * 1"), AddMessage, {
      channel: "weekly",
      body: "monday",
    }),
  ],
}) {}
