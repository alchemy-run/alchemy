import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { EventStream } from "./EventStream.ts";
import { makeOnResourceHttpBinding } from "./internal/BindingHttp.ts";
import { RedeliverEvent } from "./RedeliverEvent.ts";

/**
 * {@link RedeliverEvent} over the Management API
 * (`POST /event-streams/{id}/redeliver/{event_id}`), with the host's own
 * Machine to Machine application.
 */
export const RedeliverEventHttp = Layer.effect(
  RedeliverEvent,
  Effect.gen(function* () {
    const bind = yield* makeOnResourceHttpBinding({
      tag: "Auth0.RedeliverEvent",
      operation: auth0.postRedeliverByEventId,
      scopes: ["update:event_deliveries"],
      id: (stream: EventStream) => stream.eventStreamId,
    });
    return Effect.fn(function* (stream: EventStream) {
      const { op, id } = yield* bind(stream);
      return Effect.fn(`Auth0.RedeliverEvent(${stream.LogicalId})`)(function* (eventId: string) {
        yield* op({ id: yield* id, event_id: eventId });
      });
    });
  }),
);
