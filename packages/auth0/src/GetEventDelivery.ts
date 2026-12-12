import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { EventStream } from "./EventStream.ts";

/**
 * Read the delivery history of one event of an {@link EventStream} at
 * runtime: its status, every attempt with its error, and the event itself
 * when delivery failed. Bind it to the stream; call it with the event ID
 * (`evt_…`).
 *
 * The host gets its own Machine to Machine application with the
 * `read:event_deliveries` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * can read the deliveries of every event stream in the tenant, not only the
 * bound one. The binding only calls for the bound one.
 *
 * ### Inspecting a delivery
 * **Example:** Read why an event failed to deliver
 * ```typescript
 * const Users = yield* Auth0.EventStream("Users", { ... });
 *
 * Effect.gen(function* () {
 *   const getEventDelivery = yield* Auth0.GetEventDelivery(Users);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const delivery = yield* getEventDelivery("evt_a7YjZB5qbvsLdNQC7yo1AG");
 *       return yield* HttpServerResponse.json({
 *         status: delivery.status,
 *         errors: delivery.attempts.map((attempt) => attempt.error_message),
 *       });
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetEventDeliveryHttp));
 * ```
 *
 * @binding
 * @product Events
 */
export interface GetEventDelivery extends Binding.Service<
  GetEventDelivery,
  "Auth0.GetEventDelivery",
  (
    stream: EventStream,
  ) => Effect.Effect<
    (
      eventId: string,
    ) => Effect.Effect<
      auth0.GetEventStreamDeliveryHistoryResponseContent,
      auth0.GetDeliveriesByEventIdError,
      RuntimeContext
    >
  >
> {}

export const GetEventDelivery = Binding.Service<GetEventDelivery>("Auth0.GetEventDelivery");
