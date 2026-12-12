import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { EventStream } from "./EventStream.ts";
import { makeOnResourceHttpBinding } from "./internal/BindingHttp.ts";
import { RedeliverEvents, type RedeliverEventsRequest } from "./RedeliverEvents.ts";

/**
 * {@link RedeliverEvents} over the Management API
 * (`POST /event-streams/{id}/redeliver`), with the host's own Machine to
 * Machine application.
 */
export const RedeliverEventsHttp = Layer.effect(
  RedeliverEvents,
  Effect.gen(function* () {
    const bind = yield* makeOnResourceHttpBinding({
      tag: "Auth0.RedeliverEvents",
      operation: auth0.postRedeliver,
      scopes: ["update:event_deliveries"],
      id: (stream: EventStream) => stream.eventStreamId,
    });
    return Effect.fn(function* (stream: EventStream) {
      const { op, id } = yield* bind(stream);
      return Effect.fn(`Auth0.RedeliverEvents(${stream.LogicalId})`)(function* (
        request?: RedeliverEventsRequest,
      ) {
        yield* op({
          id: yield* id,
          date_from: request?.dateFrom,
          date_to: request?.dateTo,
          statuses: request?.statuses ? [...request.statuses] : undefined,
          event_types: request?.eventTypes ? [...request.eventTypes] : undefined,
        });
      });
    });
  }),
);
