import { ResourceDeletionPending, waitUntilDeleted } from "@alchemy.run/railway/GraphQL";
import { waitOutCreateRateLimit } from "@alchemy.run/railway/transient";
import { describe, expect, it } from "@alchemy.run/test";
import {
  CredentialsFromToken,
  GraphQLFailure,
  type GraphQLIssue,
  type RailwayRateLimited,
  type RailwayValidationError,
} from "@distilled.cloud/railway";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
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
      expect(error.message).toContain("Railway.Project project-1");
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

const tokenLayer = (raw: string) =>
  CredentialsFromToken({
    token: Redacted.make(raw),
    tokenKind: "account",
  });

describe("Railway create rate-limit gates", { tags: ["unit", "provider:railway", "local"] }, () => {
  it.effect("serializes creates 31 seconds apart under the same Credentials", () =>
    Effect.gen(function* () {
      const ranAt: Array<{ readonly stack: string; readonly at: number }> = [];
      const recordCreate = (stack: string) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at) => {
            ranAt.push({ stack, at });
            return `${stack}:${at}`;
          }),
        );

      const stackA = yield* waitOutCreateRateLimit(recordCreate("stack-a")).pipe(
        Effect.provide(tokenLayer("token-create-shared")),
        Effect.forkChild({ startImmediately: true }),
      );
      const stackB = yield* waitOutCreateRateLimit(recordCreate("stack-b")).pipe(
        Effect.provide(tokenLayer("token-create-shared")),
        Effect.forkChild({ startImmediately: true }),
      );

      expect(yield* Fiber.join(stackA)).toBe("stack-a:0");
      yield* TestClock.adjust("30 seconds");
      expect(ranAt).toEqual([{ stack: "stack-a", at: 0 }]);

      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(stackB)).toBe("stack-b:31000");
      expect(ranAt).toEqual([
        { stack: "stack-a", at: 0 },
        { stack: "stack-b", at: 31_000 },
      ]);
    }),
  );

  it.effect(
    "runs creates under distinct Credentials tokens concurrently with zero cross-token wait",
    () =>
      Effect.gen(function* () {
        const bothEntered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let entered = 0;

        const concurrentCreate = (label: string) =>
          Effect.gen(function* () {
            const startedAt = yield* Clock.currentTimeMillis;
            if (++entered === 2) {
              yield* Deferred.succeed(bothEntered, undefined);
            }
            yield* Deferred.await(release);
            return { label, startedAt };
          });

        const alpha = yield* waitOutCreateRateLimit(concurrentCreate("alpha")).pipe(
          Effect.provide(tokenLayer("token-create-alpha")),
          Effect.forkChild({ startImmediately: true }),
        );
        const beta = yield* waitOutCreateRateLimit(concurrentCreate("beta")).pipe(
          Effect.provide(tokenLayer("token-create-beta")),
          Effect.forkChild({ startImmediately: true }),
        );

        yield* Deferred.await(bothEntered);
        yield* Deferred.succeed(release, undefined);

        expect(yield* Fiber.join(alpha)).toEqual({ label: "alpha", startedAt: 0 });
        expect(yield* Fiber.join(beta)).toEqual({ label: "beta", startedAt: 0 });
      }),
  );

  it.effect(
    "retries RailwayRateLimited without retryAfter, but fails immediately on retryAfter or validation errors",
    () =>
      Effect.gen(function* () {
        const refusal: Pick<RailwayRateLimited, "_tag" | "message" | "retryAfter"> = {
          _tag: "RailwayRateLimited",
          message: "You are creating projects too quickly",
        };
        const attempt1 = yield* Deferred.make<void>();
        const attempt2 = yield* Deferred.make<void>();
        let refusalAttempts = 0;
        const retried = yield* waitOutCreateRateLimit(
          Effect.suspend(() => {
            refusalAttempts++;
            if (refusalAttempts === 1) {
              return Deferred.succeed(attempt1, undefined).pipe(
                Effect.andThen(Effect.fail(refusal)),
              );
            }
            if (refusalAttempts === 2) {
              return Deferred.succeed(attempt2, undefined).pipe(
                Effect.andThen(Effect.fail(refusal)),
              );
            }
            return Effect.succeed("created");
          }),
        ).pipe(
          Effect.provide(tokenLayer("token-create-refusal-retry")),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.await(attempt1);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("2 seconds");
        yield* Deferred.await(attempt2);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("4 seconds");
        expect(yield* Fiber.join(retried)).toBe("created");
        expect(refusalAttempts).toBe(3);

        const retryAfterLimit: Pick<RailwayRateLimited, "_tag" | "message" | "retryAfter"> = {
          _tag: "RailwayRateLimited",
          message: "Too many requests",
          retryAfter: 5,
        };
        let retryAfterAttempts = 0;
        const withRetryAfter = yield* waitOutCreateRateLimit(
          Effect.suspend(() => {
            retryAfterAttempts++;
            return Effect.fail(retryAfterLimit);
          }),
        ).pipe(Effect.provide(tokenLayer("token-create-retry-after")), Effect.flip);
        expect(withRetryAfter).toEqual(retryAfterLimit);
        expect(retryAfterAttempts).toBe(1);

        const validationError: Pick<RailwayValidationError, "_tag" | "message"> = {
          _tag: "RailwayValidationError",
          message: "Invalid project name",
        };
        let validationAttempts = 0;
        const validationFailure = yield* waitOutCreateRateLimit(
          Effect.suspend(() => {
            validationAttempts++;
            return Effect.fail(validationError);
          }),
        ).pipe(Effect.provide(tokenLayer("token-create-validation")), Effect.flip);
        expect(validationFailure).toEqual(validationError);
        expect(validationAttempts).toBe(1);
      }),
  );

  it.effect("stops resending RailwayRateLimited refusals after 8 sends (120s capped backoff)", () =>
    Effect.gen(function* () {
      const refusal: Pick<RailwayRateLimited, "_tag" | "message" | "retryAfter"> = {
        _tag: "RailwayRateLimited",
        message: "You are creating projects too quickly",
      };
      const attemptTimes: Array<number> = [];
      const exhausted = yield* waitOutCreateRateLimit(
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((at) => {
            attemptTimes.push(at);
            return Effect.fail(refusal);
          }),
        ),
      ).pipe(
        Effect.provide(tokenLayer("token-create-refusal-exhausted")),
        Effect.flip,
        Effect.forkChild({ startImmediately: true }),
      );

      for (const delay of [
        "2 seconds",
        "4 seconds",
        "8 seconds",
        "16 seconds",
        "30 seconds",
        "30 seconds",
        "30 seconds",
      ] as const) {
        yield* TestClock.adjust(delay);
      }

      expect(yield* Fiber.join(exhausted)).toEqual(refusal);
      expect(attemptTimes).toEqual([0, 2_000, 6_000, 14_000, 30_000, 60_000, 90_000, 120_000]);
    }),
  );

  it.effect(
    "serializes uncredentialed creates under the fallback key without blocking credentialed calls",
    () =>
      Effect.gen(function* () {
        const ranAt: Array<{ readonly label: string; readonly at: number }> = [];
        const recordCreate = (label: string) =>
          Clock.currentTimeMillis.pipe(
            Effect.map((at) => {
              ranAt.push({ label, at });
              return `${label}:${at}`;
            }),
          );

        const first = yield* waitOutCreateRateLimit(recordCreate("uncredentialed-a")).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const second = yield* waitOutCreateRateLimit(recordCreate("uncredentialed-b")).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const credentialed = yield* waitOutCreateRateLimit(recordCreate("credentialed")).pipe(
          Effect.provide(tokenLayer("token-create-alongside-uncredentialed")),
          Effect.forkChild({ startImmediately: true }),
        );

        expect(yield* Fiber.join(first)).toBe("uncredentialed-a:0");
        expect(yield* Fiber.join(credentialed)).toBe("credentialed:0");
        yield* TestClock.adjust("30 seconds");
        expect(ranAt.filter((entry) => entry.label.startsWith("uncredentialed"))).toEqual([
          { label: "uncredentialed-a", at: 0 },
        ]);

        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(second)).toBe("uncredentialed-b:31000");
      }),
  );
});
