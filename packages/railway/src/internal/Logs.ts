import { Query } from "@distilled.cloud/core/query";
import { Railway } from "@distilled.cloud/railway";
import type { LogLine, LogsInput } from "alchemy/Provider";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

export interface ServiceLogTarget {
  readonly environmentId: string;
  readonly serviceId: string;
}

export interface EnvironmentLogsArgs {
  readonly environmentId: string;
  readonly filter: string;
  readonly beforeLimit?: number;
  readonly afterLimit?: number;
  readonly anchorDate?: string;
}

export interface RawLogRow {
  readonly timestamp: string;
  readonly message: string;
  readonly deploymentInstanceId?: string | null | undefined;
}

export type EnvironmentLogsQuery<E = never, R = never> = (
  args: EnvironmentLogsArgs,
) => Effect.Effect<ReadonlyArray<RawLogRow>, E, R>;

const DEFAULT_LIMIT = 100;
const TAIL_PAGE_LIMIT = 500;
const TAIL_MAX_SEEN = 2000;
const TAIL_EMPTY_LOOKBACK_MS = 5_000;

const TRANSIENT_ERROR_TAGS = new Set([
  "RailwayRateLimited",
  "RailwayInternalError",
  "RailwayRequestProcessingError",
  "GraphQLTransportError",
]);

const defaultTailRetrySchedule = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("30 seconds"),
]);

const isTransientLogError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null || !("_tag" in error)) return false;
  const tag = (error as { readonly _tag: unknown })._tag;
  if (typeof tag !== "string") return false;
  if (TRANSIENT_ERROR_TAGS.has(tag)) return true;
  if (tag === "GraphQLFailure" && "errors" in error && Array.isArray(error.errors)) {
    return (
      error.errors.length > 0 &&
      error.errors.every(
        (issue: unknown) =>
          typeof issue === "object" &&
          issue !== null &&
          "_tag" in issue &&
          typeof issue._tag === "string" &&
          TRANSIENT_ERROR_TAGS.has(issue._tag),
      )
    );
  }
  return false;
};

const serviceFilter = (serviceId: string) => `@service:${serviceId}`;

// Deleted services return `[]`; missing environments return `RailwayForbidden`
// ("Not Authorized"), which stays surfaced so real auth errors aren't hidden.
const readEnvironmentLogs = Query.fn((args: EnvironmentLogsArgs) =>
  Railway.environmentLogs(args).pipe(
    Query.map((row) => ({
      timestamp: row.timestamp,
      message: row.message,
      deploymentInstanceId: row.tags?.deploymentInstanceId,
    })),
  ),
);

const parseRow = (row: RawLogRow): { readonly ms: number; readonly line: LogLine } | undefined => {
  const ms = Date.parse(row.timestamp);
  if (Number.isNaN(ms)) return undefined;
  return {
    ms,
    line: {
      timestamp: new Date(ms),
      message: row.message.trimEnd(),
    },
  };
};

const rowKey = (row: RawLogRow) =>
  `${row.timestamp}\0${row.deploymentInstanceId ?? ""}\0${row.message}`;

/**
 * Fetch the newest `limit` logs for a service on or after `since`, oldest-first.
 * Queries `environmentLogs` by `@service:` so logs span restarts and redeploys;
 * Railway's `beforeLimit` is inclusive (`limit + 1`) and ignores `afterDate`.
 */
export const fetchServiceLogs = <E, R>(
  query: EnvironmentLogsQuery<E, R>,
  target: ServiceLogTarget,
  options: LogsInput,
): Effect.Effect<LogLine[], E, R> => {
  if (target.environmentId.length === 0 || target.serviceId.length === 0) {
    return Effect.succeed([]);
  }
  const limit = options.limit ?? DEFAULT_LIMIT;
  if (limit <= 0) return Effect.succeed([]);
  const sinceMs = options.since?.getTime();

  return query({
    environmentId: target.environmentId,
    filter: serviceFilter(target.serviceId),
    beforeLimit: limit,
  }).pipe(
    Effect.map((rows) => {
      const parsed: Array<{ readonly ms: number; readonly line: LogLine }> = [];
      for (const row of rows) {
        const entry = parseRow(row);
        if (entry === undefined) continue;
        if (sinceMs !== undefined && entry.ms < sinceMs) continue;
        parsed.push(entry);
      }
      parsed.sort((a, b) => a.ms - b.ms);
      return parsed.slice(-limit).map((entry) => entry.line);
    }),
  );
};

export interface StreamServiceLogsOptions {
  readonly pollInterval?: Duration.Input;
  readonly pageLimit?: number;
  readonly maxSeen?: number;
}

/**
 * Poll `environmentLogs` with an advancing `anchorDate` cursor. Seeds from
 * `beforeLimit: 1` so local clock skew doesn't drop lines and history isn't
 * replayed; retries transient errors so one blip doesn't end a merged tail.
 */
export const streamServiceLogs = <E, R>(
  query: EnvironmentLogsQuery<E, R>,
  target: ServiceLogTarget,
  options?: StreamServiceLogsOptions,
): Stream.Stream<LogLine, E, R> => {
  if (target.environmentId.length === 0 || target.serviceId.length === 0) {
    return Stream.empty;
  }
  const filter = serviceFilter(target.serviceId);
  const pollInterval = options?.pollInterval ?? "2 seconds";
  const pageLimit = options?.pageLimit ?? TAIL_PAGE_LIMIT;
  const maxSeen = options?.maxSeen ?? TAIL_MAX_SEEN;

  const withTransientRetry = <A>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.retry({
        while: isTransientLogError,
        schedule: defaultTailRetrySchedule,
      }),
    );

  return Stream.unwrap(
    Effect.gen(function* () {
      const seen = new Set<string>();
      const remember = (key: string) => {
        seen.add(key);
        if (seen.size > maxSeen) {
          const oldest = seen.values().next().value;
          if (oldest !== undefined) seen.delete(oldest);
        }
      };

      const seedRows = yield* withTransientRetry(
        query({
          environmentId: target.environmentId,
          filter,
          beforeLimit: 1,
        }),
      );

      let seededMs: number | undefined;
      let seededCursor: string | undefined;
      for (const row of seedRows) {
        const entry = parseRow(row);
        if (entry === undefined) continue;
        remember(rowKey(row));
        if (seededMs === undefined || entry.ms >= seededMs) {
          seededMs = entry.ms;
          seededCursor = row.timestamp;
        }
      }

      const nowMs = yield* Clock.currentTimeMillis;
      let cursorMs = seededMs ?? nowMs - TAIL_EMPTY_LOOKBACK_MS;
      let cursor = seededCursor ?? DateTime.formatIso(DateTime.makeUnsafe(cursorMs));

      const poll = withTransientRetry(
        Effect.suspend(() =>
          query({
            environmentId: target.environmentId,
            filter,
            anchorDate: cursor,
            afterLimit: pageLimit,
            beforeLimit: 0,
          }),
        ),
      ).pipe(
        Effect.map((rows) => {
          const fresh: Array<{
            readonly ms: number;
            readonly raw: RawLogRow;
            readonly line: LogLine;
          }> = [];
          for (const row of rows) {
            const entry = parseRow(row);
            if (entry === undefined || entry.ms < cursorMs) continue;
            const key = rowKey(row);
            if (seen.has(key)) continue;
            remember(key);
            fresh.push({ ms: entry.ms, raw: row, line: entry.line });
          }
          fresh.sort((a, b) => a.ms - b.ms);
          const last = fresh.at(-1);
          if (last !== undefined) {
            cursorMs = last.ms;
            cursor = last.raw.timestamp;
          }
          return fresh.map((entry) => entry.line);
        }),
      );

      return Stream.fromEffectSchedule(poll, Schedule.spaced(pollInterval)).pipe(
        Stream.flatMap(Stream.fromIterable),
      );
    }),
  );
};

/** Historical `Provider.logs` implementation for any Railway service-backed resource. */
export const serviceLogs = (target: ServiceLogTarget, options: LogsInput) =>
  fetchServiceLogs(readEnvironmentLogs, target, options);

/** Live `Provider.tail` implementation for any Railway service-backed resource. */
export const serviceTail = (target: ServiceLogTarget) =>
  streamServiceLogs(readEnvironmentLogs, target);
