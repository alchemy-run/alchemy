import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { EventStream } from "./EventStream.ts";
import { makeOnResourceHttpBinding } from "./internal/BindingHttp.ts";
import {
  ListEventDeliveries,
  type ListEventDeliveriesClient,
  type ListEventDeliveriesRequest,
} from "./ListEventDeliveries.ts";

/** The request's filters, in the Management API's query shape. */
const filters = (request: ListEventDeliveriesRequest | undefined) => ({
  statuses: request?.statuses?.length ? request.statuses.join(",") : undefined,
  event_types: request?.eventTypes?.length ? request.eventTypes.join(",") : undefined,
  date_from: request?.dateFrom,
  date_to: request?.dateTo,
  take: request?.take,
});

/**
 * {@link ListEventDeliveries} over the Management API
 * (`GET /event-streams/{id}/deliveries`), with the host's own Machine to
 * Machine application.
 */
export const ListEventDeliveriesHttp = Layer.effect(
  ListEventDeliveries,
  Effect.gen(function* () {
    const bind = yield* makeOnResourceHttpBinding({
      tag: "Auth0.ListEventDeliveries",
      operation: auth0.getEventDeliveries,
      // Both are required (403 "expected all of: read:event_streams,read:event_deliveries").
      scopes: ["read:event_streams", "read:event_deliveries"],
      id: (stream: EventStream) => stream.eventStreamId,
    });
    return Effect.fn(function* (stream: EventStream) {
      const { op, id } = yield* bind(stream);
      const list = (request?: ListEventDeliveriesRequest) =>
        id.pipe(
          Effect.flatMap((id) => op({ id, ...filters(request), from: request?.from })),
          Effect.map((page) => ({ deliveries: [...(page.deliveries ?? [])], next: page.next })),
        );
      return Object.assign(list, {
        items: (request?: Omit<ListEventDeliveriesRequest, "from">) =>
          id.pipe(
            Effect.map((id) => op.items({ id, ...filters(request) })),
            Stream.unwrap,
          ) as Stream.Stream<auth0.EventStreamDelivery, auth0.GetEventDeliveriesError>,
      }) satisfies ListEventDeliveriesClient;
    });
  }),
);
