import {
  fetchServiceLogs,
  streamServiceLogs,
  type EnvironmentLogsArgs,
  type RawLogRow,
} from "@alchemy.run/railway/internal/Logs";
import { describe, expect, it } from "@alchemy.run/test";
import { GraphQLFailure, type GraphQLIssue } from "@distilled.cloud/railway";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

describe("Railway service logs", { tags: ["unit", "provider:railway", "local"] }, () => {
  it.effect("fetches the most recent limit entries oldest-first and filters by since", () =>
    Effect.gen(function* () {
      const calls: Array<EnvironmentLogsArgs> = [];
      const rows: ReadonlyArray<RawLogRow> = [
        { timestamp: "2026-12-15T22:58:00.000000001Z", message: "too old\n" },
        { timestamp: "2026-12-15T23:00:00.100000000Z", message: "  line 1\r\n" },
        { timestamp: "2026-12-15T23:00:01.200000000Z", message: "line 2\n" },
        { timestamp: "2026-12-15T23:00:02.300000000Z", message: "line 3" },
      ];
      const query = (args: EnvironmentLogsArgs) =>
        Effect.sync(() => {
          calls.push(args);
          return rows;
        });

      const result = yield* fetchServiceLogs(
        query,
        { environmentId: "env-1", serviceId: "svc-1" },
        { limit: 2, since: new Date("2026-12-15T22:59:00.000Z") },
      );

      expect(calls).toEqual([
        {
          environmentId: "env-1",
          filter: "@service:svc-1",
          beforeLimit: 2,
        },
      ]);
      expect(result.map((r) => [r.timestamp.toISOString(), r.message])).toEqual([
        ["2026-12-15T23:00:01.200Z", "line 2"],
        ["2026-12-15T23:00:02.300Z", "line 3"],
      ]);
    }),
  );

  it.effect(
    "preserves leading indentation and skips API calls on empty identity or zero limit",
    () =>
      Effect.gen(function* () {
        let called = 0;
        const query = (_args: EnvironmentLogsArgs) =>
          Effect.sync(() => {
            called++;
            return [{ timestamp: "2026-12-15T23:00:00.000Z", message: "  indented\n" }];
          });

        expect(
          yield* fetchServiceLogs(query, { environmentId: "", serviceId: "svc-1" }, { limit: 10 }),
        ).toEqual([]);
        expect(
          yield* fetchServiceLogs(query, { environmentId: "env-1", serviceId: "" }, { limit: 10 }),
        ).toEqual([]);
        expect(
          yield* fetchServiceLogs(
            query,
            { environmentId: "env-1", serviceId: "svc-1" },
            { limit: 0 },
          ),
        ).toEqual([]);
        expect(called).toBe(0);

        const lines = yield* fetchServiceLogs(
          query,
          { environmentId: "env-1", serviceId: "svc-1" },
          { limit: 10 },
        );
        expect(lines.map((l) => l.message)).toEqual(["  indented"]);
      }),
  );

  it.effect(
    "tails new rows by advancing anchorDate, deduplicating anchor echoes, and distinguishing replicas",
    () =>
      Effect.gen(function* () {
        const calls: Array<EnvironmentLogsArgs> = [];
        const responses: Array<ReadonlyArray<RawLogRow>> = [
          [
            {
              timestamp: "2026-12-15T22:50:00.123456789Z",
              message: "old boot log",
              deploymentInstanceId: "inst-1",
            },
          ],
          [
            {
              timestamp: "2026-12-15T22:50:00.123456789Z",
              message: "old boot log",
              deploymentInstanceId: "inst-1",
            },
            {
              timestamp: "2026-12-15T23:00:01.000000100Z",
              message: "first live\n",
              deploymentInstanceId: "inst-1",
            },
          ],
          [
            {
              timestamp: "2026-12-15T23:00:01.000000100Z",
              message: "first live\n",
              deploymentInstanceId: "inst-1",
            },
            {
              timestamp: "2026-12-15T23:00:03.500000001Z",
              message: "ready",
              deploymentInstanceId: "inst-1",
            },
            {
              timestamp: "2026-12-15T23:00:03.500000001Z",
              message: "ready",
              deploymentInstanceId: "inst-2",
            },
          ],
        ];

        const query = (args: EnvironmentLogsArgs) =>
          Effect.sync(() => {
            calls.push(args);
            return responses.shift() ?? [];
          });

        yield* TestClock.setTime(Date.parse("2026-12-15T23:00:00.000Z"));
        const fiber = yield* streamServiceLogs(
          query,
          { environmentId: "env-1", serviceId: "svc-1" },
          { pollInterval: "2 seconds" },
        ).pipe(Stream.take(3), Stream.runCollect, Effect.forkChild({ startImmediately: true }));

        yield* TestClock.adjust("4 seconds");
        const emitted = Array.from(yield* Fiber.join(fiber));

        expect(emitted.map((l) => l.message)).toEqual(["first live", "ready", "ready"]);
        expect(calls).toEqual([
          {
            environmentId: "env-1",
            filter: "@service:svc-1",
            beforeLimit: 1,
          },
          {
            environmentId: "env-1",
            filter: "@service:svc-1",
            anchorDate: "2026-12-15T22:50:00.123456789Z",
            afterLimit: 500,
            beforeLimit: 0,
          },
          {
            environmentId: "env-1",
            filter: "@service:svc-1",
            anchorDate: "2026-12-15T23:00:01.000000100Z",
            afterLimit: 500,
            beforeLimit: 0,
          },
        ]);
      }),
  );

  it.effect("tails from a short lookback when a service has no prior logs yet", () =>
    Effect.gen(function* () {
      const calls: Array<EnvironmentLogsArgs> = [];
      const responses: Array<ReadonlyArray<RawLogRow>> = [
        [],
        [{ timestamp: "2026-12-15T22:59:58.000000000Z", message: "first ever line" }],
      ];
      const query = (args: EnvironmentLogsArgs) =>
        Effect.sync(() => {
          calls.push(args);
          return responses.shift() ?? [];
        });

      yield* TestClock.setTime(Date.parse("2026-12-15T23:00:00.000Z"));
      const fiber = yield* streamServiceLogs(
        query,
        { environmentId: "env-1", serviceId: "svc-1" },
        { pollInterval: "2 seconds" },
      ).pipe(Stream.take(1), Stream.runCollect, Effect.forkChild({ startImmediately: true }));

      yield* TestClock.adjust("2 seconds");
      const emitted = Array.from(yield* Fiber.join(fiber));

      expect(emitted.map((l) => l.message)).toEqual(["first ever line"]);
      expect(calls[1]?.anchorDate).toBe("2026-12-15T22:59:55.000Z");
    }),
  );

  it.effect("retries transient Railway errors during seed and poll without ending the tail", () =>
    Effect.gen(function* () {
      const transientIssue: GraphQLIssue = {
        _tag: "RailwayRateLimited",
        message: "Too Many Requests",
        path: ["environmentLogs"],
      };
      const steps: Array<
        Effect.Effect<
          ReadonlyArray<RawLogRow>,
          { readonly _tag: string; readonly message: string } | GraphQLFailure
        >
      > = [
        Effect.fail({ _tag: "RailwayInternalError", message: "temporary 500" }),
        Effect.succeed([{ timestamp: "2026-12-15T22:59:00.000000000Z", message: "seed" }]),
        Effect.fail(
          new GraphQLFailure({
            errors: [transientIssue],
            data: null,
            status: 429,
          }),
        ),
        Effect.succeed([{ timestamp: "2026-12-15T23:00:01.000000000Z", message: "recovered" }]),
      ];

      let attempts = 0;
      const query = (_args: EnvironmentLogsArgs) =>
        Effect.suspend(() => {
          attempts++;
          return steps.shift() ?? Effect.succeed([]);
        });

      yield* TestClock.setTime(Date.parse("2026-12-15T23:00:00.000Z"));
      const fiber = yield* streamServiceLogs(
        query,
        { environmentId: "env-1", serviceId: "svc-1" },
        { pollInterval: "2 seconds" },
      ).pipe(Stream.take(1), Stream.runCollect, Effect.forkChild({ startImmediately: true }));

      yield* TestClock.adjust("5 seconds");
      const emitted = Array.from(yield* Fiber.join(fiber));

      expect(attempts).toBe(4);
      expect(emitted.map((l) => l.message)).toEqual(["recovered"]);
    }),
  );

  it.effect("fails immediately on non-transient errors such as RailwayForbidden", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const denied = { _tag: "RailwayForbidden", message: "Not Authorized" } as const;
      const query = (_args: EnvironmentLogsArgs) =>
        Effect.suspend(() => {
          attempts++;
          return Effect.fail(denied);
        });

      const error = yield* streamServiceLogs(
        query,
        { environmentId: "env-1", serviceId: "svc-1" },
        { pollInterval: "2 seconds" },
      ).pipe(Stream.runCollect, Effect.flip);

      expect(error).toBe(denied);
      expect(attempts).toBe(1);
    }),
  );
});
