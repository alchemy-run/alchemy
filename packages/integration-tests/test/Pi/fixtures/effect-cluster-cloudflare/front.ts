/**
 * The front of the Cloudflare Pi suite: a Worker that reaches the sessions
 * through the gateway, plus `/generation`, the version the pool's objects run.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { app } from "../effect-cluster/processes.ts";
import PiGeneration from "./generation.ts";
import PiObjectSessions from "./live.ts";

export default class PiObjectsFront extends Cloudflare.Worker<PiObjectsFront>()(
  "PiObjectsFront",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    // Declared inline: yielding it deploys it on the sessions' pool.
    const generations = yield* PiGeneration;
    const sessions = yield* app;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (new URL(request.url, "http://front").pathname !== "/generation") return yield* sessions;
        // A fresh object each time, so it starts on the newest version it can.
        const generation = yield* generations.getByName(crypto.randomUUID());
        return yield* HttpServerResponse.json({ value: yield* generation.Get() });
      }),
    };
  }).pipe(Effect.provide(PiObjectSessions)) as unknown as Effect.Effect<
    Cloudflare.Workers.WorkerShape,
    never,
    never
  >,
) {}
