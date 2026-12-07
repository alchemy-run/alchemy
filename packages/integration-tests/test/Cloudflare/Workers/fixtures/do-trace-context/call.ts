import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { Traced } from "./object.ts";

/** Calls `Traced` inside a span and responds with both sides' view of it. */
export const callInSpan = (traced: Cloudflare.DurableObject<Traced>) =>
  Effect.gen(function* () {
    const span = yield* Effect.currentSpan;
    const object = yield* traced.getByName("trace").parent();
    return yield* HttpServerResponse.json({
      caller: { traceId: span.traceId, spanId: span.spanId },
      object,
    });
  }).pipe(Effect.withSpan("trace-context.caller"), Effect.orDie);
