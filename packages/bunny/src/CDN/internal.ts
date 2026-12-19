import type * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

const locks = new Map<number, Semaphore.Semaphore>();

/**
 * One writer at a time per pull zone. bunny.net applies an edge rule,
 * hostname or settings write as a read-modify-write of the whole zone, so
 * two concurrent writes to one zone lose one of them: on 2026-12-19 an
 * `addOrUpdate` of one edge rule sent beside a `setEdgeRuleEnabled` of
 * another answered 201 and changed nothing.
 */
export const withPullZoneLock =
  (pullZoneId: number) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    let lock = locks.get(pullZoneId);
    if (lock === undefined) locks.set(pullZoneId, (lock = Semaphore.makeUnsafe(1)));
    return lock.withPermits(1)(effect);
  };
