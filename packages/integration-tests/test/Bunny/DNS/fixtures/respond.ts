import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Answer `{ ok, result }`, or `{ ok, tag, error }` so the test sees the typed
 * error a failure carries.
 */
export const respond = <A, E extends { readonly _tag: string }>(
  effect: Effect.Effect<A, E, RuntimeContext>,
) =>
  effect.pipe(
    Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result })),
    Effect.catch((error) =>
      HttpServerResponse.json({ ok: false, tag: error._tag, error: String(error) }),
    ),
    Effect.catchCause((cause) =>
      HttpServerResponse.json(
        { ok: false, tag: "Defect", error: Cause.pretty(cause) },
        { status: 500 },
      ),
    ),
  );
