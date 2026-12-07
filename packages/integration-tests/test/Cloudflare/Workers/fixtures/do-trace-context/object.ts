import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/** A span's identity, as both sides of a call report it. */
export interface SpanIds {
  readonly traceId: string;
  readonly spanId: string;
}

/**
 * Reports the span its method runs under, so a caller can tell whether the
 * call joined its trace.
 */
export class Traced extends Cloudflare.DurableObject<
  Traced,
  { parent: () => Effect.Effect<SpanIds | null> }
>()("Traced") {}

export const TracedLive = Traced.make(
  Effect.gen(function* () {
    return Effect.gen(function* () {
      return {
        parent: () =>
          Effect.currentParentSpan.pipe(
            Effect.option,
            Effect.map(
              Option.match({
                onNone: () => null,
                onSome: ({ traceId, spanId }) => ({ traceId, spanId }),
              }),
            ),
          ),
      };
    });
  }),
);
