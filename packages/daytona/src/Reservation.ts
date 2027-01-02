import * as reservations from "@distilled.cloud/daytona/v2/reservations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "./Providers.ts";

export type ReservationStatus = reservations.MacReservationStatus;

export interface ReservationProps {
  /**
   * Region whose Macs to reserve, such as `us`. Changing it replaces the
   * reservation.
   */
  regionId: string;
  /**
   * Mac model slug (see `ReadUsage`'s `catalog.listMacModels`). Omitted uses
   * the region's default model; a model that's unavailable fails the
   * purchase rather than upgrading. Changing it replaces the reservation.
   */
  model?: string;
  /**
   * Rental periods to buy up front (1 to 30), on the first deploy only.
   * Later changes have no effect: renew with `autoRenew`.
   * @default 1
   */
  periods?: number;
  /**
   * Add one period near the end of the paid time while a macOS sandbox uses
   * the Mac. Updated in place.
   * @default the organization's auto-reserve setting
   */
  autoRenew?: boolean;
  /**
   * With `autoRenew`, renew even when no sandbox is using the Mac. Updated
   * in place.
   * @default false
   */
  autoRenewWhenEmpty?: boolean;
}

export interface ReservationAttributes {
  /** Reservation ID; pass it as a macOS {@link Sandbox}'s `reservation`. */
  reservationId: string;
  /** Region the Mac is in. */
  regionId: string;
  /** Mac model, fixed at purchase. */
  model: string | undefined;
  /** `pending_charge`, `pending_mac`, `active`, `ending`, `released` or `failed`. */
  status: ReservationStatus;
  /** Whether the reservation renews near the end of the paid time. */
  autoRenew: boolean;
  /** Whether it renews even with no sandbox on the Mac. */
  autoRenewWhenEmpty: boolean;
  /** When the paid time ends unless renewed; absent until a Mac takes it. */
  periodEnd: string | undefined;
  /** Length of one rental period, in seconds. */
  periodSeconds: number;
  /** Cores, memory and disk a sandbox on this Mac gets. */
  capacity: { cores: number; memoryMib: number; diskMib: number } | undefined;
  /** The project whose credentials bought it; its budget gates renewals. */
  projectId: string;
  /** When the reservation was created. */
  createdAt: string;
}

export type Reservation = Resource<
  "Daytona.Reservations.Reservation",
  ReservationProps,
  ReservationAttributes,
  never,
  Providers,
  ReservationLookup
>;

/** Props for {@link Reservation.lookup}: a reservation by ID. */
export interface ReservationLookup {
  /** Reservation ID. */
  id: string;
}

/**
 * A Mac reservation: an Apple Silicon Mac rented by the period that macOS
 * {@link Sandbox}es run on. Several macOS sandboxes can share one Mac up to
 * its `capacity`, and the reservation serves every project in the
 * organization.
 *
 * :::caution[Reserving a Mac is a paid rental]
 * The first deploy buys `periods` rental periods, charged at once. Daytona
 * can't cancel a reservation: destroying the resource turns `autoRenew`
 * off, and the Mac stays reserved until the paid time ends.
 * :::
 *
 * ### Reserving a Mac
 * **Example:** One Mac in `us`, renewed while a sandbox uses it
 * ```typescript
 * export const Mac = Daytona.Reservation("Mac", {
 *   regionId: "us",
 *   autoRenew: true,
 * });
 *
 * export const MacBox = Daytona.Sandbox("MacBox", {
 *   class: "macos",
 *   image: "base-macos",
 *   persistent: true,
 *   reservation: Mac.reservationId,
 * });
 * ```
 *
 * ### Choosing a Model
 * **Example:** A specific Mac model for three periods
 * ```typescript
 * export const BigMac = Daytona.Reservation("BigMac", {
 *   regionId: "us",
 *   model: "m4-14c-48g",
 *   periods: 3,
 * });
 * ```
 *
 * ### Looking up an Existing Reservation
 * **Example:** Run a sandbox on a Mac reserved outside this stack
 * ```typescript
 * const mac = Daytona.Reservation.lookup({ id: "res_123" });
 * export const MacBox = Daytona.Sandbox("MacBox", {
 *   class: "macos",
 *   image: "base-macos",
 *   reservation: mac.reservationId,
 * });
 * ```
 *
 * @resource
 * @product Sandbox
 */
export const Reservation = Resource<Reservation>("Daytona.Reservations.Reservation");

/** A reservation that has ended and will never take a sandbox again. */
const isEnded = (status: ReservationStatus) => status === "released" || status === "failed";

const toAttributes = (r: reservations.MacReservation): ReservationAttributes => ({
  reservationId: r.id,
  regionId: r.region_id,
  model: r.model ?? undefined,
  status: r.status,
  autoRenew: r.auto_renew,
  autoRenewWhenEmpty: r.auto_renew_when_empty ?? false,
  periodEnd: r.period_end ?? undefined,
  periodSeconds: r.period_seconds,
  capacity:
    r.capacity === null || r.capacity === undefined
      ? undefined
      : { cores: r.capacity.cores, memoryMib: r.capacity.memory_mib, diskMib: r.capacity.disk_mib },
  projectId: r.project_id,
  createdAt: r.created_at,
});

const getReservation = (id: string) =>
  reservations
    .getReservation({ id })
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined)));

export const ReservationProvider = () =>
  Provider.effect(
    Reservation,
    Effect.succeed({
      stables: ["reservationId", "regionId", "model", "projectId", "createdAt"],
      list: Effect.fn(function* () {
        const all = yield* reservations.listReservations.items({}).pipe(Stream.runCollect);
        return Array.from(all)
          .filter((r) => !isEnded(r.status))
          .map(toAttributes);
      }),
      diff: Effect.fn(function* ({ news, output }) {
        if (!isResolved(news) || output === undefined) return undefined;
        // An ended reservation never takes a sandbox again: buy a new one.
        if (isEnded(output.status)) return { action: "replace" } as const;
        if (
          news.regionId !== output.regionId ||
          (news.model !== undefined && news.model !== output.model)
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
        return found === undefined || isEnded(found.status) ? undefined : toAttributes(found);
      }),
      reconcile: Effect.fn(function* ({ news, output, instanceId }) {
        // Observe: the reservation this resource bought, unless it has ended.
        const existing =
          output === undefined ? undefined : yield* getReservation(output.reservationId);
        const current =
          existing !== undefined && !isEnded(existing.status)
            ? existing
            : // Ensure: buy one. The key is the instance's, so a retried
              // create after a crash returns the first purchase instead of
              // charging again.
              yield* reservations.createReservation({
                idempotencyKey: `${instanceId}:${existing?.id ?? "new"}`,
                region_id: news.regionId,
                model: news.model,
                periods: news.periods,
                auto_renew: news.autoRenew,
                auto_renew_when_empty: news.autoRenewWhenEmpty,
              });
        // Sync: renewal settings are the only mutable part.
        const wantRenew = news.autoRenew ?? current.auto_renew;
        const wantWhenEmpty = news.autoRenewWhenEmpty ?? current.auto_renew_when_empty ?? false;
        if (
          wantRenew !== current.auto_renew ||
          wantWhenEmpty !== (current.auto_renew_when_empty ?? false)
        ) {
          const updated = yield* reservations.updateReservation({
            id: current.id,
            auto_renew: wantRenew,
            auto_renew_when_empty: wantWhenEmpty,
          });
          return toAttributes(updated);
        }
        return toAttributes(current);
      }),
      delete: Effect.fn(function* ({ output }) {
        // Daytona can't cancel a reservation: stop renewing it, so it ends
        // when its paid time runs out.
        const found = yield* getReservation(output.reservationId);
        if (found === undefined || isEnded(found.status) || !found.auto_renew) return;
        yield* reservations.updateReservation({
          id: found.id,
          auto_renew: false,
          auto_renew_when_empty: false,
        });
      }),
    }),
  );
