import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { EventStream } from "./EventStream.ts";

/**
 * Deliver one failed event of an {@link EventStream} again, at runtime.
 * Bind it to the stream; call it with the event ID (`evt_…`). Auth0
 * accepts the request (202) and delivers in the background.
 *
 * The host gets its own Machine to Machine application with the
 * `update:event_deliveries` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * can redeliver events of every event stream in the tenant. The binding
 * only calls for the bound one.
 *
 * ### Redelivering an event
 * **Example:** Retry an event once the endpoint is fixed
 * ```typescript
 * Effect.gen(function* () {
 *   const redeliverEvent = yield* Auth0.RedeliverEvent(Users);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       yield* redeliverEvent("evt_a7YjZB5qbvsLdNQC7yo1AG");
 *       return HttpServerResponse.text("queued", { status: 202 });
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RedeliverEventHttp));
 * ```
 *
 * @binding
 * @product Events
 */
export interface RedeliverEvent extends Binding.Service<
  RedeliverEvent,
  "Auth0.RedeliverEvent",
  (
    stream: EventStream,
  ) => Effect.Effect<
    (eventId: string) => Effect.Effect<void, auth0.PostRedeliverByEventIdError, RuntimeContext>
  >
> {}

export const RedeliverEvent = Binding.Service<RedeliverEvent>("Auth0.RedeliverEvent");
