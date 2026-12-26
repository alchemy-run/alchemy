import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { EventStream } from "./EventStream.ts";

/** Which failed events of an event stream to deliver again. */
export interface RedeliverEventsRequest {
  /** RFC 3339 date-time, inclusive, without sub-second precision. */
  readonly dateFrom?: string;
  /** RFC 3339 date-time, exclusive, without sub-second precision. */
  readonly dateTo?: string;
  /** Only deliveries with these statuses. */
  readonly statuses?: ReadonlyArray<auth0.EventStreamDeliveryStatusEnum>;
  /** Only events of these types. */
  readonly eventTypes?: ReadonlyArray<auth0.EventStreamEventTypeEnum>;
}

/**
 * Deliver again the failed events of an {@link EventStream} that match a
 * filter (all of them when called with no filter), at runtime. Bind it to
 * the stream. Auth0 accepts the request (202) and delivers in the
 * background; a redelivery already running answers `Conflict`.
 *
 * The host gets its own Machine to Machine application with the
 * `update:event_deliveries` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * can redeliver events of every event stream in the tenant. The binding
 * only calls for the bound one.
 *
 * ### Redelivering failed events
 * **Example:** Retry the failed `user.created` events of the last hour
 * ```typescript
 * Effect.gen(function* () {
 *   const redeliverEvents = yield* Auth0.RedeliverEvents(Users);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       yield* redeliverEvents({ eventTypes: ["user.created"], dateFrom: oneHourAgo });
 *       return HttpServerResponse.text("queued", { status: 202 });
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RedeliverEventsHttp));
 * ```
 *
 * @binding
 * @product Events
 */
export interface RedeliverEvents extends Binding.Service<
  RedeliverEvents,
  "Auth0.RedeliverEvents",
  (
    stream: EventStream,
  ) => Effect.Effect<
    (
      request?: RedeliverEventsRequest,
    ) => Effect.Effect<void, auth0.PostRedeliverError, RuntimeContext>
  >
> {}

export const RedeliverEvents = Binding.Service<RedeliverEvents>("Auth0.RedeliverEvents");
