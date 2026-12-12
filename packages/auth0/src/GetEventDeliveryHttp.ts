import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { EventStream } from "./EventStream.ts";
import { GetEventDelivery } from "./GetEventDelivery.ts";
import { makeOnResourceHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetEventDelivery} over the Management API
 * (`GET /event-streams/{id}/deliveries/{event_id}`), with the host's own
 * Machine to Machine application.
 */
export const GetEventDeliveryHttp = Layer.effect(
  GetEventDelivery,
  Effect.gen(function* () {
    const bind = yield* makeOnResourceHttpBinding({
      tag: "Auth0.GetEventDelivery",
      operation: auth0.getDeliveriesByEventId,
      scopes: ["read:event_deliveries"],
      id: (stream: EventStream) => stream.eventStreamId,
    });
    return Effect.fn(function* (stream: EventStream) {
      const { op, id } = yield* bind(stream);
      return Effect.fn(`Auth0.GetEventDelivery(${stream.LogicalId})`)(function* (eventId: string) {
        return yield* op({ id: yield* id, event_id: eventId });
      });
    });
  }),
);
