import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { EventStream } from "./EventStream.ts";

/** Which deliveries of an event stream to list. */
export interface ListEventDeliveriesRequest {
  /** Only deliveries with these statuses (Auth0 keeps the failed ones). */
  readonly statuses?: ReadonlyArray<auth0.EventStreamDeliveryStatusEnum>;
  /** Only deliveries of these event types. */
  readonly eventTypes?: ReadonlyArray<auth0.EventStreamEventTypeEnum>;
  /** RFC 3339 date-time, inclusive, without sub-second precision. */
  readonly dateFrom?: string;
  /** RFC 3339 date-time, exclusive, without sub-second precision. */
  readonly dateTo?: string;
  /** Cursor of the page to read: the `next` of the previous page. */
  readonly from?: string;
  /**
   * Deliveries per page.
   * @default 50
   */
  readonly take?: number;
}

/** One page of deliveries, and the cursor of the next one. */
export interface ListEventDeliveriesPage {
  /** The deliveries of the page. */
  readonly deliveries: auth0.EventStreamDelivery[];
  /** Cursor of the next page (`from`), or `undefined` on the last page. */
  readonly next: string | undefined;
}

/**
 * The callable {@link ListEventDeliveries} returns: one page of deliveries,
 * and `items` for every delivery page after page.
 */
export interface ListEventDeliveriesClient {
  (
    request?: ListEventDeliveriesRequest,
  ): Effect.Effect<ListEventDeliveriesPage, auth0.GetEventDeliveriesError, RuntimeContext>;
  /** Every delivery matching the filters, requesting pages of `take` as the stream is read. */
  readonly items: (
    request?: Omit<ListEventDeliveriesRequest, "from">,
  ) => Stream.Stream<auth0.EventStreamDelivery, auth0.GetEventDeliveriesError, RuntimeContext>;
}

/**
 * List the delivery history of an {@link EventStream} at runtime: the
 * events Auth0 failed to deliver, with their attempts. Bind it to the
 * stream; call the returned client for one page, or its `items` for every
 * delivery.
 *
 * The host gets its own Machine to Machine application with the
 * `read:event_streams` and `read:event_deliveries` scopes on the Management
 * API (see `Auth0Bindings`; Auth0 requires both). Auth0 scopes are
 * tenant-wide per object type: the token can read every event stream and
 * its deliveries in the tenant. The binding
 * only calls for the bound one.
 *
 * ### Listing deliveries
 * **Example:** Failed `user.created` deliveries of the last day
 * ```typescript
 * Effect.gen(function* () {
 *   const listEventDeliveries = yield* Auth0.ListEventDeliveries(Users);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const page = yield* listEventDeliveries({
 *         eventTypes: ["user.created"],
 *         dateFrom: "2026-12-10T00:00:00Z",
 *       });
 *       return yield* HttpServerResponse.json(page.deliveries.map((d) => d.id));
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListEventDeliveriesHttp));
 * ```
 *
 * **Example:** Every delivery, page after page
 * ```typescript
 * const all = yield* listEventDeliveries.items({ take: 100 }).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Events
 */
export interface ListEventDeliveries extends Binding.Service<
  ListEventDeliveries,
  "Auth0.ListEventDeliveries",
  (stream: EventStream) => Effect.Effect<ListEventDeliveriesClient>
> {}

export const ListEventDeliveries = Binding.Service<ListEventDeliveries>(
  "Auth0.ListEventDeliveries",
);
