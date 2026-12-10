import type * as cf from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { Worker, WorkerEnvironment } from "./Worker.ts";

export interface AnalyticsEngineProps {
  /**
   * The Worker of the same pool that receives every data point: a
   * `Workerd.Worker`'s name. workerd has no store of its own for them.
   */
  sink: string;
}

export interface AnalyticsEngineClient {
  /** Effect resolving to the native binding. */
  raw: Effect.Effect<cf.AnalyticsEngineDataset, never, RuntimeContext>;
  /** Record one data point. It is sent once the invocation ends. */
  writeDataPoint(point: cf.AnalyticsEngineDataPoint): Effect.Effect<void, never, RuntimeContext>;
}

/**
 * An Analytics Engine dataset a Worker writes data points to. workerd keeps
 * nothing and has nothing to query: it forwards each data point, in the
 * body of a request, to the Worker of the pool you name, which stores or
 * ships it.
 *
 * ### Writing data points
 * **Example:** A data point for each request, forwarded to a sink Worker
 * ```typescript
 * const events = yield* Workerd.AnalyticsEngine("EVENTS", { sink: "event-sink" });
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     yield* events.writeDataPoint({ blobs: ["page_view"], doubles: [1], indexes: ["home"] });
 *     return HttpServerResponse.text("ok");
 *   }),
 * };
 * ```
 *
 * @binding
 */
export const AnalyticsEngine = Effect.fn("Workerd.AnalyticsEngine")(function* (
  name: string,
  props: AnalyticsEngineProps,
) {
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    yield* (yield* Worker).bind`${name}`({
      bindings: [{ type: "analytics_engine", name, service: props.sink }],
    });
  }
  const env = yield* WorkerEnvironment;
  // Lazy: the binding is not in `env` until the Worker runs.
  const raw = Effect.sync(
    () => (env as Record<string, cf.AnalyticsEngineDataset>)[name]!,
  ) as Effect.Effect<cf.AnalyticsEngineDataset, never, RuntimeContext>;
  return {
    raw,
    writeDataPoint: (point) => Effect.map(raw, (dataset) => dataset.writeDataPoint(point)),
  } satisfies AnalyticsEngineClient;
});
