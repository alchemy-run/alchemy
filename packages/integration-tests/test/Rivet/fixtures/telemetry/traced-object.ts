/**
 * A Durable Object that exports its spans through a Telemetry Layer of its
 * own (`Telemetry.layer`), to the collector `COLLECTOR_URL` names: each
 * `work(tag)` makes the span `work:<tag>` on the node that hosts it.
 */
import * as Rivet from "@alchemy.run/rivet";
import * as Telemetry from "alchemy/Telemetry";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Otlp from "effect/observability/Otlp";
import { Traced } from "./cluster.ts";

export default class TracedObject extends Rivet.DurableObject<TracedObject>()(
  "TracedObject",
  { main: import.meta.url },
  Effect.succeed(
    Effect.succeed({
      work: (tag: string) =>
        Effect.log(`work-log:${tag}`).pipe(
          Effect.withSpan(`work:${tag}`),
          Effect.as(`did work ${tag}`),
        ),
    }),
  ).pipe(
    Effect.provide(
      Telemetry.layer(
        Layer.unwrap(
          Effect.gen(function* () {
            // Read at deploy, bound onto the node.
            const baseUrl = yield* Config.String("COLLECTOR_URL");
            return Otlp.layerJson({ baseUrl, resource: { serviceName: "rivet-node-e2e" } });
          }),
        ),
      ),
    ),
    Effect.provide(Traced),
  ),
) {}
