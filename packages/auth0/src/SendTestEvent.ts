import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { EventStream } from "./EventStream.ts";

/** A test event to send through an event stream. */
export interface SendTestEventRequest {
  /** The type of event to simulate, e.g. `user.created`. */
  readonly eventType: auth0.EventStreamTestEventTypeEnum;
  /** The event's payload. Auth0 sends a sample payload when it is left out. */
  readonly data?: Record<string, unknown>;
}

/**
 * Send a test event through an {@link EventStream} at runtime, whatever its
 * subscriptions and status: Auth0 delivers a sample CloudEvent of the given
 * type to the stream's destination. Bind it to the stream. It returns the
 * accepted delivery (status `pending`), whose `id` is the event ID the
 * delivery bindings take.
 *
 * The host gets its own Machine to Machine application with the
 * `update:event_streams` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token can also change
 * every event stream in the tenant. The binding only sends test events to
 * the bound one.
 *
 * ### Sending a test event
 * **Example:** Check a webhook from a health route
 * ```typescript
 * Effect.gen(function* () {
 *   const sendTestEvent = yield* Auth0.SendTestEvent(Users);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const accepted = yield* sendTestEvent({ eventType: "user.created" });
 *       return yield* HttpServerResponse.json({ eventId: accepted.id });
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.SendTestEventHttp));
 * ```
 *
 * @binding
 * @product Events
 */
export interface SendTestEvent extends Binding.Service<
  SendTestEvent,
  "Auth0.SendTestEvent",
  (
    stream: EventStream,
  ) => Effect.Effect<
    (
      request: SendTestEventRequest,
    ) => Effect.Effect<auth0.PostTestEventResponseContent, auth0.PostTestEventError, RuntimeContext>
  >
> {}

export const SendTestEvent = Binding.Service<SendTestEvent>("Auth0.SendTestEvent");
