import * as Auth0 from "@alchemy.run/auth0";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

/** The `client_metadata` key that marks the test's own application. */
export const TEST_CLIENT_MARKER = "event_stream_bindings_test";

/** Claims the Action sets, read back by `EventStreamBindings.test.ts`. */
export const CLAIMS = {
  testEventId: "https://alchemy.test/test-event-id",
  testEventStatus: "https://alchemy.test/test-event-status",
  deliveryId: "https://alchemy.test/delivery-id",
  deliveryAttempts: "https://alchemy.test/delivery-attempts",
  listed: "https://alchemy.test/delivery-listed",
  redelivered: "https://alchemy.test/redelivered",
  redeliveredAll: "https://alchemy.test/redelivered-all",
  error: "https://alchemy.test/error",
} as const;

/**
 * A disabled webhook stream to a harmless URL: test events are delivered
 * whatever the stream's status, and a disabled stream never forwards the
 * tenant's real events. `example.com` answers 405, so every delivery fails
 * and shows up in the delivery history.
 */
export const BindingsEventStream = Auth0.EventStream("BindingsEventStream", {
  subscriptions: ["user.created"],
  destination: {
    type: "webhook",
    endpoint: "https://example.com/auth0-event-stream-bindings",
    authorization: { method: "bearer", token: Redacted.make("alchemy-test-not-a-secret") },
  },
  status: "disabled",
});

/**
 * An effectful Action on credentials-exchange hosting the five event-stream
 * bindings. For the test's token it sends a test event through the stream,
 * reads its delivery (once Auth0 recorded the failed attempt), finds it in
 * the delivery list, redelivers it and then every failed event, and reports
 * each result as a claim.
 *
 * Recursion guard: an Action on credentials-exchange runs on every
 * client-credentials token of the tenant, including the token its own
 * bindings request for the host's application, so calling the bindings
 * then would recurse. The handler returns at once unless the token is for
 * an application marked with {@link TEST_CLIENT_MARKER} in its
 * `client_metadata` (the host's application never is), and never for the
 * host's own application. A failure is reported as the `error` claim
 * rather than failing the token.
 */
export default class EventStreamBindingsAction extends Auth0.Action<EventStreamBindingsAction>()(
  "EventStreamBindingsAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const sendTestEvent = yield* Auth0.SendTestEvent(BindingsEventStream);
    const getEventDelivery = yield* Auth0.GetEventDelivery(BindingsEventStream);
    const listEventDeliveries = yield* Auth0.ListEventDeliveries(BindingsEventStream);
    const redeliverEvent = yield* Auth0.RedeliverEvent(BindingsEventStream);
    const redeliverEvents = yield* Auth0.RedeliverEvents(BindingsEventStream);

    return {
      onExecuteCredentialsExchange: (
        event: Auth0.CredentialsExchangeEvent,
        api: Auth0.CredentialsExchangeApi,
      ) =>
        Effect.gen(function* () {
          if (event.client.metadata?.[TEST_CLIENT_MARKER] !== "true") return;
          const runtime = yield* RuntimeContext;
          const hostClientId = yield* runtime.get<string>(
            Auth0.Auth0Bindings.CREDENTIALS_ENV.clientId,
          );
          if (event.client.client_id === hostClientId) return;

          const accepted = yield* sendTestEvent({ eventType: "user.created" });
          api.accessToken.setCustomClaim(CLAIMS.testEventId, accepted.id);
          api.accessToken.setCustomClaim(CLAIMS.testEventStatus, accepted.status);
          const eventId = accepted.id ?? "";

          // The failed attempt is recorded about a second after the event
          // is accepted: until then the delivery is not found.
          const delivery = yield* getEventDelivery(eventId).pipe(
            Effect.retry({
              while: (error) => error._tag === "EventStreamNotFound",
              schedule: Schedule.spaced("1 second"),
              times: 6,
            }),
          );
          api.accessToken.setCustomClaim(CLAIMS.deliveryId, delivery.id);
          api.accessToken.setCustomClaim(CLAIMS.deliveryAttempts, delivery.attempts.length);

          const page = yield* listEventDeliveries({ eventTypes: ["user.created"], take: 50 });
          api.accessToken.setCustomClaim(
            CLAIMS.listed,
            page.deliveries.some((candidate) => candidate.id === eventId),
          );

          yield* redeliverEvent(eventId);
          api.accessToken.setCustomClaim(CLAIMS.redelivered, true);
          yield* redeliverEvents({ eventTypes: ["user.created"] });
          api.accessToken.setCustomClaim(CLAIMS.redeliveredAll, true);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              const error = Cause.squash(cause) as { _tag?: unknown; message?: unknown };
              api.accessToken.setCustomClaim(
                CLAIMS.error,
                `${String(error?._tag ?? "Error")}: ${String(error?.message ?? error)}`.slice(
                  0,
                  500,
                ),
              );
            }),
          ),
        ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.SendTestEventHttp,
        Auth0.GetEventDeliveryHttp,
        Auth0.ListEventDeliveriesHttp,
        Auth0.RedeliverEventHttp,
        Auth0.RedeliverEventsHttp,
      ),
    ),
  ),
) {}
