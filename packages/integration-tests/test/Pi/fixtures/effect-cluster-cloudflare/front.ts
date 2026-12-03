/** The front of the Cloudflare Pi suite: a Worker that reaches the sessions through the gateway. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { app } from "../effect-cluster/processes.ts";
import PiObjectSessions from "./live.ts";

export default class PiObjectsFront extends Cloudflare.Worker<PiObjectsFront>()(
  "PiObjectsFront",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    return { fetch: yield* app };
  }).pipe(Effect.provide(PiObjectSessions)) as unknown as Effect.Effect<
    Cloudflare.Workers.WorkerShape,
    never,
    never
  >,
) {}
