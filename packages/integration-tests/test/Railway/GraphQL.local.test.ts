import {
  recoverDeletedProject,
  ResourceDeletionPending,
  waitUntilDeleted,
} from "@alchemy.run/railway/GraphQL";
import {
  deleteWithGatewayRetry,
  retryShortRateLimit,
  waitOutCreateRateLimit,
  waitOutVolumeCreateThrottle,
} from "@alchemy.run/railway/transient";
import { describe, expect, it } from "@alchemy.run/test";
import {
  CredentialsFromToken,
  GraphQLFailure,
  GraphQLLive,
  GraphQLTransportError,
  type GraphQLIssue,
  type RailwayRateLimited,
} from "@distilled.cloud/railway";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

describe("Railway deletion confirmation", { tags: ["unit", "provider:railway", "local"] }, () => {
  it.effect("fails with resource identity when bounded polls never confirm absence", () =>
    Effect.gen(function* () {
      let reads = 0;
      const absent = Effect.sync(() => {
        reads++;
        return false;
      });
      const fiber = yield* waitUntilDeleted("Railway.Project", "project-1", absent).pipe(
        Effect.flip,
        Effect.forkChild({ startImmediately: true }),
      );

      yield* TestClock.adjust("8 seconds");
      const error = yield* Fiber.join(fiber);
      expect(error).toBeInstanceOf(ResourceDeletionPending);
      expect(error._tag).toBe("Railway.ResourceDeletionPending");
      expect(error.resourceType).toBe("Railway.Project");
      expect(error.resourceId).toBe("project-1");
      expect(error.message).toContain("Railway.Project");
      expect(error.message).toContain("project-1");
      expect(reads).toBe(9);
    }),
  );

  it.effect("succeeds immediately when the first read confirms absence", () =>
    Effect.gen(function* () {
      let reads = 0;
      const result = yield* waitUntilDeleted(
        "Railway.Service",
        "service-1",
        Effect.sync(() => {
          reads++;
          return true;
        }),
      );
      expect(result).toBeUndefined();
      expect(reads).toBe(1);
    }),
  );

  it.effect("stops polling once a later read confirms absence", () =>
    Effect.gen(function* () {
      let reads = 0;
      const fiber = yield* waitUntilDeleted(
        "Railway.Group",
        "group-1",
        Effect.sync(() => ++reads === 3),
        4,
      ).pipe(Effect.forkChild({ startImmediately: true }));

      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(fiber)).toBeUndefined();
      yield* TestClock.adjust("10 seconds");
      expect(reads).toBe(3);
    }),
  );

  it.effect("preserves the query's typed aggregate failure during polling", () =>
    Effect.gen(function* () {
      const denied: GraphQLIssue = {
        _tag: "RailwayForbidden",
        message: "Not Authorized",
        path: ["project"],
      };
      const failure = new GraphQLFailure({
        errors: [denied],
        data: { project: null },
        status: 200,
      });
      let reads = 0;
      const absent = Effect.suspend(() =>
        ++reads === 1 ? Effect.succeed(false) : Effect.fail(failure),
      );
      const fiber = yield* waitUntilDeleted("Railway.Project", "project-1", absent).pipe(
        Effect.flip,
        Effect.forkChild({ startImmediately: true }),
      );

      yield* TestClock.adjust("1 second");
      const error = yield* Fiber.join(fiber);
      expect(error).toBe(failure);
      expect(
        error._tag === "GraphQLFailure" &&
          error.errors.every((issue) => issue._tag === "RailwayForbidden"),
      ).toBe(true);
      yield* TestClock.adjust("10 seconds");
      expect(reads).toBe(2);
    }),
  );
});

const tok = (raw: string) =>
  CredentialsFromToken({ token: Redacted.make(raw), tokenKind: "account" });
const fork = Effect.forkChild({ startImmediately: true });
const rl = (retryAfter?: number): Pick<RailwayRateLimited, "_tag" | "message" | "retryAfter"> => ({
  _tag: "RailwayRateLimited",
  message: "rate limited",
  ...(retryAfter === undefined ? {} : { retryAfter }),
});

describe(
  "Railway create and delete retry gates",
  { tags: ["unit", "provider:railway", "local"] },
  () => {
    it.effect("fails closed in recoverDeletedProject when no workspace can be resolved", () =>
      Effect.gen(function* () {
        const denied = { _tag: "RailwayForbidden" as const, message: "Not Authorized" };
        expect(
          yield* recoverDeletedProject("proj-1", denied, "gone").pipe(
            Effect.provide(GraphQLLive),
            Effect.flip,
          ),
        ).toBe(denied);
      }),
    );

    it.effect(
      "runs project and environment buckets concurrently while spacing same-bucket creates 31s apart",
      () =>
        Effect.gen(function* () {
          const timed = (label: string) =>
            Effect.gen(function* () {
              const s = yield* Clock.currentTimeMillis;
              yield* Effect.sleep("2 seconds");
              return [label, s, yield* Clock.currentTimeMillis] as const;
            });
          const tokA = tok("token-split-a");
          const run = <A, E extends { readonly _tag: string }, R>(
            eff: Effect.Effect<A, E, R>,
            b: "project" | "environment",
            t = tokA,
          ) => waitOutCreateRateLimit(eff, b).pipe(Effect.provide(t), fork);
          const [pA, eA, other] = [
            yield* run(timed("p-a"), "project"),
            yield* run(timed("e-a"), "environment"),
            yield* run(timed("p-other"), "project", tok("token-split-b")),
          ];
          yield* TestClock.adjust("2 seconds");
          expect(yield* Fiber.join(pA)).toEqual(["p-a", 0, 2_000]);
          expect(yield* Fiber.join(eA)).toEqual(["e-a", 0, 2_000]);
          expect(yield* Fiber.join(other)).toEqual(["p-other", 0, 2_000]);

          const ran: Array<string> = [];
          const rec = (label: string) =>
            Clock.currentTimeMillis.pipe(Effect.map((at) => (ran.push(`${label}:${at}`), at)));
          const [pB, eB] = [
            yield* run(rec("p-b"), "project"),
            yield* run(rec("e-b"), "environment"),
          ];
          yield* TestClock.adjust("30 seconds");
          expect(ran).toEqual([]);
          yield* TestClock.adjust("1 second");
          expect([yield* Fiber.join(pB), yield* Fiber.join(eB)]).toEqual([33_000, 33_000]);
        }),
    );

    it.effect(
      "retries short refusals, stops at budget/resend caps, fails fast on quota walls, and releases on interrupt",
      () =>
        Effect.gen(function* () {
          let n = 0;
          const retried = yield* waitOutCreateRateLimit(
            Effect.suspend(() => (++n === 1 ? Effect.fail(rl(31)) : Effect.succeed("ok"))),
            "project",
            "ws-retry",
          ).pipe(fork);
          yield* TestClock.adjust("31 seconds");
          expect([yield* Fiber.join(retried), n]).toEqual(["ok", 2]);

          let w = 0;
          const wallErr = yield* waitOutCreateRateLimit(
            Effect.suspend(() => (++w, Effect.fail(rl(1800)))),
            "project",
            "ws-wall",
          ).pipe(Effect.flip);
          expect([wallErr, w]).toEqual([rl(1800), 1]);

          const waiter = yield* waitOutCreateRateLimit(
            Effect.fail(rl(31)),
            "project",
            "ws-int",
          ).pipe(fork);
          yield* TestClock.adjust("1 second");
          const next = yield* waitOutCreateRateLimit(
            Clock.currentTimeMillis,
            "project",
            "ws-int",
          ).pipe(fork);
          yield* Fiber.interrupt(waiter);
          expect(yield* Fiber.join(next)).toBe(32_000);

          const token = tok("token-vol");
          const volRun = <A, E extends { readonly _tag: string }, R>(
            eff: Effect.Effect<A, E, R>,
            t = token,
          ) => waitOutVolumeCreateThrottle(eff).pipe(Effect.provide(t), fork);
          let v = 0;
          const [vol, volPeer, volOther] = [
            yield* volRun(
              Effect.suspend(() =>
                ++v === 1
                  ? Effect.fail(rl())
                  : Effect.sleep("2 seconds").pipe(Effect.andThen(Clock.currentTimeMillis)),
              ),
            ),
            yield* volRun(Clock.currentTimeMillis),
            yield* volRun(Clock.currentTimeMillis, tok("token-vol-2")),
          ];
          yield* TestClock.adjust("4 seconds");
          const [t1, t2, tOther] = [
            yield* Fiber.join(vol),
            yield* Fiber.join(volPeer),
            yield* Fiber.join(volOther),
          ];
          expect(v).toBe(2);
          expect(tOther).toBeLessThan(t1);
          expect(t2).toBe(t1);

          const runExhaust = (retryAfter: number, wait: "10 seconds" | "30 seconds") =>
            Effect.gen(function* () {
              let count = 0;
              const f = yield* waitOutVolumeCreateThrottle(
                Effect.suspend(() => (++count, Effect.fail(rl(retryAfter)))),
              ).pipe(Effect.provide(token), Effect.flip, fork);
              yield* TestClock.adjust(wait);
              return [(yield* Fiber.join(f))._tag, count] as const;
            });
          expect(yield* runExhaust(1, "10 seconds")).toEqual(["RailwayRateLimited", 5]);
          expect(yield* runExhaust(20, "30 seconds")).toEqual(["RailwayRateLimited", 2]);
        }),
    );

    it.effect("retryShortRateLimit and deleteWithGatewayRetry honor absence and resend caps", () =>
      Effect.gen(function* () {
        let rc = 0;
        const rf = yield* retryShortRateLimit(() =>
          Effect.suspend(() => (++rc === 1 ? Effect.fail(rl(3)) : Effect.succeed("del"))),
        )().pipe(fork);
        yield* TestClock.adjust("3 seconds");
        expect([yield* Fiber.join(rf), rc]).toEqual(["del", 2]);
        expect(yield* retryShortRateLimit(() => Effect.fail(rl(3600)))().pipe(Effect.flip)).toEqual(
          rl(3600),
        );
        let nonRl = 0;
        const bad = { _tag: "RailwayValidationError" as const };
        expect(
          yield* retryShortRateLimit(() =>
            Effect.suspend(() => (++nonRl, Effect.fail(bad))),
          )().pipe(Effect.flip),
        ).toBe(bad);
        expect(nonRl).toBe(1);

        const clientErr = new GraphQLTransportError({ message: "400", status: 400 });
        const gw = new GraphQLTransportError({ message: "502", status: 502 });
        const noResp = new GraphQLTransportError({ message: "closed" });
        expect(
          yield* deleteWithGatewayRetry(Effect.fail(clientErr), Effect.succeed(false)).pipe(
            Effect.flip,
          ),
        ).toBe(clientErr);
        let polls = 0;
        let sendOnce = 0;
        const delayedGone = yield* deleteWithGatewayRetry(
          Effect.suspend(() => (++sendOnce, Effect.fail(noResp))),
          Effect.sync(() => ++polls === 3),
        ).pipe(fork);
        yield* TestClock.adjust("4 seconds");
        expect([yield* Fiber.join(delayedGone), sendOnce, polls]).toEqual([undefined, 1, 3]);
        expect(
          yield* deleteWithGatewayRetry(
            Effect.fail(gw),
            Effect.fail({ _tag: "RailwayForbidden" as const }),
          ).pipe(Effect.flip),
        ).toBe(gw);

        let proc = 0;
        const okF = yield* deleteWithGatewayRetry(
          Effect.suspend(() =>
            ++proc === 1
              ? Effect.fail({ _tag: "RailwayRequestProcessingError" as const })
              : Effect.succeed("ok"),
          ),
          Effect.succeed(false),
        ).pipe(fork);
        yield* TestClock.adjust("6 seconds");
        expect([yield* Fiber.join(okF), proc]).toEqual(["ok", 2]);

        let exhaust = 0;
        const capF = yield* deleteWithGatewayRetry(
          Effect.suspend(() => (++exhaust, Effect.fail(gw))),
          Effect.succeed(false),
        ).pipe(Effect.flip, fork);
        yield* TestClock.adjust("30 seconds");
        expect([yield* Fiber.join(capF), exhaust]).toEqual([gw, 3]);
      }),
    );
  },
);
