import { Query } from "@distilled.cloud/core/query";
import { Railway } from "@distilled.cloud/railway";
import type { LogLine, LogsInput } from "alchemy/Provider";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

/**
 * Runtime logs of a Railway service-backed resource (`Service`, `Function`,
 * the database templates). Both hooks read `environmentLogs` filtered by
 * `@service:<id>`, which returns what the service's deployments print while
 * running, across restarts and redeploys. Build logs are not included.
 */
export interface ServiceLogTarget {
  readonly environmentId: string;
  readonly serviceId: string;
}

export interface RawLogRow {
  readonly timestamp: string;
  readonly message: string;
  readonly deploymentInstanceId?: string | null | undefined;
}

const DEFAULT_LIMIT = 100;
const TAIL_PAGE_LIMIT = 500;
const TAIL_POLL_INTERVAL = "5 seconds";
/** How far behind the newest line each poll re-reads, for lines indexed late. */
export const TAIL_OVERLAP_MS = 5_000;

// Deleted services return `[]`; missing environments return `RailwayForbidden`
// ("Not Authorized"), which stays surfaced so real auth errors aren't hidden.
const readEnvironmentLogs = Query.fn(
  (args: {
    environmentId: string;
    filter: string;
    beforeLimit?: number;
    afterLimit?: number;
    anchorDate?: string;
  }) =>
    Railway.environmentLogs(args).pipe(
      Query.map((row) => ({
        timestamp: row.timestamp,
        message: row.message,
        deploymentInstanceId: row.tags?.deploymentInstanceId,
      })),
    ),
);

type LogsError = Effect.Error<ReturnType<typeof readEnvironmentLogs>>;

/**
 * distilled already retries a query's throttling and 5xx failures a few
 * times. A tail runs for as long as the user watches, so it rides out a
 * longer outage of the same kinds before ending. Auth, validation and other
 * 4xx failures end it at once.
 */
const isTransient = (error: LogsError) =>
  error._tag === "RailwayRateLimited" ||
  error._tag === "RailwayInternalError" ||
  (error._tag === "GraphQLTransportError" &&
    (error.status === undefined || error.status === 429 || error.status >= 500));

const retryTransient = <A, R>(effect: Effect.Effect<A, LogsError, R>) =>
  effect.pipe(
    Effect.retry({ while: isTransient, times: 5, schedule: Schedule.exponential("2 seconds") }),
  );

const serviceFilter = (serviceId: string) => `@service:${serviceId}`;

// A pre-created stub (see `precreate`) persists `serviceId: ""` until the
// service exists; it has no logs to read.
const hasService = (target: ServiceLogTarget) =>
  target.environmentId.length > 0 && target.serviceId.length > 0;

interface ParsedRow {
  readonly ms: number;
  readonly timestamp: string;
  readonly key: string;
  readonly line: LogLine;
}

const parseRow = (row: RawLogRow): ParsedRow | undefined => {
  const ms = Date.parse(row.timestamp);
  if (Number.isNaN(ms)) return undefined;
  return {
    ms,
    timestamp: row.timestamp,
    // Two replicas can print the same message at the same instant.
    key: `${row.timestamp}\0${row.deploymentInstanceId ?? ""}\0${row.message}`,
    line: { timestamp: new Date(ms), message: row.message.trimEnd() },
  };
};

const parseRows = (rows: ReadonlyArray<RawLogRow>) =>
  rows.flatMap((row) => parseRow(row) ?? []).sort((a, b) => a.ms - b.ms);

/** The newest `limit` lines, oldest first. */
export const newestLines = (rows: ReadonlyArray<RawLogRow>, limit: number): LogLine[] =>
  parseRows(rows)
    .slice(-limit)
    .map((row) => row.line);

/** The first `limit` lines at or after `sinceMs`, oldest first. */
export const linesSince = (
  rows: ReadonlyArray<RawLogRow>,
  sinceMs: number,
  limit: number,
): LogLine[] =>
  parseRows(rows)
    .filter((row) => row.ms >= sinceMs)
    .slice(0, limit)
    .map((row) => row.line);

/**
 * `Provider.logs` for a Railway service-backed resource: runtime logs only,
 * oldest first. Without `since` it returns the newest `limit` lines; with
 * `since` it reads forward from it and returns the first `limit` lines.
 */
export const serviceLogs = (target: ServiceLogTarget, options: LogsInput) => {
  const limit = options.limit ?? DEFAULT_LIMIT;
  if (!hasService(target) || limit <= 0) return Effect.succeed<LogLine[]>([]);
  const query = { environmentId: target.environmentId, filter: serviceFilter(target.serviceId) };
  const since = options.since;
  return since === undefined
    ? readEnvironmentLogs({ ...query, beforeLimit: limit }).pipe(
        Effect.map((rows) => newestLines(rows, limit)),
      )
    : readEnvironmentLogs({
        ...query,
        anchorDate: since.toISOString(),
        afterLimit: limit,
        beforeLimit: 0,
      }).pipe(Effect.map((rows) => linesSince(rows, since.getTime(), limit)));
};

/**
 * Where a tail reads next. Each poll asks for the lines after `anchor`, which
 * trails the newest line seen by {@link TAIL_OVERLAP_MS} so a line another
 * replica printed earlier but Railway indexed later is still picked up;
 * `seen` drops the lines the overlap reads twice.
 */
export interface TailCursor {
  /** `anchorDate` of the next poll. */
  readonly anchor: string;
  readonly anchorMs: number;
  /** Newest timestamp seen so far. */
  readonly newestMs: number;
  /** Lines before this predate the tail and are never emitted. */
  readonly startMs: number;
  /** Lines already emitted at or after `anchorMs`, by key. */
  readonly seen: ReadonlyMap<string, number>;
}

/**
 * Start a tail at the newest existing line, so history isn't replayed and a
 * skewed local clock doesn't drop lines. A service with no logs yet starts a
 * little before `nowMs`.
 */
export const startTail = (seedRows: ReadonlyArray<RawLogRow>, nowMs: number): TailCursor => {
  const parsed = parseRows(seedRows);
  const startMs = parsed.at(-1)?.ms ?? nowMs - TAIL_OVERLAP_MS;
  const anchorMs = startMs - TAIL_OVERLAP_MS;
  return {
    anchor: new Date(anchorMs).toISOString(),
    anchorMs,
    newestMs: startMs,
    startMs,
    seen: new Map(parsed.map((row) => [row.key, row.ms])),
  };
};

/**
 * Fold one poll's page into the cursor and return the lines not emitted yet.
 *
 * A full page means Railway has more lines after it than it returned. The
 * next poll then reads from the page's newest line instead of trailing it,
 * so a burst is drained page by page (the overlap is skipped for that poll).
 * If every line of a full page shares the anchor's timestamp the cursor can't
 * move, so it steps 1 ms past it and reports `skipped`: lines beyond the page
 * at that exact timestamp are lost.
 */
export const advanceTail = (
  cursor: TailCursor,
  rows: ReadonlyArray<RawLogRow>,
  pageLimit: number,
): { readonly cursor: TailCursor; readonly lines: LogLine[]; readonly skipped: boolean } => {
  const parsed = parseRows(rows);
  const seen = new Map(cursor.seen);
  const lines: LogLine[] = [];
  let newestMs = cursor.newestMs;
  let pageNewest: ParsedRow | undefined;
  for (const row of parsed) {
    if (
      pageNewest === undefined ||
      row.ms > pageNewest.ms ||
      (row.ms === pageNewest.ms && row.timestamp > pageNewest.timestamp)
    ) {
      pageNewest = row;
    }
    newestMs = Math.max(newestMs, row.ms);
    if (row.ms < cursor.startMs || seen.has(row.key)) continue;
    seen.set(row.key, row.ms);
    lines.push(row.line);
  }

  let anchor = cursor.anchor;
  let anchorMs = cursor.anchorMs;
  let skipped = false;
  if (rows.length >= pageLimit && pageNewest !== undefined) {
    if (pageNewest.timestamp === cursor.anchor) {
      anchorMs = pageNewest.ms + 1;
      anchor = new Date(anchorMs).toISOString();
      skipped = true;
    } else {
      anchor = pageNewest.timestamp;
      anchorMs = pageNewest.ms;
    }
  } else if (newestMs - TAIL_OVERLAP_MS > cursor.anchorMs) {
    anchorMs = newestMs - TAIL_OVERLAP_MS;
    anchor = new Date(anchorMs).toISOString();
  }

  // Polls never read before `anchorMs` again, so older keys can go.
  for (const [key, ms] of seen) if (ms < anchorMs) seen.delete(key);

  return { cursor: { anchor, anchorMs, newestMs, startMs: cursor.startMs, seen }, lines, skipped };
};

/**
 * `Provider.tail` for a Railway service-backed resource: runtime logs only.
 * Railway has no log subscription this API token can use, so it polls
 * `environmentLogs` every 5 seconds from a trailing cursor (see
 * {@link advanceTail}).
 */
export const serviceTail = (target: ServiceLogTarget) => {
  if (!hasService(target)) return Stream.empty;
  const query = { environmentId: target.environmentId, filter: serviceFilter(target.serviceId) };
  return Stream.unwrap(
    Effect.gen(function* () {
      const seedRows = yield* retryTransient(readEnvironmentLogs({ ...query, beforeLimit: 1 }));
      const cursor = yield* Ref.make(startTail(seedRows, yield* Clock.currentTimeMillis));
      const poll = Effect.gen(function* () {
        const current = yield* Ref.get(cursor);
        const rows = yield* retryTransient(
          readEnvironmentLogs({
            ...query,
            anchorDate: current.anchor,
            afterLimit: TAIL_PAGE_LIMIT,
            beforeLimit: 0,
          }),
        );
        const next = advanceTail(current, rows, TAIL_PAGE_LIMIT);
        yield* Ref.set(cursor, next.cursor);
        if (next.skipped) {
          yield* Effect.logWarning(
            `Railway service ${target.serviceId}: more than ${TAIL_PAGE_LIMIT} log lines share timestamp ${current.anchor}; some were skipped`,
          );
        }
        return next.lines;
      });
      return Stream.fromEffectSchedule(poll, Schedule.spaced(TAIL_POLL_INTERVAL)).pipe(
        Stream.flatMap(Stream.fromIterable),
      );
    }),
  );
};
