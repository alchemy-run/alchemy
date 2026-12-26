// The jobs of the app, each with a name and the declaration of its function.
import * as Convex from "@alchemy.run/convex/Server";
import * as Cron from "effect/Cron";
import * as Duration from "effect/Duration";
import { AddMessage } from "./messages.ts";

export const AppCrons = [
  Convex.cronJob("tick", Duration.seconds(1), AddMessage, { channel: "cron", body: "tick" }),
  // Monday at 09:00 UTC.
  Convex.cronJob("weekly", Cron.parseUnsafe("0 9 * * 1"), AddMessage, {
    channel: "weekly",
    body: "monday",
  }),
] as const;
