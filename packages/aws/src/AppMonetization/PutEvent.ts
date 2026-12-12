import type * as appmonetization from "@distilled.cloud/aws/appmonetization";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { App } from "./App.ts";

export interface PutEventRequest extends Omit<appmonetization.PutEventRequest, "appId"> {}

/**
 * Runtime binding for `appmonetization:PutEvent`: records a usage event for a
 * user of an {@link App}. Usage events are the raw input that the app's
 * metrics aggregate, matched by `eventType`.
 *
 * Bind it to an app inside a function runtime to get a callable that injects
 * the `appId`. The binding grants the host `appmonetization:PutEvent` on the
 * app. Provide the `PutEventHttp` layer on the Function to implement it.
 *
 * `scope` picks the environment: `sandbox` records against the app's draft
 * offering, `live` against the published one. Every event needs a
 * `clientToken` to be recorded under; one is generated when you leave it out,
 * and sending your own makes a retried event count once.
 *
 * ### Recording usage
 * **Example:** Record a usage event from a Lambda Function
 * ```typescript
 * export class Api extends AWS.Lambda.Function<AWS.Lambda.Function>()("Api") {}
 *
 * export default Api.make(
 *   { main: import.meta.url, functionUrl: true },
 *   Effect.gen(function* () {
 *     const app = yield* AWS.AppMonetization.App("Riddles");
 *
 *     // init: bind the operation to the app (grants appmonetization:PutEvent)
 *     const putEvent = yield* AWS.AppMonetization.PutEvent(app);
 *
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime: appId is injected automatically
 *         const { eventId } = yield* putEvent({
 *           userId: "user-123",
 *           eventType: "riddle.solved",
 *           quantity: "1",
 *           timestamp: new Date(),
 *           scope: "sandbox",
 *         });
 *         return yield* HttpServerResponse.json({ eventId });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(AWS.AppMonetization.PutEventHttp)),
 * );
 * ```
 *
 * **Example:** Carry properties a metric filters on or sums
 * ```typescript
 * yield* putEvent({
 *   userId: "user-123",
 *   eventType: "completion",
 *   quantity: "1",
 *   timestamp: new Date(),
 *   properties: { model: "premium", tokens: "1200" },
 *   scope: "sandbox",
 * });
 * ```
 *
 * @binding
 */
export interface PutEvent extends Binding.Service<
  PutEvent,
  "AWS.AppMonetization.PutEvent",
  (
    app: App,
  ) => Effect.Effect<
    (
      request: PutEventRequest,
    ) => Effect.Effect<appmonetization.PutEventResponse, appmonetization.PutEventError>
  >
> {}

export const PutEvent = Binding.Service<PutEvent>("AWS.AppMonetization.PutEvent");
