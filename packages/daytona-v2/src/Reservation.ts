import * as reservations from "@distilled.cloud/daytona-v2/reservations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { waitForStatus } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";

export interface ReservationProps {
  /**
   * Region slug whose Macs to reserve (e.g. `us`). Changing it replaces the
   * reservation.
   */
  regionId: string;
  /**
   * Mac model slug from `GET /mac-models` (e.g. `m4-10c-16g`). Omit for the
   * region's default model. Changing it replaces the reservation.
   */
  model?: string;
  /**
   * Automatically renew the reservation near each period end while a macOS
   * sandbox is active on it. Updated in place.
   */
  autoRenew?: boolean;
}

export interface ReservationAttributes {
  /** Reservation ID. */
  reservationId: string;
  /** Organization ID. */
  orgId: string;
  /** Project ID whose budget owns renewals. */
  projectId: string;
  /** Region ID. */
  regionId: string;
  /** Reserved Mac model slug. */
  model: string | undefined;
  /** Current status (`pending_charge`, `pending_mac`, `active`, `ending`, `released`, `failed`). */
  status: reservations.MacReservationStatus;
  /** Whether auto-renewal is enabled. */
  autoRenew: boolean;
  /** Period length in seconds. */
  periodSeconds: number;
  /** Current period end timestamp, once active. */
  periodEnd: string | undefined;
  /** When the reservation was created. */
  createdAt: string;
}

export type Reservation = Resource<
  "DaytonaV2.Reservation",
  ReservationProps,
  ReservationAttributes,
  never,
  Providers,
  ReservationLookup
>;

/** Props for {@link Reservation.lookup}: find a reservation by ID. */
export interface ReservationLookup {
  /** Reservation ID. */
  id: string;
}

/**
 * A prepaid Apple Silicon Mac reservation in Daytona v2, hosting macOS
 * {@link Sandbox} instances.
 *
 * Prepaid reservations cannot be terminated early via the API: destroying this
 * resource disables `autoRenew` so the reservation lapses cleanly at the end
 * of its current billing period.
 *
 * ### Creating a Mac Reservation
 * **Example:** Reserve an Apple Silicon host in `us`
 * ```typescript
 * export const MacPool = DaytonaV2.Reservation("MacPool", {
 *   regionId: "us",
 *   model: "m4-10c-16g",
 *   autoRenew: false,
 * });
 * ```
 *
 * ### Looking up an Existing Reservation
 * **Example:** Reference a reservation managed outside this stack
 * ```typescript
 * const mac = DaytonaV2.Reservation.lookup({ id: "res_123" });
 * ```
 *
 * @resource
 * @product Reservation
 */
export const Reservation = Resource<Reservation>("DaytonaV2.Reservation");

const toAttributes = (r: reservations.MacReservation): ReservationAttributes => ({
  reservationId: r.id,
  orgId: r.org_id,
  projectId: r.project_id,
  regionId: r.region_id,
  model: r.model ?? undefined,
  status: r.status,
  autoRenew: r.auto_renew,
  periodSeconds: r.period_seconds,
  periodEnd: r.period_end ?? undefined,
  createdAt: r.created_at,
});

const getReservation = (id: string) =>
  reservations.getReservation({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

export const ReservationProvider = () =>
  Provider.effect(
    Reservation,
    Effect.succeed({
      stables: ["reservationId", "orgId", "projectId", "regionId", "model", "createdAt"],
      // Prepaid Macs cannot be canceled mid-period; skip in automated nukes.
      nuke: { skip: true },
      list: Effect.fn(function* () {
        const all = yield* reservations.listReservations.items({}).pipe(Stream.runCollect);
        return Array.from(all)
          .filter((r) => r.status !== "released" && r.status !== "failed")
          .map(toAttributes);
      }),
      diff: Effect.fn(function* ({ news, output }) {
        if (!isResolved(news) || output === undefined) return undefined;
        if (
          news.regionId !== output.regionId ||
          (news.model !== undefined && output.model !== undefined && news.model !== output.model)
        ) {
          return { action: "replace" } as const;
        }
      }),
      lookup: Effect.fn(function* ({ id }) {
        const found = yield* getReservation(id);
        return found === undefined ? undefined : toAttributes(found);
      }),
      read: Effect.fn(function* ({ output }) {
        if (output === undefined) return undefined;
        const found = yield* getReservation(output.reservationId);
        return found === undefined ? undefined : toAttributes(found);
      }),
      reconcile: Effect.fn(function* ({ instanceId, news, output, session }) {
        let current = output ? yield* getReservation(output.reservationId) : undefined;
        if (current === undefined || current.status === "released" || current.status === "failed") {
          yield* session.note(`Reserving Mac in ${news.regionId}...`);
          current = yield* reservations.createReservation({
            idempotencyKey: `${instanceId}:${output?.reservationId ?? "new"}`,
            region_id: news.regionId,
            model: news.model,
            auto_renew: news.autoRenew,
          });
        }
        if (current.status === "pending_charge" || current.status === "pending_mac") {
          current = yield* waitForStatus({
            kind: "reservation",
            id: current.id,
            observe: reservations.getReservation({ id: current.id }),
            want: ["active", "ending"],
            fail: ["failed", "released"],
            budget: "15 minutes",
          });
        }
        if (news.autoRenew !== undefined && news.autoRenew !== current.auto_renew) {
          current = yield* reservations.updateReservation({
            id: current.id,
            auto_renew: news.autoRenew,
          });
        }
        return toAttributes(current);
      }),
      delete: Effect.fn(function* ({ output }) {
        // Reservations cannot be canceled mid-period; disable auto-renewal so it lapses.
        const current = yield* getReservation(output.reservationId);
        if (current !== undefined && current.auto_renew) {
          yield* reservations
            .updateReservation({ id: current.id, auto_renew: false })
            .pipe(Effect.catchTag(["NotFound", "Conflict"], () => Effect.void));
        }
      }),
    }),
  );
