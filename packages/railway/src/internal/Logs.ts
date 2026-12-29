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

const NS_PER_MS = 1_000_000n;
const NS_PER_SECOND = 1_000_000_000n;
const TAIL_OVERLAP_NS = BigInt(TAIL_OVERLAP_MS) * NS_PER_MS;

const RFC3339 = /^(.+T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Nanoseconds since the epoch of an RFC3339 timestamp. Railway prints a
 * nanosecond fraction (`2026-12-16T12:00:00.123900000Z`), which `Date` cuts to
 * milliseconds; comparing at that precision would reorder lines inside one
 * millisecond. Fractions of any width are accepted.
 */
export const timestampNanos = (timestamp: string): bigint | undefined => {
  const match = RFC3339.exec(timestamp);
  if (match === null) return undefined;
  const wholeMs = Date.parse(`${match[1]}${match[3]}`);
  if (Number.isNaN(wholeMs)) return undefined;
  const fraction = (match[2] ?? "").padEnd(9, "0").slice(0, 9);
  return BigInt(wholeMs) * NS_PER_MS + BigInt(fraction);
};

/**
 * The UTC RFC3339 form Railway prints, with a nanosecond fraction. A tail
 * passes it back as `anchorDate`, as it passes Railway's own timestamps when
 * draining a full page, so the anchor keeps the precision of the lines.
 */
export const formatNanos = (ns: bigint): string => {
  const seconds = ns / NS_PER_SECOND;
  const fraction = (ns % NS_PER_SECOND).toString().padStart(9, "0");
  return `${new Date(Number(seconds) * 1000).toISOString().slice(0, 19)}.${fraction}Z`;
};

interface ParsedRow {
  readonly ns: bigint;
  readonly timestamp: string;
  readonly key: string;
  readonly line: LogLine;
}

const parseRow = (row: RawLogRow): ParsedRow | undefined => {
  const ns = timestampNanos(row.timestamp);
  if (ns === undefined) return undefined;
  return {
    ns,
    timestamp: row.timestamp,
    // Two replicas can print the same message at the same instant.
    key: `${row.timestamp}\0${row.deploymentInstanceId ?? ""}\0${row.message}`,
    line: { timestamp: new Date(Number(ns / NS_PER_MS)), message: row.message.trimEnd() },
  };
};

// `sort` is stable, so lines at the same instant keep Railway's order.
const parseRows = (rows: ReadonlyArray<RawLogRow>) =>
  rows
    .flatMap((row) => parseRow(row) ?? [])
    .sort((a, b) => (a.ns < b.ns ? -1 : a.ns > b.ns ? 1 : 0));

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
): LogLine[] => {
  const sinceNs = BigInt(sinceMs) * NS_PER_MS;
  return parseRows(rows)
    .filter((row) => row.ns >= sinceNs)
    .slice(0, limit)
    .map((row) => row.line);
};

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
 * `seen` drops the lines the overlap reads twice. Instants are nanoseconds
 * since the epoch (see {@link timestampNanos}).
 */
export interface TailCursor {
  /** `anchorDate` of the next poll. */
  readonly anchor: string;
  readonly anchorNs: bigint;
  /** Newest timestamp seen so far. */
  readonly newestNs: bigint;
  /** Lines before this predate the tail and are never emitted. */
  readonly startNs: bigint;
  /** Lines already emitted at or after `anchorNs`, by key. */
  readonly seen: ReadonlyMap<string, bigint>;
}

/**
 * Start a tail at the newest existing line, so history isn't replayed and a
 * skewed local clock doesn't drop lines. A service with no logs yet starts a
 * little before `nowMs`.
 */
export const startTail = (seedRows: ReadonlyArray<RawLogRow>, nowMs: number): TailCursor => {
  const parsed = parseRows(seedRows);
  const startNs = parsed.at(-1)?.ns ?? BigInt(nowMs) * NS_PER_MS - TAIL_OVERLAP_NS;
  const anchorNs = startNs - TAIL_OVERLAP_NS;
  return {
    anchor: formatNanos(anchorNs),
    anchorNs,
    newestNs: startNs,
    startNs,
    seen: new Map(parsed.map((row) => [row.key, row.ns])),
  };
};

/**
 * Fold one poll's page into the cursor and return the lines not emitted yet.
 *
 * A full page means Railway has more lines after it than it returned. The
 * next poll then reads from the page's newest line instead of trailing it,
 * so a burst is drained page by page (the overlap is skipped for that poll).
 * If every line of a full page shares the anchor's timestamp the cursor can't
 * move, so it steps 1 ns past it and reports `skipped`: lines beyond the page
 * at that exact nanosecond are lost. Should Railway compare `anchorDate` at a
 * coarser precision, that step returns a full page entirely behind the anchor;
 * the cursor then moves to the next millisecond and reports `skipped`, so the
 * tail keeps going instead of rereading that page forever.
 */
export const advanceTail = (
  cursor: TailCursor,
  rows: ReadonlyArray<RawLogRow>,
  pageLimit: number,
): { readonly cursor: TailCursor; readonly lines: LogLine[]; readonly skipped: boolean } => {
  const seen = new Map(cursor.seen);
  const lines: LogLine[] = [];
  let newestNs = cursor.newestNs;
  let pageNewest: ParsedRow | undefined;
  for (const row of parseRows(rows)) {
    // The poll asked for lines at or after the anchor; ignore any it didn't.
    if (row.ns < cursor.anchorNs) continue;
    pageNewest = row;
    if (row.ns > newestNs) newestNs = row.ns;
    if (row.ns < cursor.startNs || seen.has(row.key)) continue;
    seen.set(row.key, row.ns);
    lines.push(row.line);
  }

  let anchor = cursor.anchor;
  let anchorNs = cursor.anchorNs;
  let skipped = false;
  if (rows.length >= pageLimit && pageNewest === undefined) {
    anchorNs = (cursor.anchorNs / NS_PER_MS + 1n) * NS_PER_MS;
    anchor = formatNanos(anchorNs);
    skipped = true;
  } else if (rows.length >= pageLimit && pageNewest !== undefined) {
    if (pageNewest.ns === cursor.anchorNs) {
      anchorNs = pageNewest.ns + 1n;
      anchor = formatNanos(anchorNs);
      skipped = true;
    } else {
      anchor = pageNewest.timestamp;
      anchorNs = pageNewest.ns;
    }
  } else if (newestNs - TAIL_OVERLAP_NS > cursor.anchorNs) {
    anchorNs = newestNs - TAIL_OVERLAP_NS;
    anchor = formatNanos(anchorNs);
  }

  // Polls never read before `anchorNs` again, so older keys can go.
  for (const [key, ns] of seen) if (ns < anchorNs) seen.delete(key);

  return { cursor: { anchor, anchorNs, newestNs, startNs: cursor.startNs, seen }, lines, skipped };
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
            `Railway service ${target.serviceId}: log paging could not advance past ${current.anchor}, so the tail moved on to ${next.cursor.anchor}; some log lines may have been skipped`,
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
