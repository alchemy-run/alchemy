/**
 * The per-repo Durable Object (DESIGN.md §2, §3.4, §3.6, §8).
 *
 * One DO per repo, addressed by `getByName(repoId)` (a ULID — never
 * `owner/name`, so renames never move data). The DO owns refs, the object
 * index and loose bytes, tokens, the commit graph, push staging, and the
 * alarm jobs (import / fork / delete-purge / staging-GC). It runs the git
 * v0 wire protocol in its `fetch` handler — advertisement, upload-pack,
 * receive-pack — because every byte those need lives in this DO's SQLite.
 *
 * NOTE: the protocol *choreography* (advertisement builder, request
 * parsers, pack writer/parser) is implemented in this file against the
 * pure codec primitives in `src/Protocol/` (`Pkt`, `Sideband`, `ObjectCodec`,
 * `Delta`, `Zlib`, `Store`). DESIGN.md places these in
 * `src/git/{Advertise,UploadPack,ReceivePack,PackParser,PackWriter}.ts`;
 * they live here (exported) until the git-layer split lands — moving them
 * is a mechanical extraction.
 *
 * ### Wire endpoints
 * The Worker proxies these untouched to `stub.fetch`:
 * **Example:** Routes served by this DO's fetch handler
 * ```
 * GET  /:owner/:repo[.git]/info/refs?service=git-(upload|receive)-pack
 * POST /:owner/:repo[.git]/git-upload-pack
 * POST /:owner/:repo[.git]/git-receive-pack
 * ```
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import type * as cf from "@cloudflare/workers-types";
import type { HttpEffect } from "alchemy/Http";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  BranchMissing,
  MergeConflict,
  NoMergeBase,
  NothingToMerge,
  ObjectNotFound,
  PullExists,
  PullNotFound,
  PullStateConflict,
  ReadOnlyRepo,
  RefConflict,
  RefNotFound,
  RepoNotFound,
  ValidationError,
  WrongObjectType,
  type Oid as ApiOid,
  type RepoStatus,
} from "./Api.ts";
import type { BlobMultipart, UploadedPart } from "./BlobStore.ts";
import { BlobStore, type BlobStoreShape } from "./BlobStore.ts";
import {
  HASHER_BINDING,
  InternalSecret,
  type HasherShape,
  type HashPartResult,
} from "./Hasher/Hasher.ts";
import {
  bundleCovers,
  bundleUncovered,
  hashRefs,
  hasBundleMember,
  runBundleJob,
  type BundleInfo,
} from "./Jobs/Bundle.ts";
import { runCompactJob, runGeometricMergeJob, shouldCompact } from "./Jobs/Compact.ts";
import { BUNDLE_ROUTE, type BundlePlan, type BundlePlanEntry } from "./Jobs/DeltaBundle.ts";
import {
  backfillForkPackKeys,
  runForkJob,
  snapshotStream,
  type SnapshotChunk,
} from "./Jobs/Fork.ts";
import {
  beginGcRun,
  flushPendingDeletes,
  queueDeleteSync,
  GC_DEFAULT_GRACE_MS,
  GC_DELETE_DELAY_MS,
  GC_MIN_SPACING_MS,
  GC_SLICE_MS,
  stepGc,
  type GcJobOptions,
  type GcRunState,
  type GcRunSummary,
  type GcStats,
} from "./Jobs/Gc.ts";
import { runImport, type ImportSource } from "./Jobs/Import.ts";
import { runPurgeJob } from "./Jobs/Purge.ts";
import { applyDelta, readDeltaHeader } from "./Protocol/Delta.ts";
import {
  bytesToHex,
  concatBytes,
  decodeOfsDeltaOffset,
  decodeTypeSize,
  encodeCommit,
  encodeTypeSize,
  hashObject,
  hashObjectSync,
  isDeltaType,
  isOid,
  looseHeader,
  makeSha1,
  ObjectType,
  objectTypeName,
  parseCommit,
  parseTag,
  parseTree,
  treeEntryKind,
  utf8Encode,
  ZERO_OID,
  type ObjectTypeName,
  type Oid,
} from "./Protocol/ObjectCodec.ts";
import * as PackParser from "./Protocol/PackParser.ts";
import type { RandomAccess } from "./Protocol/PackParser.ts";
import type { ScanResult } from "./Protocol/PartialScan.ts";
import type { DeltaBase } from "./Protocol/PartialScan.ts";
import {
  decodePktLines,
  errPkt,
  flushPkt,
  pktPayloadText,
  pktText,
  readPktLineAt,
  type PktLine,
} from "./Protocol/Pkt.ts";
import { progressMessage, pumpPackBody } from "./Protocol/Sideband.ts";
import { StoreError, type ManifestEntry, type ObjectSource } from "./Protocol/Store.ts";
import {
  applyTreeChanges,
  conflictingPaths,
  diffTrees,
  type DiffEntryData,
} from "./Protocol/TreeDiff.ts";
import * as Zlib from "./Protocol/Zlib.ts";
import { RESOLVED_ZLIB_LEVEL } from "./Protocol/Zlib.ts";
import { decodeStagedBatch } from "./PushWire.ts";
import { RegistryStore, ulid } from "./RegistryObject.ts";
import { computeClosure } from "./Store/Closure.ts";
import { encodeHeadSnapshot, type HeadSnapshot } from "./Store/HeadSnapshot.ts";
import { SPILL_PART_BYTES } from "./Store/IncomingBody.ts";
import { coalesceRanges, makeSignal, ReadWindow, type RangeRequest } from "./Store/IngestFlow.ts";
import {
  EntryIndex,
  LocBlob,
  LocMemory,
  LocPending,
  LocWire,
  OidMap,
} from "./Store/IngestIndex.ts";
import {
  bundleKey,
  headKey,
  incomingScratchKey,
  packIdOfKey,
  packKeyOf,
  packKeyOfRow,
} from "./Store/Keys.ts";
import {
  makeObjectStore,
  MAX_OBJECT_SIZE,
  type ObjectStore,
  type StagedObject,
  LIVE_OBJECTS,
  STAGED_BY,
  doomedSync,
  freshenSync,
  commitStagedSync,
  releaseStagedSync,
} from "./Store/ObjectStore.ts";
import { blobRandomAccess } from "./Store/PackSource.ts";
import {
  initRepoSchema,
  makeSqlClient,
  type JobRow,
  type PullRow,
  type RefRow,
} from "./Store/Sql.ts";
import type { StreamingFeeder } from "./Store/StreamingSource.ts";
import { BACKPRESSURE_BYTES, RETAIN_BYTES } from "./Store/StreamingSource.ts";

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pushes up to this size are ingested straight from memory; larger ones are
 * parked in R2 and parsed from there (DESIGN.md §3.6). A **buffering
 * threshold, not a limit** — a push larger than this is no longer rejected.
 *
 * The spill threshold of the streaming receive (`receiveWireBody`): bodies
 * up to this size are buffered and parsed from memory (the fast path, at
 * 50 MiB the bound v1 validated for a 128 MB isolate); larger bodies are
 * never materialized — they stream into an R2 multipart upload as they
 * arrive and are parsed back through bounded windows.
 *
 * Measured on the 38 MiB alchemy-repo push: ~20 s in memory, ~37 s through
 * R2. The R2 path costs about 2x, and is unbounded — the full 67 MiB
 * alchemy history (44k objects) pushed in 92 s.
 */
export const MAX_PACK_BYTES = 4 * 1024 * 1024;
// 4 MiB (was 50, then 24): with promoted wire packs (DESIGN §22.5) the
// spilled path is the FAST one — it never writes blob bytes to SQLite, so
// staging and the staged→live flip cost milliseconds instead of seconds
// (a 5.7 MiB in-memory push spent 6 s in finalize on production; a 40 MiB
// spilled one 0.7 s). Only genuinely small pushes stay in memory.
// 24 MiB, down from the 50 MiB v1 validated with ONE active repo: instances
// of this class share an isolate, so the in-memory pack, the ingest's
// resolved-content LRU (20 MiB) and staging batch (8 MiB) sit beside every
// other active repo's working set. DESIGN §22.4 records the OOM that
// motivated it; the R2 path costs ~2x on the bytes above the threshold.

/** Objects staged per SQL transaction during ingest (DESIGN.md §16.6). */
/** Bytes per hasher part — the spill part size, so a part is one R2 part (DESIGN §22.7). */
export const HASH_PART_BYTES = 4 * 1024 * 1024;
/** Hasher calls in flight per push (DESIGN §22.8). */
export const HASH_CONCURRENCY = 8;
// 4 MiB (was 8): the hasher chain is sequential (each part needs the
// previous part's boundary), so a smaller part shortens both the tail after
// the upload ends and the granularity at which the upload can run ahead.

export const STAGE_BATCH_OBJECTS = 2048;
// 2048 (was 256): measured on production, staging cost tracked the number
// of transaction COMMITs (~100 ms each), not rows — 61 commits for a
// 15.6k-object push. Objects average a few KiB, so 2048 stays well under
// STAGE_BATCH_BYTES; the byte cap still bounds memory for large objects.

/** Byte budget per staging batch, so a batch of large blobs stays bounded. */
export const STAGE_BATCH_BYTES = 4 * 1024 * 1024;
// 4 MiB (was 8): a push's batches in flight to the DO each hold their
// encoded rows (DESIGN §22.16).

// ── push-ingest memory (DESIGN §22.16) ──────────────────────────────────
// A spilled push's working set is bounded by these, not by the pack.

/** Delta-resolved bytes (resolved packs, scratch bases) are written out every this much. */
export const RESOLVED_FLUSH_BYTES = 4 * 1024 * 1024;
/** How far the pump reads ahead of what the consumer still needs. */
export const PUMP_AHEAD_BYTES = 2 * 1024 * 1024;
/** Non-delta blobs larger than this are hashed as they stream, never held whole. */
export const STREAM_ENTRY_BYTES = 4 * 1024 * 1024;
/** What one hasher call may hand back from in-chunk delta resolution (`scanPart`). */
export const RESOLVE_BUDGET_BYTES = 2 * 1024 * 1024;
/**
 * Inflated delta bases one hasher call keeps while scanning a chunk (the
 * scanner's default is 20 MiB, most of a Worker for one synchronous call).
 */
export const SCAN_CACHE_BYTES = 1 * 1024 * 1024;
/** The limits every pump `hashPart` call scans under. */
const scanLimits = {
  maxObjectSize: MAX_OBJECT_SIZE,
  resolveBudget: RESOLVE_BUDGET_BYTES,
  cacheBytes: SCAN_CACHE_BYTES,
} as const;
/** Ranged reads merge neighbours closer than this… */
export const RANGE_GAP_BYTES = 32 * 1024;
/** …up to this much per read. */
export const RANGE_READ_BYTES = 1024 * 1024;
/** Ranged reads in flight. */
export const RANGE_READ_CONCURRENCY = 4;
/**
 * Compressed bytes of cross-chunk deltas kept in memory from the scan for
 * the depth-first resolution (DESIGN §22.20); the rest are read back by
 * range, a batch ahead of the resolution. Small on purpose: the scan's
 * memory is the push's peak (GitApprove's 12k cross-chunk deltas fit, about
 * 4 MiB; vite's 65k pass 20 MiB and are mostly read back).
 */
export const DELTA_RETAIN_BYTES = 4 * 1024 * 1024;
/** Slab size of the retained-delta arena (one allocation per slab, not per delta). */
const DELTA_ARENA_SLAB = 1024 * 1024;
/**
 * Base contents the depth-first resolution holds along its current chain
 * (DESIGN §22.20). Past it, the deepest-needed-last frames drop their
 * content and re-derive it from the nearest frame that kept one.
 */
export const RESOLVE_STACK_BYTES = 6 * 1024 * 1024;
/**
 * The depth-first resolution returns to the event loop after this many bytes
 * of results, so the R2 writes and the next batch's reads progress.
 */
export const RESOLVE_YIELD_BYTES = 2 * 1024 * 1024;
/** Results handed to staging at once (they are copied into the resolved pack or a row batch). */
export const RESOLVE_OUT_BYTES = 1024 * 1024;
/** Leaf blobs up to this size are resolved into one reused buffer. */
export const RESOLVE_REUSE_BYTES = 1024 * 1024;
/** Stored bytes of bases, plus the deltas they need that were not retained, read per batch. */
export const RESOLVE_BATCH_BYTES = 2 * 1024 * 1024;
/** A delta chain deeper than this is refused (git's own `pack.depth` maximum is 4095). */
export const MAX_RESOLVE_DEPTH = 4095;
/**
 * Resolved-pack writes in flight at once during the depth-first resolution,
 * each holding its bytes; during the scan, which holds the body's read-ahead
 * and the chunk results, one.
 */
export const MATERIAL_WRITES_IN_FLIGHT = 1;
const EMPTY_BYTES = new Uint8Array(0);
const flatEncoder = new TextEncoder();
const flatDecoder = new TextDecoder();
/**
 * A fresh flat copy of `s`. A substring is a view that keeps its whole
 * parent alive (a commit id pins the commit's text), and JavaScript has no
 * call that copies a string's characters: a round trip through UTF-8 does.
 * Ids are 40 ASCII characters, once per commit.
 */
const flatString = <S extends string>(s: S): S => flatDecoder.decode(flatEncoder.encode(s)) as S;

// The tree-diff caps (`MAX_DIFF_FILES`, `MAX_DIFF_TREE_READS`) live with
// the pure walk in `Protocol/TreeDiff.ts`; re-exported here alongside the other
// serving-plane bounds.
export { MAX_DIFF_FILES, MAX_DIFF_TREE_READS } from "./Protocol/TreeDiff.ts";

/** Max commits popped by the merge-base paint walk. */
export const MAX_COMPARE_WALK = 10_000;

/** Max commits returned in a Comparison's `commits` array. */
export const MAX_COMPARE_COMMITS = 250;

/**
 * Max commits popped by the PR live-field walk (`getPull`). Saturation
 * makes the numeric detail fields `null` (reason `"unknown"`); merge still
 * works because {@link MAX_PULL_MERGE_WALK} gives the merge path a deeper
 * budget.
 */
export const MAX_PULL_WALK = 5_000;

/** Deeper walk budget for `mergePull` (needs only reachability + one base). */
export const MAX_PULL_MERGE_WALK = 50_000;

/** Conflicting paths reported on a `MergeConflict` (the set may be larger). */
export const MAX_CONFLICT_PATHS = 20;

/** Agent string advertised on the wire. */
export const GIT_AGENT = "git-service/1";

/** How long a push waits for ingest memory before answering 503. */
export const PUSH_WAIT_TIMEOUT = "30 seconds";

/**
 * Memory the Repo DO lends to concurrent push ingests, in MiB — one
 * permit per MiB (DESIGN.md §2.1).
 *
 * The semaphore exists for MEMORY, not correctness: a DO is
 * single-threaded, but its input gate is only closed across *storage*
 * awaits, and receive-pack awaits the network and blob storage — so two
 * pushes genuinely interleave. Correctness across that interleave is
 * already handled by data scoping (`staged_push = pushId`, and every
 * read filtering `staged_push IS NULL`) plus a synchronous
 * `transactionSync` finalize. What is left is that two concurrent
 * 50 MiB buffers would exhaust the 128 MB isolate.
 *
 * Bounding the resource rather than the count is what lets pushes to
 * different branches proceed together: a normal push is kilobytes and
 * takes one permit, so it no longer queues behind a large one.
 */
export const PUSH_MEMORY_BUDGET_MB = 64;

let sharedPushGate: Semaphore.Semaphore | undefined;
/**
 * The push-admission semaphore, ONE per isolate (DESIGN §21.2, §22.4). DO
 * instances of a class share an isolate, so a per-instance gate would let
 * N repos each admit a full budget's worth of concurrent pushes.
 */
export const isolatePushGate: Effect.Effect<Semaphore.Semaphore> = Effect.suspend(() =>
  sharedPushGate === undefined
    ? Semaphore.make(PUSH_MEMORY_BUDGET_MB).pipe(
        Effect.tap((gate) =>
          Effect.sync(() => {
            sharedPushGate = gate;
          }),
        ),
      )
    : Effect.succeed(sharedPushGate),
);

/**
 * Permits a push must reserve: its buffered ceiling in MiB. A body
 * larger than {@link MAX_PACK_BYTES} spills to blob storage instead of
 * growing in memory, so that is the cap; an absent `content-length`
 * (chunked upload) is charged the same worst case.
 */
export const pushPermitsFor = (contentLength: number | undefined): number => {
  const mib = (bytes: number) => Math.ceil(bytes / (1024 * 1024));
  // What a push can hold at once, in MiB — never its body. An unknown
  // length is treated as spilled. Memory safety beats concurrency: on a
  // 64 MiB budget that admits one large push per isolate alongside small ones.
  // Streaming (DESIGN §22.6–7): the feeder retains RETAIN_BYTES behind the
  // pump and buffers BACKPRESSURE_BYTES ahead of it, plus one staging batch.
  const spilled = mib(RETAIN_BYTES + BACKPRESSURE_BYTES + STAGE_BATCH_BYTES);
  // In memory the caches cannot outgrow what the (small) body can inflate
  // to, so charge the body twice (compressed + inflated) plus one for the
  // batch, rather than the caches' ceilings.
  const permits =
    contentLength === undefined || !Number.isFinite(contentLength) || contentLength > MAX_PACK_BYTES
      ? spilled
      : mib(Math.max(contentLength, 0)) * 2 + 1;
  return Math.max(1, Math.min(PUSH_MEMORY_BUDGET_MB, permits));
};

/**
 * A failure's own words for a log line: the tagged errors carry a `reason`
 * that `String(error)` drops (logs read "BlobStoreError" and nothing else).
 */
const describeError = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const tagged = error as {
      readonly _tag?: unknown;
      readonly reason?: unknown;
      readonly message?: unknown;
    };
    const tag = typeof tagged._tag === "string" ? tagged._tag : "Error";
    if (typeof tagged.reason === "string" && tagged.reason !== "")
      return `${tag}: ${tagged.reason}`;
    if (typeof tagged.message === "string" && tagged.message !== "")
      return `${tag}: ${tagged.message}`;
  }
  return String(error);
};
const describeCause = (cause: Cause.Cause<unknown>): string =>
  cause.pipe(Cause.squash, describeError);

/** The config keys {@link RepoMetaData} is built from. */
const META_CONFIG_KEYS = [
  "repo_id",
  "owner",
  "name",
  "default_branch",
  "description",
  "read_only",
  "public",
  "fork_of",
  "status",
  "created_at",
  "last_push",
];

/** How long crashed push staging survives before the GC alarm reaps it. */
export const STAGING_TTL_MS = 24 * 60 * 60 * 1000;

/** Minimum gap between head-snapshot writes: R2 allows ~1 write/s per key (DESIGN §22.17). */
export const HEAD_SNAPSHOT_SPACING_MS = 1_050;

/**
 * Clone-bundle re-cut policy (DESIGN §22.17). A cut walks the whole
 * repository and streams every object to the blob store, so it is not run
 * per push: clones are served from the last bundle plus an increment
 * (DESIGN §22.18) and the bundle is re-cut only once enough has arrived
 * since — at least {@link BUNDLE_MIN_NEW_OBJECTS} objects or
 * {@link BUNDLE_MIN_NEW_FRACTION} of the bundle — no sooner than
 * {@link BUNDLE_MIN_INTERVAL_MS} after the previous cut, and
 * {@link BUNDLE_SETTLE_MS} after the push that triggered it.
 */
export const BUNDLE_MIN_NEW_OBJECTS = 2_000;
export const BUNDLE_MIN_NEW_FRACTION = 0.1;
export const BUNDLE_MIN_INTERVAL_MS = 10 * 60 * 1000;
export const BUNDLE_SETTLE_MS = 30 * 1000;
/** The first bundle of a repository is cut sooner: nothing serves clones from R2 until it exists. */
export const BUNDLE_FIRST_SETTLE_MS = 5 * 1000;
/** A superseded bundle is deleted this long after the cut that replaced it (in-flight clones finish). */
export const BUNDLE_GRACE_MS = 60 * 60 * 1000;

/** The realm sent on wire 401s. */
export const WWW_AUTHENTICATE = 'Basic realm="git-service"' as const;

/**
 * Worker↔DO headers for the clone-bundle splice (DESIGN.md §11): the DO
 * answers an eligible clone with these *instead of* the pack, and the
 * Worker streams the named R2 object to the client. Only
 * {@link BUNDLE_HASH_HEADER} is kept on the client-visible response, as
 * observable proof the fast path served the clone.
 */
export const BUNDLE_KEY_HEADER = "x-git-bundle-key" as const;
export const BUNDLE_HASH_HEADER = "x-git-bundle" as const;
export const BUNDLE_COUNT_HEADER = "x-git-bundle-count" as const;
export const BUNDLE_SIDEBAND_HEADER = "x-git-bundle-sideband" as const;
/**
 * Bundle + increment (DESIGN §22.18): set when the DO's answer is the
 * bundle named by {@link BUNDLE_KEY_HEADER} PLUS this many non-delta
 * entries in the response body (entries only: no pack header, no trailer).
 * The Worker streams one pack from both under a rewritten header and a
 * fresh trailer; {@link BUNDLE_SIZE_HEADER} is the bundle's byte length.
 */
export const BUNDLE_SPLICE_HEADER = "x-git-bundle-splice" as const;
export const BUNDLE_SIZE_HEADER = "x-git-bundle-size" as const;

// ─────────────────────────────────────────────────────────────────────────────
// Errors
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A push pack failed to ingest (malformed, oversize, checksum mismatch,
 * missing thin base, delta error). Reported in-band as `unpack <reason>` +
 * per-ref `ng` — never as an HTTP error.
 */
export class PackIngestError extends Schema.TaggedError<PackIngestError>()("PackIngestError", {
  reason: Schema.String,
}) {}

/**
 * A syntactically valid request that the v0 grammar does not allow
 * (missing wants, malformed command lines, unsupported deepen flavors).
 * Answered with an `ERR` pkt.
 */
export class WireProtocolError extends Schema.TaggedError<WireProtocolError>()(
  "WireProtocolError",
  { reason: Schema.String },
) {}

// ─────────────────────────────────────────────────────────────────────────────
// RPC data shapes (plain serializable data — no Schema classes over RPC)
// ─────────────────────────────────────────────────────────────────────────────

/** Repo metadata as stored in the `config` table. */
export interface RepoMetaData {
  readonly repoId: string;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  readonly description: string | null;
  readonly readOnly: boolean;
  /** Anyone can read/clone without a token (GitHub public-repo model). */
  readonly public: boolean;
  readonly forkOf: string | null;
  readonly status: RepoStatus;
  readonly createdAt: number;
  /** Object storage breakdown (DESIGN.md §12.1). */
  readonly objects: ObjectStatsData;
  /** Server-side timing of the last push (DESIGN.md §19 phase 0). */
  readonly lastPush: PushStatsData | null;
}

/** `beginPush` input: the parsed ref commands (DESIGN §22.10). */
export interface BeginPushInput {
  readonly commands: ReadonlyArray<RefCommand>;
}
/** `beginPush` outcome. `denied` is reported per ref (`ng <ref> <reason>`). */
export type BeginPushResult =
  | { readonly _tag: "ok"; readonly pushId: string }
  | { readonly _tag: "denied"; readonly reason: string };
/** One ref's outcome in a push report. */
export interface PushRefResult {
  readonly ref: string;
  readonly ok: boolean;
  readonly reason?: string | undefined;
}
/** `commitPush` input: what the Worker-side ingest learned (DESIGN §22.10). */
export interface CommitPushInput {
  readonly pushId: string;
  readonly commands: ReadonlyArray<RefCommand>;
  readonly atomic: boolean;
  readonly commits: ReadonlyArray<StagedCommitInfo>;
  readonly referenced: ReadonlyArray<Oid>;
  readonly referencedParents: ReadonlyArray<Oid>;
  /** Rows staged as references into the wire pack (it must then outlive the push). */
  readonly promoted: number;
  readonly stats: {
    readonly objects: number;
    readonly bytes: number;
    readonly ingestMs: number;
    readonly stageMs: number;
    readonly phases: Record<string, number> | undefined;
  };
}
/** `commitPush` outcome: the `unpack` line and per-ref results. */
export interface CommitPushResult {
  readonly unpack: string;
  readonly results: ReadonlyArray<PushRefResult>;
}

/** Server-side push timing — see the REST `PushStats` schema. */
export interface PushStatsData {
  readonly objects: number;
  readonly bytes: number;
  readonly ingestMs: number;
  readonly stageMs: number;
  readonly connectivityMs: number;
  readonly finalizeMs: number;
  readonly totalMs: number;
  /** Ingest split by phase (ms) — see the REST `PushStats.phases` caveat. */
  readonly phases?: Record<string, number> | undefined;
}

/** Where a repo's objects live — see the REST `ObjectStats` schema. */
export interface ObjectStatsData {
  /** Blobs still in SQLite rows, awaiting compaction into an R2 pack. */
  readonly loose: number;
  /** Commits, trees and tags: always SQLite rows (never packed). */
  readonly resident: number;
  /** Blobs in R2 packs. */
  readonly packed: number;
  readonly r2: number;
  readonly bytes: number;
}

/** `startGc` input (DESIGN §22.22). */
export interface StartGcInput {
  /**
   * How long an object must have been unreachable before it is deleted
   * (default {@link GC_DEFAULT_GRACE_MS}). A run deletes only objects an
   * earlier run already found unreachable at least this long ago; with 0
   * it deletes everything unreachable now.
   */
  readonly graceMs?: number | undefined;
}

/** A garbage-collection run in progress. */
export interface GcRunData {
  readonly runId: string;
  readonly reason: string;
  readonly phase: string;
  readonly startedAt: number;
  readonly graceMs: number;
  readonly stats: GcStats;
}

/** Where a repository's garbage collection stands (`readGcStatus`, `startGc`). */
export interface GcStatusData {
  readonly running: GcRunData | null;
  readonly last: GcRunSummary | null;
  /** A run `startGc` asked for that has not started yet. */
  readonly next: { readonly at: number; readonly graceMs: number; readonly reason: string } | null;
  /** R2 bytes freed but not yet deleted (in-flight reads, or the repository has forks). */
  readonly pendingDelete: { readonly keys: number; readonly bytes: number };
  /** The last time queued R2 keys were deleted, and how many. */
  readonly lastFlush: { readonly at: number; readonly keys: number; readonly bytes: number } | null;
}

/** Patch accepted by {@link GitRepoShape.updateRepoMeta}. */
export interface RepoMetaPatch {
  readonly description?: string | null | undefined;
  /** Must resolve to an existing branch. */
  readonly defaultBranch?: string | undefined;
  readonly readOnly?: boolean | undefined;
  /** Anyone can read/clone without a token when `true`. */
  readonly public?: boolean | undefined;
}

/** One ref (peeled target present for annotated tags). */
export interface RefData {
  readonly name: string;
  readonly oid: string;
  readonly peeled?: string | undefined;
}

/** Result of {@link GitRepoShape.listRefs}. */
export interface RefsPage {
  /** The default branch's full ref name, `null` on an unborn repo. */
  readonly head: string | null;
  readonly refs: ReadonlyArray<RefData>;
}

/** Input of {@link GitRepoShape.initRepo} (also fork/import bootstrap). */
export interface InitRepoInput {
  readonly repoId: string;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  readonly description: string | null;
  readonly readOnly: boolean;
  /** Anyone can read/clone without a token when `true`. */
  readonly public: boolean;
  readonly forkOf: string | null;
}

/** Result of init/fork/import bootstrap: the meta + a bootstrap token. */
export interface InitRepoResult {
  readonly meta: RepoMetaData;
}

/** Input of {@link GitRepoShape.updateRef}. */
export interface UpdateRefInput {
  readonly name: string;
  readonly newOid: string;
  /**
   * CAS token: `string` = must currently equal; `null` = must not exist;
   * absent = unconditional.
   */
  readonly expectedOid?: string | null | undefined;
}

/** Input of {@link GitRepoShape.removeRef}. */
export interface RemoveRefInput {
  readonly name: string;
  readonly expectedOid?: string | undefined;
}

/** Input of {@link GitRepoShape.readObject}. */
export interface ReadObjectInput {
  readonly oid: string;
  /** When set, a different actual type fails with `WrongObjectType`. */
  readonly expect?: ObjectTypeName | undefined;
}

/** A fully-read object (content inflated, ≤ 64 MiB by the ingest cap). */
export interface ObjectData {
  readonly oid: string;
  readonly type: ObjectTypeName;
  readonly size: number;
  readonly content: Uint8Array;
}

/** One commit for the REST read surface. */
export interface CommitData {
  readonly oid: string;
  readonly tree: string;
  readonly parents: ReadonlyArray<string>;
  readonly author: SignatureData;
  readonly committer: SignatureData;
  readonly message: string;
}

/** An author/committer signature. */
export interface SignatureData {
  readonly name: string;
  readonly email: string;
  readonly date: number;
  readonly tz: string;
}

/** Input of {@link GitRepoShape.readCommitLog}. */
export interface CommitLogInput {
  /** Refname or 40-hex oid; default = HEAD (the default branch). */
  readonly ref?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

/** One page of {@link GitRepoShape.readCommitLog}. */
export interface CommitLogPage {
  readonly items: ReadonlyArray<CommitData>;
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

// `DiffEntryData` (one changed file) is defined next to the pure walk in
// `Protocol/TreeDiff.ts`; re-exported here with the other RPC data shapes.
export type { DiffEntryData } from "./Protocol/TreeDiff.ts";

/** Result of {@link GitRepoShape.readCommitDiff}. */
export interface CommitDiffData {
  readonly oid: string;
  readonly parent: string | null;
  readonly files: ReadonlyArray<DiffEntryData>;
  readonly truncated: boolean;
}

/** Input of {@link GitRepoShape.compareCommits}. */
export interface CompareInput {
  /** Refname or 40-hex oid. */
  readonly base: string;
  readonly head: string;
}

/** Result of {@link GitRepoShape.compareCommits}. */
export interface CompareData {
  readonly base: string;
  readonly head: string;
  readonly mergeBase: string;
  readonly aheadBy: number;
  readonly behindBy: number;
  readonly commits: ReadonlyArray<CommitData>;
  readonly commitsTruncated: boolean;
  readonly files: ReadonlyArray<DiffEntryData>;
  readonly filesTruncated: boolean;
}

/** Input of {@link GitRepoShape.readFileAtPath}. */
export interface ReadFileInput {
  /** Refname or 40-hex oid; default = HEAD. */
  readonly ref?: string | undefined;
  /** Slash-separated path inside the tree. */
  readonly path: string;
}

/** A file read via tree walk. */
export interface FileData {
  readonly oid: string;
  /** Octal mode string, e.g. `100644`. */
  readonly mode: string;
  readonly size: number;
  readonly content: Uint8Array;
}

/** One pull-request row (see the REST `Pull` schema). */
export interface PullData {
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  /** Full base ref name, e.g. `refs/heads/main`. */
  readonly baseRef: string;
  /** Full head ref name, e.g. `refs/heads/feature`. */
  readonly headRef: string;
  readonly state: "open" | "closed" | "merged";
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly mergedAt: number | null;
  /** FF: the head tip; the merge commit otherwise. Set iff state=merged. */
  readonly mergeCommit: string | null;
}

/** Detail = row + live compare fields (`null` = uncomputable, see REST docs). */
export interface PullDetailData extends PullData {
  readonly baseOid: string | null;
  readonly headOid: string | null;
  readonly mergeBase: string | null;
  readonly aheadBy: number | null;
  readonly behindBy: number | null;
  readonly mergeable: boolean | null;
  readonly mergeableReason: "ff" | "merge-commit" | "conflict" | "up-to-date" | "unknown" | null;
}

/** Input of {@link GitRepoShape.createPull}. */
export interface CreatePullInput {
  readonly title: string;
  readonly body?: string | undefined;
  /** Short or full branch name; normalized to `refs/heads/…` here. */
  readonly base: string;
  readonly head: string;
}

/** Input of {@link GitRepoShape.listPulls}. */
export interface ListPullsInput {
  readonly state?: "open" | "closed" | "merged" | "all" | undefined;
  /** Last-seen PR number as a string (keyset pagination, newest first). */
  readonly cursor?: string | undefined;
  /** Default 20, max 100. */
  readonly limit?: number | undefined;
}

/** One page of {@link GitRepoShape.listPulls}. */
export interface PullsPage {
  readonly items: ReadonlyArray<PullData>;
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

/** Input of {@link GitRepoShape.updatePull}. */
export interface UpdatePullInput {
  readonly number: number;
  readonly title?: string | undefined;
  /** `null` clears the body. */
  readonly body?: string | null | undefined;
  readonly state?: "open" | "closed" | undefined;
}

/** Input of {@link GitRepoShape.mergePull}. */
export interface MergePullInput {
  readonly number: number;
  /** Merge-commit message; ignored on fast-forward. */
  readonly message?: string | undefined;
  /** Race guard: fail RefConflict when the head tip moved since inspection. */
  readonly expectedHeadOid?: string | undefined;
  /** Race guard for application inspection of the base branch. */
  readonly expectedBaseOid?: string | undefined;
}

/** Result of {@link GitRepoShape.mergePull}. */
export interface MergePullResult {
  readonly method: "ff" | "merge-commit";
  /** The oid the base ref now points at. */
  readonly oid: string;
  readonly pull: PullData;
}

/** Input of {@link GitRepoShape.startImport}. */
export interface StartImportInput extends InitRepoInput {
  readonly source: ImportSource;
}

/** Input of {@link GitRepoShape.startFork}. */
export interface StartForkInput extends InitRepoInput {
  readonly parentRepoId: string;
}

/** The common auth+repo error union of most RPC methods. */
export type RepoAuthError = RepoNotFound | StoreError;

/**
 * The Repo DO's typed RPC surface. All methods are `RuntimeContext`-colored
 * (callable only through a stub / inside the deployed Worker). Note: no
 * method may be named `delete` (Cloudflare stub proxy reserves it).
 */
export interface GitRepoShape {
  /** Seeds config (repo create). */
  readonly initRepo: (
    input: InitRepoInput,
  ) => Effect.Effect<InitRepoResult, StoreError, RuntimeContext>;
  /** Seeds config with `status: importing`, arms the import alarm job. */
  readonly startImport: (
    input: StartImportInput,
  ) => Effect.Effect<InitRepoResult, StoreError, RuntimeContext>;
  /** Seeds config with `status: forking`, arms the fork alarm job. */
  readonly startFork: (
    input: StartForkInput,
  ) => Effect.Effect<InitRepoResult, StoreError, RuntimeContext>;
  /** Flips `status: deleting` and arms the purge alarm job. */
  /**
   * Arms a compaction run now (admin): loose object bytes are moved into an
   * immutable R2 pack by the alarm (DESIGN.md §12.1). Normally armed
   * automatically by the post-push size check.
   */
  readonly startCompact: () => Effect.Effect<void, RepoAuthError, RuntimeContext>;
  /**
   * Starts a garbage-collection run now (DESIGN §22.22), unless one is
   * running; answers where GC stands. The run proceeds in the alarm.
   */
  readonly startGc: (
    input?: StartGcInput,
  ) => Effect.Effect<GcStatusData, RepoAuthError, RuntimeContext>;
  /** Where garbage collection stands: the run in progress, the last one, the next. */
  readonly readGcStatus: () => Effect.Effect<GcStatusData, RepoAuthError, RuntimeContext>;
  readonly startPurge: () => Effect.Effect<void, RepoAuthError, RuntimeContext>;
  readonly getRepoMeta: () => Effect.Effect<RepoMetaData, RepoAuthError, RuntimeContext>;
  /**
   * Stored zdata of row-resident objects, for the Worker-side bundle
   * builder (DESIGN §22.19): per requested oid, `u32 length` then the bytes,
   * or `0xffffffff` when the object is not a row.
   */
  readonly readRowZData: (
    oids: ReadonlyArray<string>,
  ) => Effect.Effect<Uint8Array, StoreError, RuntimeContext>;
  /**
   * Repo metadata for the Worker's own bookkeeping and the wire path: the
   * config row only, `objects` reads as zeros. `getRepoMeta` adds the
   * objects aggregate, a scan of the whole objects table — a REST detail
   * cost that must never sit on the push path (on a 26k-object repository
   * it was 31 ms of the DO's CPU per push, a quarter of its thread at 8
   * pushes/s, before any other work; DESIGN §22 measured ~1.5 s on a
   * larger one).
   */
  readonly readMeta: () => Effect.Effect<RepoMetaData, RepoNotFound | StoreError, RuntimeContext>;
  readonly updateRepoMeta: (
    patch: RepoMetaPatch,
  ) => Effect.Effect<RepoMetaData, RepoAuthError | RefNotFound, RuntimeContext>;
  readonly listRefs: (prefix?: string) => Effect.Effect<RefsPage, RepoAuthError, RuntimeContext>;
  readonly getRef: (
    name: string,
  ) => Effect.Effect<RefData, RepoAuthError | RefNotFound, RuntimeContext>;
  readonly updateRef: (
    input: UpdateRefInput,
  ) => Effect.Effect<
    RefData,
    RepoAuthError | RefConflict | ObjectNotFound | ReadOnlyRepo,
    RuntimeContext
  >;
  readonly removeRef: (
    input: RemoveRefInput,
  ) => Effect.Effect<
    void,
    RepoAuthError | RefNotFound | RefConflict | ReadOnlyRepo,
    RuntimeContext
  >;
  readonly readObject: (
    input: ReadObjectInput,
  ) => Effect.Effect<ObjectData, RepoAuthError | ObjectNotFound | WrongObjectType, RuntimeContext>;
  readonly readCommitLog: (
    input: CommitLogInput,
  ) => Effect.Effect<CommitLogPage, RepoAuthError | RefNotFound, RuntimeContext>;
  /**
   * The changed-file list of a commit vs its FIRST parent (empty tree for
   * a root commit) — see the REST `diff` endpoint.
   */
  readonly readCommitDiff: (input: {
    readonly oid: string;
  }) => Effect.Effect<
    CommitDiffData,
    RepoAuthError | ObjectNotFound | WrongObjectType,
    RuntimeContext
  >;
  /**
   * Three-dot comparison of two revisions: merge base, ahead/behind
   * counts, head-side commits, and the mergeBase..head file diff — see
   * the REST `compare` endpoint.
   */
  readonly compareCommits: (
    input: CompareInput,
  ) => Effect.Effect<
    CompareData,
    RepoAuthError | RefNotFound | ObjectNotFound | WrongObjectType | NoMergeBase,
    RuntimeContext
  >;
  readonly readFileAtPath: (
    input: ReadFileInput,
  ) => Effect.Effect<FileData, RepoAuthError | RefNotFound | ObjectNotFound, RuntimeContext>;
  /** Opens a pull request (same-repo branches, `write` scope). */
  readonly createPull: (
    input: CreatePullInput,
  ) => Effect.Effect<
    PullData,
    RepoAuthError | BranchMissing | PullExists | ValidationError,
    RuntimeContext
  >;
  /** Lists PRs newest-first with keyset pagination (`read` scope). */
  readonly listPulls: (
    input: ListPullsInput,
  ) => Effect.Effect<PullsPage, RepoAuthError, RuntimeContext>;
  /** Reads one PR with live compare fields recomputed from current tips. */
  readonly getPull: (
    number: number,
  ) => Effect.Effect<PullDetailData, RepoAuthError | PullNotFound, RuntimeContext>;
  /** Patches title/body, or closes/reopens via `state` (`write` scope). */
  readonly updatePull: (
    input: UpdatePullInput,
  ) => Effect.Effect<PullData, RepoAuthError | PullNotFound | PullStateConflict, RuntimeContext>;
  /**
   * Merges an open PR: fast-forward when possible, else a two-parent merge
   * commit iff the three-way tree merge is trivial (no path changed on both
   * sides vs the merge base). Conflicts are a typed 409 — the server never
   * writes conflict markers.
   */
  readonly mergePull: (
    input: MergePullInput,
  ) => Effect.Effect<
    MergePullResult,
    | RepoAuthError
    | PullNotFound
    | PullStateConflict
    | BranchMissing
    | NothingToMerge
    | MergeConflict
    | RefConflict
    | ReadOnlyRepo,
    RuntimeContext
  >;
  /**
   * Streams a row snapshot for a fork (DESIGN.md §2.3 Fork). Internal —
   * called only by a sibling Repo DO's fork alarm job; never routed from
   * the Worker.
   */
  readonly snapshotRows: () => Stream.Stream<SnapshotChunk, StoreError>;
  /**
   * Push, phase 1 (DESIGN §22.10): authorize the parsed commands and open
   * a staging push. The Worker then streams the pack through the hasher
   * fan-out and the spill, staging rows with `stagePush`.
   */
  readonly beginPush: (
    input: BeginPushInput,
  ) => Effect.Effect<BeginPushResult, RepoNotFound | StoreError, RuntimeContext>;
  /** Push, phase 2: stage one batch of rows (see `PushWire.ts`). */
  readonly stagePush: (
    pushId: string,
    batch: Uint8Array,
  ) => Effect.Effect<void, RepoNotFound | StoreError, RuntimeContext>;
  /** Abort uncommitted staging; false means committed data must be retained. */
  readonly abortPush: (
    pushId: string,
    packIds?: ReadonlyArray<string>,
  ) => Effect.Effect<boolean, RepoNotFound | StoreError, RuntimeContext>;
  /** Validate connectivity without moving refs. Commit repeats this check. */
  readonly validatePush: (
    input: CommitPushInput,
  ) => Effect.Effect<void, RepoNotFound | StoreError, RuntimeContext>;
  /** Read from this push's staging area and the live store only. */
  readonly readPreparedObject: (
    pushId: string,
    oid: Oid,
    maxBytes: number,
  ) => Effect.Effect<
    { readonly type: ObjectType; readonly content: Uint8Array } | undefined,
    RepoNotFound | StoreError,
    RuntimeContext
  >;
  /** A live object for thin-delta base resolution, or `undefined`. */
  readonly readPushBase: (
    oid: Oid,
  ) => Effect.Effect<
    { readonly type: ObjectType; readonly content: Uint8Array } | undefined,
    RepoNotFound | StoreError,
    RuntimeContext
  >;
  /**
   * Push, phase 3: connectivity over the staged rows, the commit-graph
   * rows, the transactional ref CAS, and post-commit bookkeeping.
   */
  readonly commitPush: (
    input: CommitPushInput,
  ) => Effect.Effect<CommitPushResult, RepoNotFound | StoreError, RuntimeContext>;
  /** The git wire protocol (info/refs, upload-pack). */
  readonly fetch: HttpEffect<Cloudflare.DurableObjectState | RuntimeContext>;
  /** Alarm job dispatcher (import / fork / purge / gc). */
  readonly alarm: (
    info?: Cloudflare.AlarmInvocationInfo,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Protocol choreography — pure helpers (exported for tests / future split)
// ─────────────────────────────────────────────────────────────────────────────

/** Upload-pack capability list (DESIGN.md §4). */
export const uploadCapabilities = (defaultBranch: string): string =>
  `multi_ack_detailed no-done side-band-64k shallow ofs-delta agent=${GIT_AGENT} symref=HEAD:refs/heads/${defaultBranch} object-format=sha1`;

/** Receive-pack capability list (DESIGN.md §4). */
export const receiveCapabilities = (): string =>
  `report-status report-status-v2 delete-refs side-band-64k atomic ofs-delta object-format=sha1 agent=${GIT_AGENT}`;

/** The two smart-HTTP services. */
export type GitService = "git-upload-pack" | "git-receive-pack";

/**
 * Builds the v0 `info/refs` advertisement (with `# service=` prelude):
 * HEAD first with the capability line, refs sorted, annotated tags peeled
 * (`^{}` lines), zero-id `capabilities^{}` on an empty repo.
 */
export const buildAdvertisement = (options: {
  readonly service: GitService;
  readonly defaultBranch: string;
  /** Sorted by name; peeled targets included for annotated tags. */
  readonly refs: ReadonlyArray<RefData>;
}): Uint8Array => {
  const caps =
    options.service === "git-upload-pack"
      ? uploadCapabilities(options.defaultBranch)
      : receiveCapabilities();
  const parts: Array<Uint8Array> = [pktText(`# service=${options.service}`), flushPkt];
  const lines: Array<string> = [];
  const headRef = options.refs.find((ref) => ref.name === `refs/heads/${options.defaultBranch}`);
  if (options.service === "git-upload-pack" && headRef !== undefined) {
    lines.push(`${headRef.oid} HEAD`);
  }
  for (const ref of options.refs) {
    lines.push(`${ref.oid} ${ref.name}`);
    if (ref.peeled !== undefined) {
      lines.push(`${ref.peeled} ${ref.name}^{}`);
    }
  }
  if (lines.length === 0) {
    parts.push(pktText(`${ZERO_OID} capabilities^{}\0${caps}`));
  } else {
    lines.forEach((line, index) => {
      parts.push(index === 0 ? pktText(`${line}\0${caps}`) : pktText(line));
    });
  }
  parts.push(flushPkt);
  return concatBytes(parts);
};

/** A parsed v0 upload-pack request. */
export interface UploadPackRequest {
  readonly wants: ReadonlyArray<Oid>;
  readonly haves: ReadonlyArray<Oid>;
  readonly done: boolean;
  readonly depth: number | undefined;
  readonly clientShallow: ReadonlyArray<Oid>;
  readonly capabilities: ReadonlySet<string>;
}

/**
 * Parses a v0 upload-pack POST body (already gunzipped) into wants /
 * shallow / deepen / haves / done. Rejects `deepen-since` / `deepen-not` /
 * `filter` (not advertised) with {@link WireProtocolError}.
 */
export const parseUploadPackRequest = (
  pkts: ReadonlyArray<PktLine>,
): Effect.Effect<UploadPackRequest, WireProtocolError> =>
  Effect.suspend(() => {
    const wants: Array<Oid> = [];
    const haves: Array<Oid> = [];
    const clientShallow: Array<Oid> = [];
    let done = false;
    let depth: number | undefined;
    let capabilities: ReadonlySet<string> = new Set();

    for (const pkt of pkts) {
      if (pkt._tag !== "data") continue;
      const text = pktPayloadText(pkt.payload);
      if (text === "done") {
        done = true;
        continue;
      }
      if (text.startsWith("want ")) {
        let rest = text.slice(5);
        if (wants.length === 0) {
          const space = rest.indexOf(" ");
          if (space !== -1) {
            capabilities = new Set(
              rest
                .slice(space + 1)
                .split(" ")
                .filter(Boolean),
            );
            rest = rest.slice(0, space);
          }
        }
        if (!isOid(rest)) {
          return Effect.fail(WireProtocolError.make({ reason: `malformed want line: ${text}` }));
        }
        wants.push(rest);
        continue;
      }
      if (text.startsWith("have ")) {
        const oid = text.slice(5, 45);
        if (isOid(oid)) haves.push(oid);
        continue;
      }
      if (text.startsWith("shallow ")) {
        const oid = text.slice(8);
        if (!isOid(oid)) {
          return Effect.fail(
            WireProtocolError.make({
              reason: `malformed shallow line: ${text}`,
            }),
          );
        }
        clientShallow.push(oid);
        continue;
      }
      if (text.startsWith("deepen ")) {
        const n = Number.parseInt(text.slice(7), 10);
        if (!Number.isInteger(n) || n <= 0) {
          return Effect.fail(WireProtocolError.make({ reason: `malformed deepen line: ${text}` }));
        }
        depth = n;
        continue;
      }
      if (text.startsWith("deepen-since ") || text.startsWith("deepen-not ")) {
        return Effect.fail(
          WireProtocolError.make({
            reason: `${text.split(" ")[0]} is not supported`,
          }),
        );
      }
      if (text.startsWith("filter ")) {
        return Effect.fail(WireProtocolError.make({ reason: "filter is not supported" }));
      }
      // ignore unknown lines defensively
    }
    if (wants.length === 0) {
      return Effect.fail(WireProtocolError.make({ reason: "upload-pack request has no wants" }));
    }
    return Effect.succeed({
      wants,
      haves,
      done,
      depth,
      clientShallow,
      capabilities,
    });
  });

/** One receive-pack command (`<old> <new> <refname>`). */
export interface RefCommand {
  readonly oldOid: Oid;
  readonly newOid: Oid;
  readonly ref: string;
}

/** A parsed v0 receive-pack request head. */
export interface ReceivePackRequest {
  readonly commands: ReadonlyArray<RefCommand>;
  readonly capabilities: ReadonlySet<string>;
  /** Byte offset of the pack within the body (== length when no pack). */
  readonly packStart: number;
  /** True for git's bare-flush `http.postBuffer` probe. */
  readonly probe: boolean;
}

const REF_NAME_REGEX = /^refs\/[^\s~^:?*[\\]+$/;

/**
 * Parses a v0 receive-pack POST body (already gunzipped): command
 * pkt-lines (first carries `\0caps`) up to the flush, leaving the raw pack
 * bytes at `packStart`. Detects the empty-flush probe (DESIGN.md §2.3
 * Push step 2).
 */
export const parseReceivePackRequest = (
  body: Uint8Array,
): Effect.Effect<ReceivePackRequest, WireProtocolError> =>
  Effect.suspend(() => {
    const commands: Array<RefCommand> = [];
    let capabilities: ReadonlySet<string> = new Set();
    let pos = 0;
    let first = true;

    for (;;) {
      if (pos >= body.length) {
        // Body ended without a flush: only legal as the bare probe of an
        // entirely empty body.
        if (commands.length === 0 && pos === 0) {
          return Effect.succeed({
            commands: [],
            capabilities,
            packStart: body.length,
            probe: true,
          });
        }
        return Effect.fail(
          WireProtocolError.make({
            reason: "receive-pack request ended before flush",
          }),
        );
      }
      const r = readPktLineAt(body, pos);
      if (r._tag === "incomplete" || r._tag === "invalid") {
        return Effect.fail(
          WireProtocolError.make({
            reason: r._tag === "invalid" ? r.reason : "truncated receive-pack request",
          }),
        );
      }
      pos = r.next;
      if (r.pkt._tag === "flush") {
        return Effect.succeed({
          commands,
          capabilities,
          packStart: pos,
          probe: commands.length === 0 && pos >= body.length,
        });
      }
      if (r.pkt._tag !== "data") continue;
      let text = pktPayloadText(r.pkt.payload);
      if (first) {
        const nul = text.indexOf("\0");
        if (nul !== -1) {
          capabilities = new Set(
            text
              .slice(nul + 1)
              .split(" ")
              .filter(Boolean),
          );
          text = text.slice(0, nul);
        }
        first = false;
      }
      const oldOid = text.slice(0, 40);
      const newOid = text.slice(41, 81);
      const ref = text.slice(82);
      if (
        !isOid(oldOid) ||
        !isOid(newOid) ||
        text[40] !== " " ||
        text[81] !== " " ||
        !REF_NAME_REGEX.test(ref)
      ) {
        return Effect.fail(WireProtocolError.make({ reason: `malformed command line: ${text}` }));
      }
      commands.push({ oldOid, newOid, ref });
    }
  });

/** The 12-byte pack header: `PACK`, version 2, entry count. */
export const packHeader = (count: number): Uint8Array => {
  const out = new Uint8Array(12);
  out.set(utf8Encode("PACK"), 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, 2);
  view.setUint32(8, count);
  return out;
};

/**
 * The §3.5 no-delta pack emitter: header + per-entry
 * `varint(type,size) + stored zdata` (verbatim — zero compression CPU) +
 * incremental SHA-1 trailer. Constant memory; the manifest is already
 * materialized so the count is known upfront.
 */
export const packStream = (
  entries: ReadonlyArray<ManifestEntry>,
  objects: ObjectSource,
): Stream.Stream<Uint8Array, StoreError> =>
  Stream.suspend(() => {
    const sha = makeSha1();
    const tap = (bytes: Uint8Array): Uint8Array => {
      sha.update(bytes);
      return bytes;
    };
    const header = Stream.sync(() => tap(packHeader(entries.length)));
    const body = packEntryStream(entries, objects).pipe(Stream.map(tap));
    const trailer = Stream.sync(() => sha.digest());
    return header.pipe(Stream.concat(body), Stream.concat(trailer));
  });

/**
 * The entry stream alone — no header, no trailer. Because entries are
 * stored non-delta (`varint(type,size) + zdata`), entry streams from
 * different sources concatenate into one valid pack under a rewritten
 * header and a fresh trailer. That is what lets a clone be served as
 * "bundle bytes + a small delta" (DESIGN.md §21.2), and it is the same
 * property geometric pack merging relies on.
 */
export const packEntryStream = (
  entries: ReadonlyArray<ManifestEntry>,
  objects: ObjectSource,
): Stream.Stream<Uint8Array, StoreError> =>
  objects.packEntries !== undefined
    ? objects.packEntries(entries)
    : Stream.fromIterable(entries).pipe(
        Stream.flatMap((entry) =>
          Stream.sync(() => encodeTypeSize(entry.type, entry.size)).pipe(
            Stream.concat(objects.readZData(entry.oid)),
          ),
        ),
      );

// ─────────────────────────────────────────────────────────────────────────────
// Pack ingest (DESIGN.md §3.6) — buffered v1, RandomAccess seam is the buffer
// ─────────────────────────────────────────────────────────────────────────────

/** A commit staged by an ingest, with what the commit graph needs. */
export interface StagedCommitInfo {
  readonly oid: Oid;
  readonly tree: Oid;
  readonly parents: ReadonlyArray<Oid>;
  readonly commitTime: number;
}

/** The result of a successful pack ingest. */
export interface IngestResult {
  /** Objects in the pack (including already-existing re-pushed ones). */
  readonly objectCount: number;
  /** SQL staging time, when measured by the streaming ingest path. */
  readonly stageMs?: number | undefined;
  /** Per-phase CPU split of ingest (ms) — see `PackParser` `phases`. */
  readonly phases?: Record<string, number> | undefined;
  /** Objects staged as references into a promoted wire pack (DESIGN §22.5). */
  readonly promoted?: number | undefined;
  /** The completed spilled object's key, when the body spilled (DESIGN §22.10). */
  readonly parkedKey?: string | undefined;
  /** The resolved pack's key — delta-resolved blobs, promoted (DESIGN §22.13). */
  readonly resolvedKey?: string | undefined;
  /** The pack's trailer checksum (hex). */
  readonly packSha: string;
  /** Staged commits (commit-graph rows are inserted at finalize). */
  readonly commits: ReadonlyArray<StagedCommitInfo>;
  /** Oids referenced by staged trees/tags + commit trees (hard edges). */
  readonly referenced: ReadonlyArray<Oid>;
  /** Oids referenced as commit parents (soft under shallow import). */
  readonly referencedParents: ReadonlyArray<Oid>;
}

/** Returns to the event loop (a macrotask), so pending I/O completions run. */
const yieldToLoop: Effect.Effect<void> = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
);

/** A delta payload's declared result size (0 when the header is unreadable; `applyDelta` then fails). */
const deltaResultSize = (delta: Uint8Array): number => {
  try {
    return readDeltaHeader(delta).resultSize;
  } catch {
    return 0;
  }
};

/** Bounded LRU of inflated contents shared across delta resolution. */
const makeContentCache = (budget: number) => {
  const map = new Map<string, Uint8Array>();
  let total = 0;
  return {
    get: (key: string): Uint8Array | undefined => {
      const value = map.get(key);
      if (value !== undefined) {
        map.delete(key);
        map.set(key, value);
      }
      return value;
    },
    set: (key: string, value: Uint8Array): void => {
      if (value.byteLength > budget || map.has(key)) return;
      map.set(key, value);
      total += value.byteLength;
      for (const [k, v] of map) {
        if (total <= budget) break;
        map.delete(k);
        total -= v.byteLength;
      }
    },
  };
};

/** Delta-resolution content cache budget (DESIGN.md §3.6): 20 MiB. */
const CACHE_BUDGET = 20 * 1024 * 1024;
/** Maximum delta-chain depth tolerated (git's own default is 50). */
const MAX_DELTA_DEPTH = 64;

interface RawEntry {
  readonly offset: number;
  readonly kind: "object" | "ofs" | "ref";
  /** Real object type for `kind: "object"`. */
  readonly type: ObjectType | undefined;
  /** Header size (object size, or delta payload size for deltas). */
  readonly declaredSize: number;
  /** Where this entry's zlib stream starts. */
  readonly zstart: number;
  /** Exact compressed span length. */
  readonly zlen: number;
  readonly baseOffset: number | undefined;
  readonly baseOid: Oid | undefined;
  /** Filled once resolved. */
  oid: Oid | undefined;
  resolvedType: ObjectType | undefined;
}

/**
 * The store surface ingest needs (DESIGN §22.10): staging rows and thin
 * delta bases. The Repo DO satisfies it directly; the Worker satisfies it
 * over RPC so the pack never enters the Durable Object.
 */
export interface IngestStore {
  readonly insertStagedBatch: ObjectStore["insertStagedBatch"];
  /** Awaits staging that `insertStagedBatch` may have left in flight. */
  readonly settle?: Effect.Effect<void, StoreError> | undefined;
  /** A live base object for a thin delta, or `undefined` when absent. */
  readonly readBase: (
    oid: Oid,
  ) => Effect.Effect<
    { readonly type: ObjectType; readonly content: Uint8Array } | undefined,
    StoreError
  >;
}

/** An {@link IngestStore} over a full {@link ObjectStore}. */
export const ingestStoreOf = (store: ObjectStore): IngestStore => ({
  insertStagedBatch: store.insertStagedBatch,
  readBase: (oid) =>
    store
      .getMeta(oid)
      .pipe(
        Effect.flatMap((meta) =>
          meta === undefined
            ? Effect.undefined
            : store.readContent(oid).pipe(Effect.map((content) => ({ type: meta.type, content }))),
        ),
      ),
});

/** Options of {@link ingestPack}. */
export interface IngestOptions {
  readonly store: IngestStore;
  readonly pushId: string;
  /**
   * When the wire body was spilled to blob storage, stage non-delta blobs
   * as references into it (DESIGN §22.5): `packId` is the wire pack's id,
   * `base` the pack's byte offset within the spilled object (the request's
   * pkt-line commands precede it).
   */
  readonly promote?:
    | (() => { readonly packId: string; readonly base: number } | undefined)
    | undefined;
  /**
   * When set, entries are inflated and hashed by the hasher service one
   * spilled part at a time (DESIGN §22.7) instead of by the in-process
   * parser; the DO only pumps bytes and stages rows.
   */
  readonly hasher?: HasherShape | undefined;
  /** Bytes per hasher part (tests shrink it). @default HASH_PART_BYTES */
  readonly partBytes?: number | undefined;
  /**
   * The streaming spill (DESIGN §22.10): the pump reads the whole request
   * BODY in uniform parts, each hasher writes its part to blob storage,
   * and the completed object is the promotion target (`packId`) and the
   * source's fallback reader. Bodies that end within `threshold` bytes
   * stay in memory and nothing is written.
   */
  readonly spill?:
    | {
        readonly body: RandomAccess;
        readonly feeder: StreamingFeeder;
        readonly packStart: number;
        readonly blobs: BlobStoreShape;
        readonly key: string;
        readonly packId: string;
        readonly repoId: string;
        readonly threshold: number;
      }
    | undefined;
  /**
   * Shallow-import mode: commit parents may be absent (they become walk
   * boundaries); trees/blobs/tags must still be fully connected.
   */
  readonly allowMissingParents?: boolean | undefined;
}

/**
 * Single-pass buffered pack ingest (DESIGN.md §3.6): parse entries,
 * store non-delta compressed spans **verbatim**, resolve ofs/ref deltas
 * (thin bases from the live store), enforce the 64 MiB object cap, verify
 * the trailer SHA-1, and stage everything under `pushId`.
 *
 * The v1.x streaming upgrade seam: this function's only view of the pack
 * is `pack: Uint8Array` random access — swapping in an R2-backed
 * `RandomAccess` touches this implementation, not the protocol drivers.
 */
/**
 * Ingests a pack from a {@link RandomAccess} source — the path that has **no
 * size cap** (DESIGN.md §3.6). Memory is bounded by the source's read
 * window and the delta LRU rather than by the pack, so the source can be an
 * R2 object of any size (see `Store/PackSource.ts`).
 *
 * Delegates the wire-format work to the pure `PackParser` (which the pack
 * fixtures in `test/pack.test.ts` cover directly) and does the repo-side
 * work in its sink: stage the object, and record commit-graph edges.
 * Blobs are staged without inflating — only commits, trees and tags need
 * their content parsed, and those are small.
 */
export const ingestPackFrom = (
  source: RandomAccess,
  options: IngestOptions,
): Effect.Effect<IngestResult, PackIngestError | StoreError> =>
  Effect.gen(function* () {
    const { store, pushId } = options;
    const commits: Array<StagedCommitInfo> = [];
    // Every oid the push's commits, trees and tags point at (DESIGN §22.14),
    // as 20-byte keys: a history push names one per object.
    const referenced = new OidMap();
    const referencedParents = new OidMap();

    const record = Effect.fn(function* (oid: Oid, type: ObjectType, content: Uint8Array) {
      switch (type) {
        case ObjectType.commit: {
          const parsed = yield* parseCommit(content).pipe(
            Effect.mapError((error) =>
              PackIngestError.make({
                reason: `bad commit ${oid}: ${error.reason}`,
              }),
            ),
          );
          // Flat copies: the parsed ids are slices of the commit's text,
          // which would otherwise stay alive with them (DESIGN §22.16).
          commits.push({
            oid: flatString(oid),
            tree: flatString(parsed.tree),
            parents: parsed.parents.map(flatString),
            commitTime: parsed.committer.when,
          });
          referenced.set(parsed.tree);
          for (const parent of parsed.parents) referencedParents.set(parent);
          return;
        }
        case ObjectType.tree: {
          const parsed = yield* parseTree(content).pipe(
            Effect.mapError((error) =>
              PackIngestError.make({
                reason: `bad tree ${oid}: ${error.reason}`,
              }),
            ),
          );
          for (const entry of parsed) {
            if (treeEntryKind(entry.mode) !== "commit") {
              referenced.set(entry.oid);
            }
          }
          return;
        }
        case ObjectType.tag: {
          const parsed = yield* parseTag(content).pipe(
            Effect.mapError((error) =>
              PackIngestError.make({
                reason: `bad tag ${oid}: ${error.reason}`,
              }),
            ),
          );
          referenced.set(parsed.object);
          return;
        }
        case ObjectType.blob:
          return;
      }
    });

    // Stage in batches: one transaction per batch instead of one (plus an
    // existence probe) per object. That per-object cost is what made a
    // 13.7k-object push take ~20 s inside a single-threaded DO — the work
    // is inherently serial, so the only lever is fewer operations
    // (DESIGN.md §16.6).
    // Buffered entries keep their pack coordinates so the promote/inline
    // decision is made at FLUSH time (DESIGN §22.6): a streaming body only
    // becomes a wire pack once it crosses the spill threshold, but the wire
    // object holds the body from byte 0, so entries buffered before that
    // moment can still be promoted when the flush happens after it.
    /** What the parser or the hasher hands over per entry. */
    interface Incoming {
      readonly oid: Oid;
      readonly type: ObjectType;
      readonly size: number;
      /** Absent for hasher-scanned non-delta entries: read from the source if the row stays inline. */
      readonly zdata?: Uint8Array | undefined;
      readonly span?: number | undefined;
      readonly dataOffset: number;
      readonly fromDelta: boolean;
      readonly content?: Uint8Array | undefined;
      /** Already in a pack in blob storage (the resolved pack, DESIGN §22.13). */
      readonly pack?: { readonly packId: string; readonly offset: number } | undefined;
      /** The entry's slot in the hasher pipeline's {@link EntryIndex}. */
      readonly index?: number | undefined;
    }
    let batch: Array<Incoming> = [];
    let batchBytes = 0;
    let promoted = 0;
    /** Time spent in SQL staging; the rest of ingest is CPU. */
    let stageMs = 0;
    const flush = Effect.fn(function* () {
      if (batch.length === 0) return;
      const pending = batch;
      batch = [];
      batchBytes = 0;
      const target =
        options.promote?.() ??
        (spilling && options.spill !== undefined
          ? { packId: options.spill.packId, base: options.spill.packStart }
          : undefined);
      const staged: Array<StagedObject> = [];
      for (const entry of pending) {
        const pack =
          entry.pack ??
          (target !== undefined &&
          !entry.fromDelta &&
          entry.type === ObjectType.blob &&
          entry.dataOffset >= 0
            ? { packId: target.packId, offset: target.base + entry.dataOffset }
            : undefined);
        if (pack !== undefined) promoted += 1;
        // A promoted row needs no bytes (the DO ignores them, so they are
        // not shipped over RPC); an inline row needs its zdata — the hasher
        // path did not ship it, so read the span back.
        const zdata =
          pack !== undefined
            ? new Uint8Array(0)
            : (entry.zdata ??
              Uint8Array.from(
                readSpan?.(entry.dataOffset, entry.span ?? 0) ??
                  (yield* source.read(entry.dataOffset, entry.span ?? 0)),
              ));
        staged.push({
          oid: entry.oid,
          type: entry.type,
          size: entry.size,
          zdata,
          zsize: entry.zdata?.byteLength ?? entry.span,
          pack,
        });
      }
      const at = yield* Effect.sync(() => performance.now());
      yield* store.insertStagedBatch(pushId, staged);
      stageMs += yield* Effect.sync(() => performance.now() - at);
    });

    const phases: Record<string, number> = {};
    /** The spill's multipart upload, once the pump decided to spill. */
    let upload: BlobMultipart | undefined;
    let spilling = false;
    /** Set once the spilled object is complete: it is the wire pack. */
    let parkedKey: string | undefined;
    /** Set once the resolved pack(s) are written (DESIGN §22.13). */
    let resolvedKey: string | undefined;
    const resolvedKeys: Array<string> = [];
    /** Scratch objects written during ingest (delta bases), deleted when it ends. */
    const scratchKeys: Array<string> = [];
    /**
     * Delta-resolved blobs held back from staging while the body spills:
     * their fresh zlib goes into a resolved pack in blob storage and the
     * rows become coordinates, so the DO never writes those bytes. Written
     * every {@link RESOLVED_FLUSH_BYTES} (DESIGN §22.16), not held to the end.
     */
    const resolvedBlobs: Array<Incoming> = [];
    /**
     * Trees, commits and tags the scan resolved while the body spills:
     * their rows stay inline, and their fresh zlib is also written to a
     * scratch object so the depth-first resolution can read one back when
     * it is a base, without the ingest holding them (DESIGN §22.16, §22.20).
     */
    const scratch: Array<Incoming> = [];
    let materialBytes = 0;
    /** In-memory span reads over the retained parts (set by the pump). */
    let readSpan: ((at: number, length: number) => Uint8Array | undefined) | undefined;
    /** Every oid this push stages: connectivity only asks the store about the rest. */
    const stagedOids = new OidMap();
    /**
     * The hasher pipeline's index of every entry (DESIGN §22.16). It names
     * every staged oid, so that path keeps no separate set of them.
     */
    let pipelineIndex: EntryIndex | undefined;
    const isStaged = (oid: string) =>
      pipelineIndex !== undefined ? pipelineIndex.withOid(oid) >= 0 : stagedOids.has(oid);
    /** Queues rows for the next staging batch, and parses what they reference. */
    const stageRows = Effect.fn(function* (entries: ReadonlyArray<Incoming>) {
      for (const entry of entries) {
        // The content is parsed below and never staged: do not hold it
        // in the batch.
        batch.push(entry.content === undefined ? entry : { ...entry, content: undefined });
        // Counted as inline until the flush decides; promoted rows carry
        // no BLOB, so this over-counts — safe for a memory cap.
        batchBytes += entry.zdata?.byteLength ?? entry.span ?? 0;
        if (batch.length >= STAGE_BATCH_OBJECTS || batchBytes >= STAGE_BATCH_BYTES) {
          yield* flush();
        }
        if (entry.type !== ObjectType.blob) {
          if (entry.content === undefined) {
            return yield* PackIngestError.make({
              reason: `no content for ${entry.oid} (type ${entry.type})`,
            });
          }
          yield* record(entry.oid, entry.type, entry.content);
        }
      }
    });
    // ── material (DESIGN §22.16): resolved packs (rows point in) and scratch bases ──
    /** Blob-storage keys of the material objects, by the key index the pipeline index records. */
    const materialKeys: Array<string> = [];
    const materialWrites: Array<Fiber.Fiber<void, PackIngestError>> = [];
    /** Material writes not yet joined, oldest first. */
    const inFlightWrites: Array<Fiber.Fiber<void, PackIngestError>> = [];
    /** Set once the scan's memory is released and the depth-first resolution runs. */
    let resolving = false;
    let materialSeq = 0;
    /**
     * Writes `entries`' fresh zlib as one object at `key` (each behind its
     * type/size header when `headers`, as a pack lays them out) and records
     * where each landed in the pipeline index. Each write in flight holds
     * its concatenated bytes: one during the scan, which holds the body's
     * read-ahead and the chunk results, and {@link MATERIAL_WRITES_IN_FLIGHT}
     * during the depth-first resolution (DESIGN §22.20).
     */
    const writeMaterial = Effect.fn(function* (
      key: string,
      entries: ReadonlyArray<Incoming>,
      headers: boolean,
    ) {
      while (inFlightWrites.length >= (resolving ? MATERIAL_WRITES_IN_FLIGHT : 1)) {
        yield* Fiber.join(inFlightWrites.shift()!);
      }
      const pieces: Array<Uint8Array> = [];
      const offsets: Array<number> = [];
      let cursor = 0;
      for (const entry of entries) {
        if (headers) {
          const typeSize = encodeTypeSize(entry.type, entry.size);
          pieces.push(typeSize);
          cursor += typeSize.length;
        }
        offsets.push(cursor);
        pieces.push(entry.zdata!);
        cursor += entry.zdata!.byteLength;
      }
      const bytes = concatBytes(pieces);
      pieces.length = 0;
      const keyIndex = materialKeys.push(key) - 1;
      const write = yield* Effect.forkDetach(
        options.spill!.blobs.put(key, bytes).pipe(
          Effect.mapError((error) =>
            PackIngestError.make({ reason: `ingest write ${key}: ${error.reason}` }),
          ),
          Effect.provide(RuntimeContext.phantom),
        ),
      );
      materialWrites.push(write);
      inFlightWrites.push(write);
      entries.forEach((entry, k) => {
        if (entry.index !== undefined) {
          pipelineIndex?.locate(
            entry.index,
            LocBlob,
            keyIndex,
            offsets[k]!,
            entry.zdata!.byteLength,
          );
        }
      });
      return { offsets, size: bytes.length };
    });
    /** Writes the queued resolved blobs and scratch bases out, and stages the blobs' rows. */
    const flushMaterial = Effect.fn(function* () {
      const spill = options.spill;
      if (spill === undefined) return;
      materialBytes = 0;
      if (resolvedBlobs.length > 0) {
        const entries = resolvedBlobs.splice(0);
        const packId = `${spill.packId}-r${materialSeq++}`;
        const key = packKeyOf(spill.repoId, packId);
        const written = yield* writeMaterial(key, entries, true);
        resolvedKeys.push(key);
        resolvedKey = resolvedKeys.join(",");
        phases.resolvedBytes = (phases.resolvedBytes ?? 0) + written.size;
        phases.resolvedPacks = resolvedKeys.length;
        // The rows point into the resolved pack: they carry no bytes.
        yield* stageRows(
          entries.map((entry, k) => ({
            ...entry,
            zdata: undefined,
            span: entry.zdata!.byteLength,
            pack: { packId, offset: written.offsets[k]! },
          })),
        );
      }
      if (scratch.length > 0) {
        const entries = scratch.splice(0);
        const key = incomingScratchKey(spill.key, materialSeq++);
        scratchKeys.push(key);
        const written = yield* writeMaterial(key, entries, false);
        phases.scratchBytes = (phases.scratchBytes ?? 0) + written.size;
      }
    });
    /**
     * Stages a run of resolved entries (DESIGN §22.5): the parser's
     * synchronous fast path hands over up to SINK_BATCH non-delta entries
     * per fiber hop; delta-resolved entries arrive one at a time. While the
     * body spills, delta-resolved blobs go to a resolved pack instead, and
     * delta-resolved trees, commits and tags are also kept as scratch bases.
     */
    const stage = Effect.fn(function* (entries: ReadonlyArray<Incoming>) {
      const rows: Array<Incoming> = [];
      for (const entry of entries) {
        if (pipelineIndex === undefined) stagedOids.set(entry.oid);
        const material =
          spilling && entry.fromDelta && entry.pack === undefined && entry.zdata !== undefined;
        if (material && entry.type === ObjectType.blob) {
          resolvedBlobs.push(entry);
          materialBytes += entry.zdata!.byteLength;
          continue;
        }
        if (material && entry.index !== undefined) {
          scratch.push(entry);
          materialBytes += entry.zdata!.byteLength;
        }
        rows.push(entry);
      }
      yield* stageRows(rows);
      if (materialBytes >= RESOLVED_FLUSH_BYTES) yield* flushMaterial();
    });
    /**
     * The hasher pipeline (DESIGN §22.7): pump the pack in parts through
     * the hasher; every part carries the previous part's incomplete tail.
     * The DO's own CPU here is a memcpy, the trailer SHA-1 and staging.
     *
     * Memory (DESIGN §22.16): when the body spills, nothing here grows with
     * the pack. The producer reads at most {@link PUMP_AHEAD_BYTES} past what
     * the consumer still needs, chunk payloads are dropped once settled and
     * uploaded, per-entry facts live in an {@link EntryIndex}, an entry too
     * large to hold is hashed as it streams, and the cross-chunk deltas are
     * resolved after the spill completes, depth-first from each base, with
     * bases read once by range and a bounded stack of contents (§22.20).
     */
    const pumpThroughHasher = (hasher: HasherShape) =>
      Effect.gen(function* () {
        const spill = options.spill;
        // Spill parts (uniform, ≥ 5 MiB for R2) and hash chunks: a hasher
        // may want smaller chunks than a part (a Lambda's 6 MB payload);
        // chunks then divide parts and the pump uploads the parts itself.
        const partBytes =
          options.partBytes ?? (spill === undefined ? HASH_PART_BYTES : SPILL_PART_BYTES);
        const wanted = hasher.chunkBytes ?? partBytes;
        const hashBytes = wanted < partBytes && partBytes % wanted === 0 ? wanted : partBytes;
        const asIngest = (error: {
          readonly _tag: string;
          readonly reason?: string;
          readonly size?: number;
          readonly limit?: number;
        }) =>
          PackIngestError.make({
            reason:
              error._tag === "ObjectTooLargeError"
                ? packParserReason(error)
                : `${error._tag}${error.reason === undefined ? "" : `: ${error.reason}`}`,
          });
        const pumpDebug =
          (yield* Config.String("GIT_PUMP_DEBUG").pipe(Effect.orElseSucceed(() => undefined))) ===
          "1";
        const header = yield* source.read(0, 12);
        if (
          header.length < 12 ||
          header[0] !== 0x50 ||
          header[1] !== 0x41 ||
          header[2] !== 0x43 ||
          header[3] !== 0x4b
        ) {
          return yield* PackIngestError.make({ reason: "bad pack magic" });
        }
        const count = new DataView(header.buffer, header.byteOffset).getUint32(8);
        // Trailer SHA-1 over [0, total − 20): hash with a 20-byte lag, so
        // the last 20 bytes seen are the trailer itself.
        const trailerSha = makeSha1();
        let lag = new Uint8Array(0);
        const feed = (bytes: Uint8Array) => {
          const joined = lag.length === 0 ? bytes : concatBytes([lag, bytes]);
          if (joined.length > 20) {
            trailerSha.update(joined.subarray(0, joined.length - 20));
            lag = Uint8Array.from(joined.subarray(joined.length - 20));
          } else {
            lag = Uint8Array.from(joined);
          }
        };
        /** Every entry seen, in pack order, and where its bytes live. */
        const index = new EntryIndex();
        pipelineIndex = index;
        /** Unspilled pushes: delta-resolved bytes stay in memory (bounded by the threshold). */
        const pinned = new Map<number, DeltaBase>();
        // Deltas the scan left unresolved, as plain numbers (tens of
        // thousands in a history push): the entry's index, its OFS base's
        // header offset (-1 for a REF base), and the REF bases by position.
        const unresolvedIndex: Array<number> = [];
        const unresolvedBase: Array<number> = [];
        const unresolvedOid = new Map<number, Oid>();
        // Their compressed bytes, kept from the scan in slabs up to
        // DELTA_RETAIN_BYTES (DESIGN §22.20): by position, the slab (-1 when
        // not kept) and the offset in it; the length is the entry's span.
        const arena: Array<Uint8Array> = [];
        let arenaUsed = DELTA_ARENA_SLAB;
        let arenaBytes = 0;
        const retainedSlab: Array<number> = [];
        const retainedAt: Array<number> = [];
        const retainDelta = (bytes: Uint8Array | undefined) => {
          if (bytes === undefined || arenaBytes + bytes.length > DELTA_RETAIN_BYTES) {
            retainedSlab.push(-1);
            retainedAt.push(0);
            return;
          }
          if (bytes.length > DELTA_ARENA_SLAB / 4) {
            arena.push(Uint8Array.from(bytes));
            arenaBytes += bytes.length;
            retainedSlab.push(arena.length - 1);
            retainedAt.push(0);
            // A dedicated slab: the next small delta starts a fresh one.
            arenaUsed = DELTA_ARENA_SLAB;
            return;
          }
          if (arenaUsed + bytes.length > DELTA_ARENA_SLAB) {
            arena.push(new Uint8Array(DELTA_ARENA_SLAB));
            arenaBytes += DELTA_ARENA_SLAB;
            arenaUsed = 0;
          }
          arena[arena.length - 1]!.set(bytes, arenaUsed);
          retainedSlab.push(arena.length - 1);
          retainedAt.push(arenaUsed);
          arenaUsed += bytes.length;
        };
        // Raw-chunk dispatch (DESIGN §22.9–10): NO scanning here. Every
        // chunk goes to a hasher as it arrives (bounded concurrency), which
        // resyncs to the first entry boundary inside the chunk and scans and
        // hashes from there — and, when the body spills, writes the chunk
        // as its part of the multipart upload. Results are consumed in
        // chunk order, concurrently with the receive; the one entry
        // straddling each chunk edge is stitched from the neighbouring
        // payloads and hashed by a small extra call. A boundary that does
        // not line up (a resync false positive) falls back to a sequential
        // rescan of that chunk from the known boundary.
        const gate = yield* Semaphore.make(hasher.concurrency ?? HASH_CONCURRENCY);
        interface Chunk {
          readonly index: number;
          /** Pack-relative offset of payload[0] (negative for a body-aligned first part). */
          readonly base: number;
          /** Pack-relative end of the chunk (its payload may have been dropped). */
          readonly end: number;
          /** Dropped (emptied) once settled and uploaded, when the body spills. */
          payload: Uint8Array;
          /** Cleared once consumed: a joined fiber keeps its result alive. */
          fiber: Fiber.Fiber<HashPartResult, PackIngestError> | undefined;
        }
        const chunks: Array<Chunk> = [];
        const bytesFrom = (from: number, to: number): Uint8Array => {
          const pieces: Array<Uint8Array> = [];
          for (let i = chunks.length - 1; i >= 0; i--) {
            const c = chunks[i]!;
            if (c.end <= from) break;
            const start = Math.max(from, c.base);
            const end = Math.min(to, c.base + c.payload.length);
            if (end > start) pieces.push(c.payload.subarray(start - c.base, end - c.base));
          }
          pieces.reverse();
          if (pieces.length === 0) return new Uint8Array(0);
          if (pieces.length === 1) return pieces[0]!;
          // Neighbouring chunks are views of one slab: hand out one view.
          const first = pieces[0]!;
          let contiguous = true;
          let end = first.byteOffset + first.byteLength;
          for (let i = 1; i < pieces.length; i++) {
            const piece = pieces[i]!;
            if (piece.buffer !== first.buffer || piece.byteOffset !== end) {
              contiguous = false;
              break;
            }
            end += piece.byteLength;
          }
          return contiguous
            ? new Uint8Array(first.buffer, first.byteOffset, end - first.byteOffset)
            : concatBytes(pieces);
        };
        // Retained payloads serve span reads while the scan runs. When the
        // body spills they are dropped behind the consumer, so nothing after
        // the scan reads them: the rounds read the completed wire pack.
        readSpan = (at, length) => {
          const bytes = bytesFrom(at, at + length);
          return bytes.length === length ? bytes : undefined;
        };
        const stageResult = (payload: Uint8Array, base: number, result: ScanResult) =>
          Effect.gen(function* () {
            const incoming: Array<Incoming> = [];
            // Register entries and unresolved deltas in pack order.
            let ui = 0;
            const registerUnresolvedBelow = (limit: number) => {
              while (ui < result.unresolved.length && result.unresolved[ui]!.offset < limit) {
                const u = result.unresolved[ui++]!;
                if (u.baseOid !== undefined) unresolvedOid.set(unresolvedIndex.length, u.baseOid);
                unresolvedIndex.push(index.add(u.offset, u.dataOffset, u.span));
                unresolvedBase.push(u.baseOffset ?? -1);
                const at = u.dataOffset - base;
                retainDelta(
                  at >= 0 && at + u.span <= payload.length
                    ? payload.subarray(at, at + u.span)
                    : undefined,
                );
              }
            };
            for (const e of result.entries) {
              registerUnresolvedBelow(e.offset);
              // A hasher may omit non-blob content to bound its response
              // (a Lambda): inflate it here from the fresh zdata or the
              // retained span — trees, commits and tags are small.
              const content =
                e.content ??
                (e.type === ObjectType.blob
                  ? undefined
                  : yield* Zlib.inflate(
                      e.zdata ??
                        payload.subarray(e.dataOffset - base, e.dataOffset - base + e.span),
                    ).pipe(Effect.mapError(asIngest)));
              const i = index.add(e.offset, e.dataOffset, e.span);
              index.identify(i, e.oid, e.type);
              const fromDelta = e.zdata !== undefined;
              if (!fromDelta) index.locate(i, LocWire);
              else if (spilling) index.locate(i, LocPending);
              else {
                index.locate(i, LocMemory);
                pinned.set(
                  i,
                  content !== undefined
                    ? { bytes: content, isContent: true }
                    : { bytes: e.zdata!, isContent: false },
                );
              }
              // A spilled non-delta blob is promoted (its row points into the
              // wire pack): it needs no bytes. Anything else that stays
              // inline is copied out of the payload so the payload can go.
              const zdata =
                e.zdata ??
                (spilling && e.type === ObjectType.blob
                  ? undefined
                  : spilling
                    ? payload.slice(e.dataOffset - base, e.dataOffset - base + e.span)
                    : payload.subarray(e.dataOffset - base, e.dataOffset - base + e.span));
              incoming.push({
                oid: e.oid,
                type: e.type,
                size: e.size,
                zdata,
                span: e.span,
                dataOffset: e.dataOffset,
                fromDelta,
                content,
                index: i,
              });
            }
            registerUnresolvedBelow(Number.POSITIVE_INFINITY);
            yield* stage(incoming);
            return result.count;
          });

        // ── phase 1 (producer): read parts as they arrive, dispatch each ──
        // Wall-clock phase split (Date.now advances across awaits; the
        // platform's cpuTime is the CPU attribution): `PushStats.phases`.
        const pumpStarted = yield* Clock.currentTimeMillis;
        let regionCalls = 0;
        // Each part's identity arrives after its upload; joined before
        // the multipart upload is completed, never on the scan path.
        const parts: Array<Effect.Effect<UploadedPart, PackIngestError>> = [];
        let producerDone = false;
        /** Wakes the consumer: a chunk arrived, or the body ended. */
        const arrived = makeSignal();
        const availableEnd = () => {
          const last = chunks[chunks.length - 1];
          return last === undefined ? 12 : last.end;
        };
        const awaitChunk = (k: number) =>
          arrived.waitUntil(() => k < chunks.length || producerDone);
        /** Waits until bytes up to `end` have arrived (or the body ended). */
        const awaitAvailable = (end: number) =>
          arrived.waitUntil(() => availableEnd() >= end || producerDone);
        // ── flow control (DESIGN §22.16) ──
        const window = new ReadWindow(PUMP_AHEAD_BYTES);
        /** Wakes the producer: the window moved. */
        const room = makeSignal();
        /** Pump-owned spill: body bytes below this were handed to an upload. */
        let partStart = 0;
        /** Drops payloads every later step is past (spilled bodies only). */
        let dropped = 0;
        const dropChunks = () => {
          if (!spilling || spill === undefined) return;
          const uploaded = hasher.writesSpill
            ? Number.POSITIVE_INFINITY
            : partStart - spill.packStart;
          const limit = Math.min(window.neededFrom(), uploaded);
          while (dropped < chunks.length && chunks[dropped]!.end <= limit) {
            chunks[dropped]!.payload = EMPTY_BYTES;
            dropped += 1;
          }
        };
        const progress = () => {
          dropChunks();
          room.notify();
        };
        const awaitRoom = (at: number) => room.waitUntil(() => !spilling || window.mayRead(at));
        const dispatch = (
          payload: Uint8Array,
          opts: {
            readonly base: number;
            readonly skip: number;
            readonly resync: boolean;
            readonly partNumber: number;
          },
        ) =>
          hasher
            .hashPart(payload, {
              base: opts.base,
              skip: opts.skip,
              remaining: count,
              ...scanLimits,
              resync: opts.resync,
              spill:
                upload === undefined || spill === undefined || !hasher.writesSpill
                  ? undefined
                  : {
                      key: spill.key,
                      uploadId: upload.uploadId,
                      partNumber: opts.partNumber,
                    },
            })
            .pipe(Effect.mapError(asIngest), Semaphore.withPermits(gate, 1), Effect.forkChild);
        const produce = Effect.gen(function* () {
          if (spill === undefined) {
            // Pack-relative parts from the (in-memory or spilled) source.
            feed(header);
            let offset = 12;
            let index = 0;
            while (true) {
              const chunk = yield* source.read(offset, partBytes);
              if (chunk.length === 0) break;
              feed(chunk);
              const fiber = yield* dispatch(chunk, {
                base: offset,
                skip: 0,
                resync: index > 0,
                partNumber: index + 1,
              });
              chunks.push({
                index,
                base: offset,
                end: offset + chunk.length,
                payload: chunk,
                fiber,
              });
              offset += chunk.length;
              index += 1;
              arrived.notify();
              source.release?.(offset);
              if (chunk.length < partBytes) break;
            }
            return;
          }
          // Body-aligned parts (DESIGN §22.10): part k is body
          // [k·P, (k+1)·P); the first carries the command section and
          // the pack header before its first entry (`skip`). Chunks of
          // `hashBytes` divide the parts.
          const { body, packStart } = spill;
          // One part in flight: each holds an 8 MiB slab of the body.
          const uploadGate = yield* Semaphore.make(1);
          const uploading: Array<Fiber.Fiber<UploadedPart, PackIngestError>> = [];
          /** Upload body [partStart, end) as the next part (pump-owned spill). */
          const uploadPart = (end: number) =>
            Effect.gen(function* () {
              if (upload === undefined || end <= partStart) return;
              const settled = upload;
              const partNumber = Math.floor(partStart / partBytes) + 1;
              const bytes = bytesFrom(partStart - packStart, end - packStart);
              partStart = end;
              // Bound the parts in flight: each holds its bytes.
              while (uploading.length >= 1) yield* Fiber.join(uploading.shift()!);
              const fiber = yield* spill.blobs
                .uploadPart(spill.key, settled.uploadId, partNumber, bytes)
                .pipe(
                  Effect.mapError((error) =>
                    PackIngestError.make({
                      reason: `spill part ${partNumber}: ${error.reason}`,
                    }),
                  ),
                  Effect.provide(RuntimeContext.phantom),
                  Semaphore.withPermits(uploadGate, 1),
                  Effect.forkDetach,
                );
              uploading.push(fiber);
              parts.push(Fiber.join(fiber));
              dropChunks();
            });
          let index = 0;
          let received = 0;
          while (true) {
            const at = index * hashBytes;
            yield* awaitRoom(at - packStart);
            const chunk = yield* body.read(at, hashBytes);
            if (chunk.length === 0) break;
            if (index === 0) {
              // Decide the spill once the first chunk is in: a body that
              // ended within the in-memory threshold stays in memory.
              const ended = spill.feeder.source.ended();
              if (!(ended && spill.feeder.source.size <= spill.threshold)) {
                upload = yield* spill.blobs.multipart(spill.key).pipe(
                  Effect.mapError((error) =>
                    PackIngestError.make({
                      reason: `spill: ${error.reason}`,
                    }),
                  ),
                  Effect.provide(RuntimeContext.phantom),
                );
                spill.feeder.expectFallback();
                spilling = true;
              }
            }
            // The command section and the pack header precede the first
            // entry; they can run past the first chunk (thousands of ref
            // updates), so skip them by position, not by chunk number.
            const skip = Math.min(chunk.length, Math.max(0, packStart + 12 - at));
            feed(at >= packStart ? chunk : chunk.subarray(Math.min(chunk.length, packStart - at)));
            const base = at - packStart;
            const fiber = yield* dispatch(chunk, {
              base: base + skip,
              skip,
              resync: at > packStart + 12,
              partNumber: Math.floor(at / partBytes) + 1,
            });
            if (pumpDebug) {
              yield* Effect.log(
                `[pump] chunk ${index + 1} read at +${(yield* Clock.currentTimeMillis) - pumpStarted}ms (${chunk.length} bytes)`,
              );
            }
            chunks.push({ index, base, end: base + chunk.length, payload: chunk, fiber });
            index += 1;
            received = at + chunk.length;
            arrived.notify();
            body.release?.(received);
            if (!hasher.writesSpill && received % partBytes === 0) {
              yield* uploadPart(received);
            }
            if (chunk.length < hashBytes) break;
          }
          if (!hasher.writesSpill) yield* uploadPart(received);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              producerDone = true;
              arrived.notify();
            }),
          ),
        );

        // ── phase 2 (consumer): settle results in chunk order ──────────
        // `prevEnd` is the last settled boundary. A chunk's resync result
        // covers [firstOffset, …); whatever lies in [prevEnd, firstOffset)
        // — usually one straddling entry, but any number when chunks are
        // tiny — is scanned sequentially as one region from the retained
        // payloads. Entries the region scan reaches at or past
        // `firstOffset` are duplicates of the chunk's own result and are
        // dropped; a region that does not end exactly at `firstOffset`
        // means the resync was a false positive, and the chunk is rescanned
        // sequentially from `prevEnd` instead.
        const keepBelow = (result: ScanResult, limit: number): ScanResult => {
          const entries = result.entries.filter((e) => e.offset < limit);
          const unresolved = result.unresolved.filter((u) => u.offset < limit);
          // The settled boundary is the END of the last kept entry — which
          // may lie past `limit` when that entry straddles a chunk edge.
          let end = result.count === 0 ? result.consumedTo : -1;
          for (const e of entries) end = Math.max(end, e.dataOffset + e.span);
          for (const u of unresolved) end = Math.max(end, u.dataOffset + u.span);
          return {
            firstOffset: result.firstOffset,
            entries,
            unresolved,
            consumedTo: end < 0 ? result.consumedTo : end,
            count: entries.length + unresolved.length,
          };
        };
        const trace = (...args: Array<unknown>) =>
          pumpDebug ? Effect.log("[pump]", ...args) : Effect.void;
        // The consumer is the forked side: hash fibers are children of THIS
        // fiber (a child's children die with it), so the producer runs here
        // and the consumer settles results as they land.
        // The entry straddling a part edge is hashed as soon as its part
        // settles — sized from its own header, from the retained bytes —
        // so a large object crossing several parts (a 10 MB blob spans
        // three) is verified alongside the parts, not after the last one.
        interface Speculative {
          readonly start: number;
          /** A large blob hashed as it streams: joined before anything else. */
          readonly streamed: boolean;
          readonly fiber: Fiber.Fiber<
            { readonly bytes: Uint8Array; readonly r: ScanResult },
            PackIngestError
          >;
        }
        /**
         * A non-delta blob too large to hold (DESIGN §22.16): inflate it as
         * its bytes arrive, hashing the output, so neither its compressed
         * span nor its content is ever whole in memory. Its row is promoted
         * into the wire pack like any spilled blob.
         */
        const streamLarge = (
          start: number,
          typeSize: { readonly size: number; readonly next: number },
        ) =>
          Effect.gen(function* () {
            const dataStart = start + typeSize.next;
            const sha = makeSha1();
            sha.update(looseHeader(ObjectType.blob, typeSize.size));
            let out = 0;
            window.streamTo(dataStart);
            const span = yield* Effect.acquireUseRelease(
              Effect.sync(() =>
                Zlib.makeStreamInflater((piece) => {
                  out += piece.length;
                  sha.update(piece);
                }, MAX_OBJECT_SIZE),
              ),
              (inflater) =>
                Effect.gen(function* () {
                  let fed = dataStart;
                  while (true) {
                    yield* awaitAvailable(fed + 1);
                    const end = Math.min(availableEnd(), fed + hashBytes);
                    if (end <= fed) {
                      return yield* PackIngestError.make({ reason: `truncated entry at ${start}` });
                    }
                    const ended = yield* inflater
                      .write(bytesFrom(fed, end))
                      .pipe(Effect.mapError(asIngest));
                    fed = end;
                    if (ended) return inflater.consumed();
                    window.streamTo(fed);
                    progress();
                  }
                }),
              (inflater) => Effect.sync(() => inflater.close()),
            );
            if (out !== typeSize.size) {
              return yield* PackIngestError.make({
                reason: `entry at ${start}: inflated ${out} bytes, header declared ${typeSize.size}`,
              });
            }
            // Bytes past the entry are needed again: hold from its end.
            window.streamTo(dataStart + span);
            const r: ScanResult = {
              firstOffset: start,
              entries: [
                {
                  oid: sha.digestHex() as Oid,
                  type: ObjectType.blob,
                  offset: start,
                  size: typeSize.size,
                  dataOffset: dataStart,
                  span,
                },
              ],
              unresolved: [],
              consumedTo: dataStart + span,
              count: 1,
            };
            return { bytes: EMPTY_BYTES, r };
          });
        const speculate = (start: number) =>
          Effect.gen(function* () {
            const head = bytesFrom(start, Math.min(start + 32, availableEnd()));
            let need = yield* Effect.try({
              try: () => {
                const h = decodeTypeSize(head, 0);
                // zlib's worst case is ~0.1% + a few bytes; deltas carry an
                // offset varint before their stream.
                return start + h.next + Math.ceil(h.size * 1.001) + 80;
              },
              catch: (error) => PackIngestError.make({ reason: String(error) }),
            }).pipe(
              // Header cut by the received edge: wait for more below.
              Effect.orElseSucceed(() => start + 64),
            );
            while (true) {
              // Stitching needs every byte of the entry: let the producer
              // read past its window for it.
              window.want(need);
              room.notify();
              yield* awaitAvailable(need);
              const end = Math.min(need, availableEnd());
              const bytes = bytesFrom(start, end);
              const r = yield* hasher
                .hashPart(bytes, {
                  base: start,
                  remaining: 1,
                  ...scanLimits,
                })
                .pipe(Effect.mapError(asIngest));
              if (r.count === 1) return { bytes, r };
              if (producerDone && end >= availableEnd()) return { bytes, r };
              // Not complete within the estimate (a header cut by the edge):
              // widen it by a chunk.
              need = Math.max(need, end) + hashBytes;
            }
          });
        /** Starts stitching the entry at `start`: streamed when it is a large blob. */
        const startSpeculation = (start: number) =>
          Effect.gen(function* () {
            const head = bytesFrom(start, Math.min(start + 32, availableEnd()));
            // A header cut by the edge of what has arrived decodes later.
            const typeSize = yield* Effect.try(() => decodeTypeSize(head, 0)).pipe(
              Effect.orElseSucceed(() => undefined),
            );
            // The settled boundary is a true entry start: an oversized
            // object is refused here, before its bytes are read.
            if (typeSize !== undefined && typeSize.size > MAX_OBJECT_SIZE) {
              return yield* PackIngestError.make({
                reason: packParserReason({
                  _tag: "ObjectTooLargeError",
                  size: typeSize.size,
                  limit: MAX_OBJECT_SIZE,
                }),
              });
            }
            const streamed =
              spilling &&
              typeSize !== undefined &&
              typeSize.type === ObjectType.blob &&
              typeSize.size > STREAM_ENTRY_BYTES;
            const fiber = yield* Effect.forkChild(
              streamed ? streamLarge(start, typeSize!) : speculate(start),
            );
            return { start, streamed, fiber } satisfies Speculative;
          });
        const consume = Effect.gen(function* () {
          let staged = 0;
          let prevEnd = 12;
          let speculative: Speculative | undefined;
          const settle = (to: number) => {
            prevEnd = to;
            window.settle(to);
            progress();
          };
          for (let k = 0; ; k++) {
            yield* awaitChunk(k);
            if (k >= chunks.length) break;
            const current = chunks[k]!;
            const result = yield* Fiber.join(current.fiber!);
            // A joined fiber keeps its ScanResult (every entry's fresh zlib
            // and tree content) for as long as `chunks` lives.
            current.fiber = undefined;
            if (pumpDebug) {
              yield* Effect.log(
                `[pump] chunk ${k + 1} settled at +${(yield* Clock.currentTimeMillis) - pumpStarted}ms`,
              );
            }
            if (result.part !== undefined) {
              parts.push(result.part.pipe(Effect.mapError(asIngest)));
            }
            const chunkEnd = current.end;
            yield* trace(
              `chunk ${k} base=${current.base} len=${chunkEnd - current.base} first=${result.firstOffset} consumedTo=${result.consumedTo} count=${result.count} prevEnd=${prevEnd} staged=${staged}`,
            );
            if (speculative?.streamed === true) {
              // A large blob spans this chunk: settle it first, whatever
              // boundaries the chunk's resync claims inside it.
              const sp = yield* Fiber.join(speculative.fiber);
              speculative = undefined;
              staged += yield* stageResult(sp.bytes, sp.r.firstOffset, sp.r);
              settle(sp.r.consumedTo);
            }
            if (chunkEnd <= prevEnd) {
              // Entirely inside an entry already settled.
              continue;
            }
            const sequential = () =>
              Effect.gen(function* () {
                // Everything from the settled boundary through this chunk,
                // scanned in order (plus a little of the next chunk so the last
                // entry can complete, if there is one).
                window.want(chunkEnd + 64);
                room.notify();
                yield* awaitChunk(k + 1);
                const next = chunks[k + 1];
                const to = next === undefined ? chunkEnd : Math.min(chunkEnd + 64, next.end);
                const bytes = bytesFrom(prevEnd, to);
                const r = yield* hasher
                  .hashPart(bytes, {
                    base: prevEnd,
                    remaining: count - staged,
                    ...scanLimits,
                  })
                  .pipe(Effect.mapError(asIngest));
                return { bytes, base: prevEnd, r: keepBelow(r, chunkEnd) };
              });
            if (result.firstOffset < 0) {
              // No boundary in this chunk (tiny, or inside entries as large
              // as a chunk): walk it entry by entry from the settled
              // boundary. Waiting for a later chunk's boundary instead would
              // hold every byte in between — and stall the producer, which
              // reads only so far past the settled boundary.
              if (speculative === undefined && prevEnd < chunkEnd && staged < count) {
                speculative = yield* startSpeculation(prevEnd);
              }
              while (speculative !== undefined && !speculative.streamed) {
                const sp = yield* Fiber.join(speculative.fiber);
                const start = speculative.start;
                speculative = undefined;
                if (sp.r.count !== 1 || start !== prevEnd) break;
                staged += yield* stageResult(sp.bytes, start, sp.r);
                settle(sp.r.consumedTo);
                if (prevEnd < chunkEnd && staged < count) {
                  speculative = yield* startSpeculation(prevEnd);
                }
              }
              continue;
            }
            if (speculative !== undefined) {
              const sp = yield* Fiber.join(speculative.fiber);
              const start = speculative.start;
              speculative = undefined;
              if (sp.r.count === 1 && start === prevEnd && sp.r.consumedTo <= result.firstOffset) {
                staged += yield* stageResult(sp.bytes, start, sp.r);
                settle(sp.r.consumedTo);
              }
              // Otherwise the boundary is suspect: the paths below rescan.
            }
            if (current.base <= 12 && result.firstOffset !== 12) {
              const again = yield* sequential();
              staged += yield* stageResult(again.bytes, again.base, again.r);
              settle(again.r.consumedTo);
              continue;
            }
            if (result.firstOffset < prevEnd) {
              // Resync landed inside an already-settled entry: rescan.
              const again = yield* sequential();
              staged += yield* stageResult(again.bytes, again.base, again.r);
              settle(again.r.consumedTo);
              continue;
            }
            if (result.firstOffset > prevEnd) {
              yield* trace(`  region [${prevEnd}, ${result.firstOffset})`);
              regionCalls += 1;
              const region = bytesFrom(prevEnd, Math.min(result.firstOffset + 64, chunkEnd));
              const scanned = yield* hasher
                .hashPart(region, {
                  base: prevEnd,
                  remaining: count - staged,
                  ...scanLimits,
                })
                .pipe(Effect.mapError(asIngest));
              const ends =
                scanned.entries.some((e) => e.dataOffset + e.span === result.firstOffset) ||
                scanned.unresolved.some((u) => u.dataOffset + u.span === result.firstOffset);
              yield* trace(
                `  region scan count=${scanned.count} consumedTo=${scanned.consumedTo} ends=${ends}`,
              );
              if (!ends) {
                yield* trace(`  → sequential fallback`);
                const again = yield* sequential();
                staged += yield* stageResult(again.bytes, again.base, again.r);
                settle(again.r.consumedTo);
                continue;
              }
              staged += yield* stageResult(region, prevEnd, keepBelow(scanned, result.firstOffset));
            }
            staged += yield* stageResult(current.payload, current.base, result);
            settle(result.consumedTo);
            if (prevEnd < chunkEnd && staged < count) {
              speculative = yield* startSpeculation(prevEnd);
            }
          }
          // A straddler still pending at the end (the last parts held no
          // boundary): settle it before the tail scan.
          if (speculative !== undefined) {
            const sp = yield* Fiber.join(speculative.fiber);
            const start = speculative.start;
            speculative = undefined;
            if (sp.r.count === 1 && start === prevEnd) {
              staged += yield* stageResult(sp.bytes, start, sp.r);
              settle(sp.r.consumedTo);
            }
          }
          return { staged, prevEnd };
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              window.finish();
              room.notify();
            }),
          ),
        );
        const consumer = yield* Effect.forkChild(consume);
        yield* produce;
        if (pumpDebug) {
          yield* Effect.log(
            `[pump] body ended at +${(yield* Clock.currentTimeMillis) - pumpStarted}ms`,
          );
        }
        phases.upload = (yield* Clock.currentTimeMillis) - pumpStarted;
        const settledScan = yield* Fiber.join(consumer);
        let staged = settledScan.staged;
        let prevEnd = settledScan.prevEnd;
        // The tail: chunks too small to hold two whole entries report no
        // boundary, so entries after the last settled boundary may remain.
        // Scan that final region sequentially (it ends at the trailer).
        if (staged < count) {
          const last = chunks[chunks.length - 1];
          if (last !== undefined) {
            const to = last.end;
            if (to > prevEnd) {
              const bytes = bytesFrom(prevEnd, to);
              const r = yield* hasher
                .hashPart(bytes, {
                  base: prevEnd,
                  remaining: count - staged,
                  ...scanLimits,
                })
                .pipe(Effect.mapError(asIngest));
              staged += yield* stageResult(bytes, prevEnd, r);
              prevEnd = r.consumedTo;
            }
          }
        }
        const consumedTo = prevEnd;
        phases.scan = (yield* Clock.currentTimeMillis) - pumpStarted;
        phases.chunks = chunks.length;
        phases.regions = regionCalls;
        phases.entries = index.size;
        // Nothing reads the payloads from here on when the body spilled.
        if (spilling) for (const c of chunks) c.payload = EMPTY_BYTES;
        if (staged !== count) {
          return yield* PackIngestError.make({
            reason: `pack declared ${count} entries, scanned ${staged}`,
          });
        }
        const total =
          source.awaitEnd === undefined
            ? source.size
            : yield* source.awaitEnd.pipe(Effect.mapError(asIngest));
        if (consumedTo !== total - 20) {
          return yield* PackIngestError.make({
            reason: `pack has ${total - 20 - consumedTo} unconsumed bytes after ${count} entries`,
          });
        }
        // Everything read so far went through `feed`; the last part's
        // bytes did too, so the lag now holds the trailer.
        if (lag.length !== 20) {
          return yield* PackIngestError.make({
            reason: "truncated pack trailer",
          });
        }
        const expected = bytesToHex(lag);
        const actual = trailerSha.digestHex();
        if (expected !== actual) {
          return yield* PackIngestError.make({
            reason: `pack checksum mismatch: expected ${expected}, got ${actual}`,
          });
        }
        // Settle the spill now, before the rounds: they read the deltas and
        // their bases back from the completed wire pack by range.
        yield* flushMaterial();
        if (upload !== undefined && spill !== undefined) {
          const settled = upload;
          const uploaded: Array<UploadedPart> = [];
          for (const part of parts) uploaded.push(yield* part);
          parts.length = 0;
          yield* settled.complete(uploaded).pipe(
            Effect.mapError((error) =>
              PackIngestError.make({
                reason: `spill complete: ${error.reason}`,
              }),
            ),
            Effect.provide(RuntimeContext.phantom),
          );
          spill.feeder.setFallback(
            blobRandomAccess({
              blobs: spill.blobs,
              key: spill.key,
              size: yield* spill.feeder.source.awaitEnd.pipe(Effect.mapError(asIngest)),
            }),
          );
          parkedKey = spill.key;
        }
        // Cross-part and thin deltas (DESIGN §22.20): resolved depth-first
        // from each base, as git's index-pack does. A base is read once, its
        // delta children are applied while its content is in hand, and each
        // child's content stays on the stack for its own children — so no
        // resolved object is written and read back to serve as a base, and
        // there are no rounds. Deltas come from the scan's arena (or by
        // range for what it did not keep); bases by coalesced ranged reads
        // in storage order, one batch read ahead of the one resolving.
        const deltasStarted = yield* Clock.currentTimeMillis;
        resolving = true;
        const unresolvedCount = unresolvedIndex.length;
        phases.unresolved = unresolvedCount;
        phases.retainedDeltaBytes = arenaBytes;
        let rangeReads = 0;
        /** Reads `ranges` of `key` (or of the pack, unspilled), coalescing neighbours. */
        const readRanges = (key: string | undefined, ranges: ReadonlyArray<RangeRequest>) =>
          Effect.gen(function* () {
            if (key === undefined) {
              for (const r of ranges) {
                const bytes = readSpan?.(r.at, r.length) ?? (yield* source.read(r.at, r.length));
                r.put(Uint8Array.from(bytes));
              }
              return;
            }
            yield* Effect.forEach(
              coalesceRanges(ranges, { gapBytes: RANGE_GAP_BYTES, maxBytes: RANGE_READ_BYTES }),
              (g) =>
                Effect.gen(function* () {
                  rangeReads += 1;
                  const body = yield* spill!.blobs
                    .get(key, { offset: g.start, length: g.end - g.start })
                    .pipe(
                      Effect.mapError((error) =>
                        PackIngestError.make({ reason: `read ${key}: ${error.reason}` }),
                      ),
                      Effect.provide(RuntimeContext.phantom),
                    );
                  if (body === null) {
                    return yield* PackIngestError.make({ reason: `missing ${key}` });
                  }
                  const bytes = yield* body.bytes.pipe(
                    Effect.mapError((error) =>
                      PackIngestError.make({ reason: `read ${key}: ${error.reason}` }),
                    ),
                  );
                  for (const r of g.items) {
                    r.put(bytes.slice(r.at - g.start, r.at - g.start + r.length));
                  }
                }),
              { concurrency: RANGE_READ_CONCURRENCY, discard: true },
            );
          });
        const wireKey = spilling && spill !== undefined ? spill.key : undefined;
        const wireAt = (at: number) => (wireKey === undefined ? at : at + spill!.packStart);
        // ── the delta forest: children by base ──
        // OFS bases and REF bases already identified are linked now; a REF
        // base that is itself an unresolved delta is matched when its oid
        // appears, and one that is in no entry is a live (thin) base.
        const firstChild = new Int32Array(index.size).fill(-1);
        const nextSibling = new Int32Array(unresolvedCount).fill(-1);
        const isUnresolved = new Uint8Array(index.size);
        const waiting = new Map<string, Array<number>>();
        const link = (parent: number, pos: number) => {
          nextSibling[pos] = firstChild[parent]!;
          firstChild[parent] = pos;
        };
        for (let pos = 0; pos < unresolvedCount; pos++) isUnresolved[unresolvedIndex[pos]!] = 1;
        for (let pos = unresolvedCount - 1; pos >= 0; pos--) {
          const at = unresolvedBase[pos]!;
          if (at >= 0) {
            const parent = index.atOffset(at);
            if (parent < 0) {
              return yield* PackIngestError.make({
                reason: `delta at ${index.offsets[unresolvedIndex[pos]!]} has no base entry at ${at}`,
              });
            }
            link(parent, pos);
            continue;
          }
          const oid = unresolvedOid.get(pos)!;
          const parent = index.withOid(oid);
          if (parent >= 0) {
            link(parent, pos);
            continue;
          }
          const list = waiting.get(oid);
          if (list === undefined) waiting.set(oid, [pos]);
          else list.push(pos);
        }
        // Deltas the arena did not keep, read for the batch that needs them.
        const fetched = new Map<number, Uint8Array>();
        const deltaOf = (pos: number) =>
          Effect.gen(function* () {
            const slab = retainedSlab[pos]!;
            const i = unresolvedIndex[pos]!;
            if (slab >= 0) {
              const at = retainedAt[pos]!;
              return arena[slab]!.subarray(at, at + index.spans[i]!);
            }
            const hit = fetched.get(pos);
            if (hit !== undefined) {
              // Used once (a re-derivation reads it again).
              fetched.delete(pos);
              return hit;
            }
            // Past what the batch read: this delta and the ones the walk
            // reaches next, in one set of coalesced reads.
            const ranges: Array<RangeRequest> = [];
            let bytes = 0;
            const want = (p: number) => {
              const j = unresolvedIndex[p]!;
              bytes += index.spans[j]!;
              ranges.push({
                at: wireAt(index.dataOffsets[j]!),
                length: index.spans[j]!,
                put: (b) => fetched.set(p, b),
              });
            };
            const visit = (start: number) => {
              const walk = start >= 0 ? [start] : [];
              while (walk.length > 0 && bytes < RESOLVE_BATCH_BYTES) {
                for (
                  let p = walk.pop()!;
                  p >= 0 && bytes < RESOLVE_BATCH_BYTES;
                  p = nextSibling[p]!
                ) {
                  if (retainedSlab[p]! < 0 && !fetched.has(p)) want(p);
                  const child = firstChild[unresolvedIndex[p]!]!;
                  if (child >= 0) walk.push(child);
                }
              }
            };
            want(pos);
            visit(firstChild[i]!);
            for (let k = stack.length - 1; k >= 0 && bytes < RESOLVE_BATCH_BYTES; k--) {
              visit(stack[k]!.next);
            }
            yield* readRanges(wireKey, ranges);
            const read = fetched.get(pos)!;
            fetched.delete(pos);
            return read;
          });
        // ── resolution ──
        let resolvedCount = 0;
        let sinceYield = 0;
        let pendingOut: Array<Incoming> = [];
        let pendingOutBytes = 0;
        const flushOut = Effect.suspend(() => {
          if (pendingOut.length === 0) return Effect.void;
          const out = pendingOut;
          pendingOut = [];
          pendingOutBytes = 0;
          return stage(out);
        });
        interface Frame {
          /** Entry index; -1 for a live base. */
          readonly entry: number;
          /** Unresolved position; -1 for the root. */
          readonly pos: number;
          readonly type: ObjectType;
          content: Uint8Array | undefined;
          /** Next static child (a position, or -1). */
          next: number;
          /** REF children matched by oid once the frame's object was known. */
          refs: Array<number> | undefined;
          refAt: number;
        }
        const stack: Array<Frame> = [];
        let stackBytes = 0;
        const holdContent = (frame: Frame, content: Uint8Array) => {
          // Drop the frames needed last (the bottom) until this one fits;
          // they are re-derived when the walk returns to them.
          for (
            let k = 0;
            stackBytes + content.length > RESOLVE_STACK_BYTES && k < stack.length;
            k++
          ) {
            const f = stack[k]!;
            if (f === frame || f.content === undefined) continue;
            stackBytes -= f.content.length;
            f.content = undefined;
          }
          frame.content = content;
          stackBytes += content.length;
        };
        const releaseFrame = (frame: Frame) => {
          if (frame.content !== undefined) stackBytes -= frame.content.length;
          frame.content = undefined;
        };
        const inflateDelta = (pos: number) =>
          Effect.gen(function* () {
            const zdelta = yield* deltaOf(pos);
            return yield* Zlib.inflateTransient(zdelta).pipe(Effect.mapError(asIngest));
          });
        // A leaf blob's result is only hashed and compressed, so it goes
        // into one reused buffer instead of a fresh allocation per object:
        // the resolution is a tight loop, and dead buffers count against
        // the isolate until a collection frees them (DESIGN §22.20).
        let reuse = new Uint8Array(0);
        const reuseFor = (size: number): Uint8Array | undefined => {
          if (size > RESOLVE_REUSE_BYTES) return undefined;
          if (reuse.length < size) {
            reuse = new Uint8Array(
              Math.min(RESOLVE_REUSE_BYTES, Math.max(size, 2 * reuse.length, 65536)),
            );
          }
          return reuse;
        };
        const apply = (base: Uint8Array, delta: Uint8Array, pos: number, into?: Uint8Array) =>
          applyDelta(base, delta, into).pipe(
            Effect.mapError((error) =>
              PackIngestError.make({
                reason: `delta at ${index.offsets[unresolvedIndex[pos]!]}: ${error.reason}`,
              }),
            ),
          );
        /** The content of stack frame `k`, re-derived when it was dropped. */
        const contentAt = (k: number, root: () => Effect.Effect<Uint8Array, PackIngestError>) =>
          Effect.gen(function* () {
            const have = stack[k]!.content;
            if (have !== undefined) return have;
            let j = k;
            while (j >= 0 && stack[j]!.content === undefined) j--;
            let content = j >= 0 ? stack[j]!.content! : yield* root();
            for (let m = Math.max(j, 0) + 1; m <= k; m++) {
              const pos = stack[m]!.pos;
              content = yield* apply(content, yield* inflateDelta(pos), pos);
            }
            holdContent(stack[k]!, content);
            return content;
          });
        const nextChild = (frame: Frame): number => {
          if (frame.next >= 0) {
            const pos = frame.next;
            frame.next = nextSibling[pos]!;
            return pos;
          }
          if (frame.refs !== undefined && frame.refAt < frame.refs.length) {
            return frame.refs[frame.refAt++]!;
          }
          return -1;
        };
        /** Resolves every delta below one base, depth-first. */
        const resolveFrom = (
          rootFrame: Frame,
          root: () => Effect.Effect<Uint8Array, PackIngestError>,
        ) =>
          Effect.gen(function* () {
            stack.push(rootFrame);
            while (stack.length > 0) {
              const top = stack[stack.length - 1]!;
              const pos = nextChild(top);
              if (pos < 0) {
                releaseFrame(stack.pop()!);
                continue;
              }
              const i = unresolvedIndex[pos]!;
              const delta = yield* inflateDelta(pos);
              const base = yield* contentAt(stack.length - 1, root);
              // A blob with no children here: its content is not kept.
              const leafBlob = top.type === ObjectType.blob && firstChild[i]! < 0;
              let content = yield* apply(
                base,
                delta,
                pos,
                leafBlob ? reuseFor(deltaResultSize(delta)) : undefined,
              );
              if (content.length > MAX_OBJECT_SIZE) {
                return yield* PackIngestError.make({
                  reason: packParserReason({
                    _tag: "ObjectTooLargeError",
                    size: content.length,
                    limit: MAX_OBJECT_SIZE,
                  }),
                });
              }
              // The base's last child: its content is not needed again.
              if (top.next < 0 && (top.refs === undefined || top.refAt >= top.refs.length)) {
                releaseFrame(top);
              }
              const type = top.type;
              const oid = hashObjectSync(type, content);
              index.identify(i, oid, type);
              index.locate(i, LocPending);
              const zdata = yield* Zlib.deflate(content, RESOLVED_ZLIB_LEVEL).pipe(
                Effect.mapError(asIngest),
              );
              resolvedCount += 1;
              pendingOut.push({
                oid,
                type,
                size: content.length,
                zdata,
                span: index.spans[i]!,
                dataOffset: index.dataOffsets[i]!,
                fromDelta: true,
                content: type === ObjectType.blob ? undefined : content,
              });
              pendingOutBytes += zdata.length;
              if (pendingOut.length >= 256 || pendingOutBytes >= RESOLVE_OUT_BYTES) {
                yield* flushOut;
              }
              const refs = waiting.get(oid);
              if (refs !== undefined) {
                waiting.delete(oid);
                // A REF child after all: it needs a content of its own.
                if (content.buffer === reuse.buffer) content = Uint8Array.from(content);
              }
              if (firstChild[i]! >= 0 || refs !== undefined) {
                if (stack.length >= MAX_RESOLVE_DEPTH) {
                  return yield* PackIngestError.make({
                    reason: `delta chain deeper than ${MAX_RESOLVE_DEPTH}`,
                  });
                }
                const frame: Frame = {
                  entry: i,
                  pos,
                  type,
                  content: undefined,
                  next: firstChild[i]!,
                  refs,
                  refAt: 0,
                };
                stack.push(frame);
                holdContent(frame, content);
              }
              // Return to the event loop now and then: the writes and the
              // next batch's reads progress meanwhile.
              sinceYield += content.length + zdata.length + 4096;
              if (sinceYield >= RESOLVE_YIELD_BYTES) {
                sinceYield = 0;
                yield* yieldToLoop;
              }
            }
          });
        // Bases in the pack (or in this ingest's resolved objects) with
        // children, in storage order so their reads coalesce.
        const roots: Array<number> = [];
        for (let e = 0; e < index.size; e++) {
          if (firstChild[e]! >= 0 && isUnresolved[e] === 0) roots.push(e);
        }
        const storageKey = (e: number) =>
          index.loc[e] === LocBlob ? index.locKey[e]! + 1 : index.loc[e] === LocWire ? 0 : -1;
        const storageAt = (e: number) =>
          index.loc[e] === LocBlob ? index.locOffset[e]! : index.dataOffsets[e]!;
        roots.sort((a, b) => storageKey(a) - storageKey(b) || storageAt(a) - storageAt(b));
        const storedLength = (e: number) =>
          index.loc[e] === LocBlob ? index.locLength[e]! : index.spans[e]!;
        /** Reads one batch of roots' stored bytes, and the deltas below them the arena lacks. */
        const fetchBatch = (from: number) =>
          Effect.gen(function* () {
            const bytes = new Map<number, Uint8Array>();
            const deltas = new Map<number, Uint8Array>();
            const wire: Array<RangeRequest> = [];
            const byKey = new Map<number, Array<RangeRequest>>();
            let budget = 0;
            let k = from;
            for (; k < roots.length && (k === from || budget < RESOLVE_BATCH_BYTES); k++) {
              const e = roots[k]!;
              const loc = index.loc[e];
              if (loc === LocMemory) continue;
              const put = (b: Uint8Array) => bytes.set(e, b);
              budget += storedLength(e);
              if (loc === LocWire) {
                wire.push({ at: wireAt(index.dataOffsets[e]!), length: index.spans[e]!, put });
              } else if (loc === LocBlob) {
                const keyIndex = index.locKey[e]!;
                let list = byKey.get(keyIndex);
                if (list === undefined) byKey.set(keyIndex, (list = []));
                list.push({ at: index.locOffset[e]!, length: index.locLength[e]!, put });
              } else {
                return yield* PackIngestError.make({
                  reason: `delta base ${index.oid(e)} has no readable bytes`,
                });
              }
              // The deltas below it that the arena did not keep, up to the
              // batch's budget: a base with more children leaves the rest to
              // `deltaOf`, which reads them as the walk reaches them.
              const walk: Array<number> = [firstChild[e]!];
              while (walk.length > 0 && budget < 2 * RESOLVE_BATCH_BYTES) {
                let pos = walk.pop()!;
                for (; pos >= 0 && budget < 2 * RESOLVE_BATCH_BYTES; pos = nextSibling[pos]!) {
                  const at = pos;
                  const i = unresolvedIndex[at]!;
                  if (retainedSlab[at]! < 0) {
                    budget += index.spans[i]!;
                    wire.push({
                      at: wireAt(index.dataOffsets[i]!),
                      length: index.spans[i]!,
                      put: (b) => deltas.set(at, b),
                    });
                  }
                  if (firstChild[i]! >= 0) walk.push(firstChild[i]!);
                }
              }
            }
            const reads: Array<Effect.Effect<void, PackIngestError | StoreError>> = [
              readRanges(wireKey, wire),
            ];
            for (const [keyIndex, list] of byKey) {
              reads.push(
                Effect.gen(function* () {
                  const writing = materialWrites[keyIndex];
                  if (writing !== undefined) yield* Fiber.join(writing);
                  yield* readRanges(materialKeys[keyIndex]!, list);
                }),
              );
            }
            yield* Effect.all(reads, { concurrency: "unbounded", discard: true });
            return { from, to: k, bytes, deltas };
          });
        let batch = roots.length > 0 ? yield* Effect.forkChild(fetchBatch(0)) : undefined;
        while (batch !== undefined) {
          const { from, to, bytes, deltas } = yield* Fiber.join(batch);
          batch = to < roots.length ? yield* Effect.forkChild(fetchBatch(to)) : undefined;
          fetched.clear();
          for (const [pos, b] of deltas) fetched.set(pos, b);
          for (let k = from; k < to; k++) {
            const e = roots[k]!;
            const memory = index.loc[e] === LocMemory ? pinned.get(e) : undefined;
            const stored = memory ?? { bytes: bytes.get(e)!, isContent: false };
            const root = () =>
              stored.isContent
                ? Effect.succeed(stored.bytes)
                : Zlib.inflate(stored.bytes).pipe(Effect.mapError(asIngest));
            const frame: Frame = {
              entry: e,
              pos: -1,
              type: index.types[e] as ObjectType,
              content: undefined,
              next: firstChild[e]!,
              refs: undefined,
              refAt: 0,
            };
            yield* resolveFrom(frame, root);
          }
        }
        fetched.clear();
        // Thin bases: REF deltas on objects the repository already has.
        while (waiting.size > 0) {
          let progressed = false;
          for (const oid of waiting.keys()) {
            const refs = waiting.get(oid);
            if (refs === undefined) continue;
            const found = yield* store.readBase(oid as Oid);
            if (found === undefined) continue;
            waiting.delete(oid);
            progressed = true;
            const frame: Frame = {
              entry: -1,
              pos: -1,
              type: found.type,
              content: undefined,
              next: -1,
              refs,
              refAt: 0,
            };
            yield* resolveFrom(frame, () => Effect.succeed(found.content));
          }
          if (!progressed) break;
        }
        yield* flushOut;
        phases.rangeReads = rangeReads;
        if (resolvedCount !== unresolvedCount) {
          return yield* PackIngestError.make({
            reason: `delta base not found for ${unresolvedCount - resolvedCount} entries`,
          });
        }
        arena.length = 0;
        phases.deltas = (yield* Clock.currentTimeMillis) - deltasStarted;
        yield* flushMaterial();
        yield* flush();
        const writesStarted = yield* Clock.currentTimeMillis;
        for (const fiber of materialWrites) {
          if (fiber !== undefined) yield* Fiber.join(fiber);
        }
        phases.resolvedPack = (yield* Clock.currentTimeMillis) - writesStarted;
        return { count };
      }).pipe(
        // A failed ingest must not leave a dangling multipart upload —
        // R2 bills incomplete uploads until aborted or lifecycle-expired.
        Effect.onError(() =>
          Effect.suspend(() =>
            upload === undefined || parkedKey !== undefined
              ? Effect.void
              : upload.abort.pipe(Effect.provide(RuntimeContext.phantom)),
          ).pipe(Effect.ignore),
        ),
        Effect.onError(() =>
          Effect.suspend(() =>
            resolvedKeys.length === 0 || options.spill === undefined
              ? Effect.void
              : options.spill.blobs
                  .delete([...resolvedKeys])
                  .pipe(Effect.provide(RuntimeContext.phantom)),
          ).pipe(Effect.ignore),
        ),
        // Scratch bases are only for this ingest.
        Effect.ensuring(
          Effect.suspend(() =>
            scratchKeys.length === 0 || options.spill === undefined
              ? Effect.void
              : options.spill.blobs
                  .delete([...scratchKeys])
                  .pipe(Effect.provide(RuntimeContext.phantom)),
          ).pipe(Effect.ignore),
        ),
      );

    const summary =
      options.hasher !== undefined
        ? yield* pumpThroughHasher(options.hasher)
        : yield* PackParser.ingestPack({
            source,
            store,
            maxObjectSize: MAX_OBJECT_SIZE,
            phases,
            sink: (entry) => stage([entry]),
            sinkBatch: stage,
          }).pipe(
            Effect.mapError((error) =>
              error._tag === "StoreError" || error._tag === "PackIngestError"
                ? error
                : PackIngestError.make({ reason: packParserReason(error) }),
            ),
          );

    yield* flush();
    if (store.settle !== undefined) {
      const at = yield* Effect.sync(() => performance.now());
      yield* store.settle;
      stageMs += yield* Effect.sync(() => performance.now() - at);
    }

    return {
      stageMs,
      phases,
      promoted,
      parkedKey,
      resolvedKey,
      objectCount: summary.count,
      // The parser verifies the trailer itself; the checksum is not used
      // downstream, so it is not re-derived here.
      packSha: "",
      commits,
      // The connectivity check (DESIGN §22.14) needs only the edges that
      // leave the push: everything staged here is known present.
      referenced: Array.from(referenced.oids()).filter((oid) => !isStaged(oid)) as Array<Oid>,
      referencedParents: Array.from(referencedParents.oids()).filter(
        (oid) => !isStaged(oid),
      ) as Array<Oid>,
    } satisfies IngestResult;
  });

/** Renders a `PackParser` failure as an in-band `unpack <reason>` string. */
const packParserReason = (error: {
  readonly _tag: string;
  readonly reason?: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly baseOid?: string;
  readonly size?: number;
  readonly limit?: number;
}): string => {
  switch (error._tag) {
    case "PackChecksumMismatch":
      return "pack checksum mismatch";
    case "MissingDeltaBaseError":
      return `missing delta base ${error.baseOid ?? ""}`.trim();
    case "ObjectTooLargeError":
      return `object too large (${error.size ?? 0} > ${error.limit ?? 0})`;
    default:
      return error.reason ?? error._tag;
  }
};

export const ingestPack = (
  pack: Uint8Array,
  options: Omit<IngestOptions, "store"> & { readonly store: ObjectStore },
): Effect.Effect<IngestResult, PackIngestError | StoreError> =>
  Effect.gen(function* () {
    const { store, pushId } = options;
    if (pack.length < 12 + 20) {
      return yield* PackIngestError.make({ reason: "pack too small" });
    }
    if (pack[0] !== 0x50 || pack[1] !== 0x41 || pack[2] !== 0x43 || pack[3] !== 0x4b) {
      return yield* PackIngestError.make({ reason: "bad pack signature" });
    }
    const view = new DataView(pack.buffer, pack.byteOffset, pack.byteLength);
    const version = view.getUint32(4);
    if (version !== 2) {
      return yield* PackIngestError.make({
        reason: `unsupported pack version ${version}`,
      });
    }
    const count = view.getUint32(8);

    // Trailer verification first — cheap, and everything after assumes an
    // intact buffer.
    const trailer = bytesToHex(pack.subarray(pack.length - 20));
    const sha = makeSha1();
    sha.update(pack.subarray(0, pack.length - 20));
    const actual = sha.digestHex();
    if (actual !== trailer) {
      return yield* PackIngestError.make({ reason: "pack checksum mismatch" });
    }

    const cache = makeContentCache(CACHE_BUDGET);
    const entries: Array<RawEntry> = [];
    const byOffset = new Map<number, RawEntry>();
    const byOid = new Map<Oid, RawEntry>();

    const commits: Array<StagedCommitInfo> = [];
    const referenced = new Set<Oid>();
    const referencedParents = new Set<Oid>();

    /** Record graph facts + referenced edges for a resolved object. */
    const recordObject = Effect.fn(function* (oid: Oid, type: ObjectType, content: Uint8Array) {
      switch (type) {
        case ObjectType.commit: {
          const parsed = yield* parseCommit(content).pipe(
            Effect.mapError((error) =>
              PackIngestError.make({
                reason: `bad commit ${oid}: ${error.reason}`,
              }),
            ),
          );
          commits.push({
            oid,
            tree: parsed.tree,
            parents: parsed.parents,
            commitTime: parsed.committer.when,
          });
          referenced.add(parsed.tree);
          for (const parent of parsed.parents) {
            referencedParents.add(parent);
          }
          return;
        }
        case ObjectType.tree: {
          const parsed = yield* parseTree(content).pipe(
            Effect.mapError((error) =>
              PackIngestError.make({
                reason: `bad tree ${oid}: ${error.reason}`,
              }),
            ),
          );
          for (const entry of parsed) {
            if (treeEntryKind(entry.mode) !== "commit") {
              referenced.add(entry.oid);
            }
          }
          return;
        }
        case ObjectType.tag: {
          const parsed = yield* parseTag(content).pipe(
            Effect.mapError((error) =>
              PackIngestError.make({
                reason: `bad tag ${oid}: ${error.reason}`,
              }),
            ),
          );
          referenced.add(parsed.object);
          return;
        }
        case ObjectType.blob:
          return;
      }
    });

    const stage = Effect.fn(function* (
      oid: Oid,
      type: ObjectType,
      content: Uint8Array,
      zdata: Uint8Array,
    ) {
      const staged: StagedObject = {
        oid,
        type,
        size: content.length,
        zdata,
      };
      yield* store.insertStaged(pushId, staged);
      yield* recordObject(oid, type, content);
    });

    // ── Pass 1: scan entries, stage non-deltas verbatim ─────────────────────
    let offset = 12;
    const zlibToIngest = (error: Zlib.ZlibError): PackIngestError =>
      PackIngestError.make({ reason: error.reason });

    for (let i = 0; i < count; i++) {
      const entryStart = offset;
      const header = yield* Effect.try({
        try: () => decodeTypeSize(pack, offset),
        catch: (error) => PackIngestError.make({ reason: `entry ${i}: ${String(error)}` }),
      });
      if (!isDeltaType(header.type)) {
        if (header.size > MAX_OBJECT_SIZE) {
          return yield* PackIngestError.make({ reason: "object too large" });
        }
        const inflated = yield* Zlib.inflateEntry(pack, header.next, {
          maxOutput: header.size,
        }).pipe(Effect.mapError(zlibToIngest));
        if (inflated.content.length !== header.size) {
          return yield* PackIngestError.make({
            reason: `entry ${i}: size mismatch (${inflated.content.length} != ${header.size})`,
          });
        }
        const type = header.type as ObjectType;
        const oid = yield* hashObject(type, inflated.content);
        const zdata = pack.subarray(header.next, header.next + inflated.bytesConsumed);
        const entry: RawEntry = {
          offset: entryStart,
          kind: "object",
          type,
          declaredSize: header.size,
          zstart: header.next,
          zlen: inflated.bytesConsumed,
          baseOffset: undefined,
          baseOid: undefined,
          oid,
          resolvedType: type,
        };
        entries.push(entry);
        byOffset.set(entryStart, entry);
        byOid.set(oid, entry);
        cache.set(oid, inflated.content);
        yield* stage(oid, type, inflated.content, zdata);
        offset = header.next + inflated.bytesConsumed;
      } else {
        let zstart = header.next;
        let baseOffset: number | undefined;
        let baseOid: Oid | undefined;
        if (header.type === 6) {
          const decoded = yield* Effect.try({
            try: () => decodeOfsDeltaOffset(pack, header.next),
            catch: (error) => PackIngestError.make({ reason: `entry ${i}: ${String(error)}` }),
          });
          baseOffset = entryStart - decoded.value;
          if (baseOffset < 12) {
            return yield* PackIngestError.make({
              reason: `entry ${i}: ofs-delta base offset out of range`,
            });
          }
          zstart = decoded.next;
        } else {
          if (header.next + 20 > pack.length) {
            return yield* PackIngestError.make({
              reason: `entry ${i}: truncated ref-delta base id`,
            });
          }
          baseOid = bytesToHex(pack.subarray(header.next, header.next + 20));
          zstart = header.next + 20;
        }
        const inflated = yield* Zlib.inflateEntry(pack, zstart, {
          maxOutput: header.size,
        }).pipe(Effect.mapError(zlibToIngest));
        const entry: RawEntry = {
          offset: entryStart,
          kind: header.type === 6 ? "ofs" : "ref",
          type: undefined,
          declaredSize: header.size,
          zstart,
          zlen: inflated.bytesConsumed,
          baseOffset,
          baseOid,
          oid: undefined,
          resolvedType: undefined,
        };
        entries.push(entry);
        byOffset.set(entryStart, entry);
        offset = zstart + inflated.bytesConsumed;
      }
      if (offset > pack.length - 20) {
        return yield* PackIngestError.make({
          reason: `entry ${i}: pack truncated`,
        });
      }
    }
    if (offset !== pack.length - 20) {
      return yield* PackIngestError.make({
        reason: "trailing garbage between entries and pack trailer",
      });
    }

    // ── Pass 2: resolve deltas (bases may chain; thin bases from store) ─────
    const contentOf = (
      entry: RawEntry,
      depth: number,
    ): Effect.Effect<
      { readonly content: Uint8Array; readonly type: ObjectType },
      PackIngestError | StoreError
    > =>
      Effect.gen(function* () {
        if (depth > MAX_DELTA_DEPTH) {
          return yield* PackIngestError.make({ reason: "delta chain too deep" });
        }
        if (entry.oid !== undefined && entry.resolvedType !== undefined) {
          const cached = cache.get(entry.oid);
          if (cached !== undefined) {
            return { content: cached, type: entry.resolvedType };
          }
        }
        if (entry.kind === "object") {
          const inflated = yield* Zlib.inflateEntry(pack, entry.zstart, {
            maxOutput: entry.declaredSize,
          }).pipe(Effect.mapError(zlibToIngest));
          if (entry.oid !== undefined) cache.set(entry.oid, inflated.content);
          return { content: inflated.content, type: entry.type! };
        }
        // delta — resolve the base first
        const resolveBase = Effect.gen(function* () {
          if (entry.kind === "ofs") {
            const baseEntry = byOffset.get(entry.baseOffset!);
            if (baseEntry === undefined) {
              return yield* PackIngestError.make({
                reason: "ofs-delta base is not an entry boundary",
              });
            }
            return yield* contentOf(baseEntry, depth + 1);
          }
          const inPack = byOid.get(entry.baseOid!);
          if (inPack !== undefined) {
            return yield* contentOf(inPack, depth + 1);
          }
          // Thin base: must exist in the live store.
          const meta = yield* store.getMeta(entry.baseOid!);
          if (meta === undefined) {
            return yield* PackIngestError.make({
              reason: `missing thin-pack base ${entry.baseOid}`,
            });
          }
          if (meta.size > MAX_OBJECT_SIZE) {
            return yield* PackIngestError.make({ reason: "object too large" });
          }
          const content = yield* store.readContent(entry.baseOid!);
          cache.set(entry.baseOid!, content);
          return { content, type: meta.type };
        });
        const base = yield* resolveBase;
        const delta = yield* Zlib.inflateEntry(pack, entry.zstart, {
          maxOutput: entry.declaredSize,
        }).pipe(Effect.mapError(zlibToIngest));
        const content = yield* applyDelta(base.content, delta.content).pipe(
          Effect.mapError((error) => PackIngestError.make({ reason: error.reason })),
        );
        if (content.length > MAX_OBJECT_SIZE) {
          return yield* PackIngestError.make({ reason: "object too large" });
        }
        return { content, type: base.type };
      });

    for (const entry of entries) {
      if (entry.kind === "object" || entry.oid !== undefined) continue;
      const resolved = yield* contentOf(entry, 0);
      const oid = yield* hashObject(resolved.type, resolved.content);
      entry.oid = oid;
      entry.resolvedType = resolved.type;
      byOid.set(oid, entry);
      cache.set(oid, resolved.content);
      const zdata = yield* Zlib.deflate(resolved.content).pipe(Effect.mapError(zlibToIngest));
      yield* stage(oid, resolved.type, resolved.content, zdata);
    }

    return {
      objectCount: count,
      packSha: trailer,
      commits,
      referenced: Array.from(referenced),
      referencedParents: Array.from(referencedParents),
    } satisfies IngestResult;
  });

// ─────────────────────────────────────────────────────────────────────────────
// Small shared helpers
// ─────────────────────────────────────────────────────────────────────────────

const asOid = (s: string): ApiOid => s as ApiOid;

/** A node of the merge-base paint walk's max-heap (gen desc, time desc). */
export interface WalkHeapNode {
  readonly oid: string;
  readonly gen: number;
  readonly time: number;
}

const heapBefore = (a: WalkHeapNode, b: WalkHeapNode): boolean =>
  a.gen !== b.gen ? a.gen > b.gen : a.time > b.time;

/** Pushes onto a binary max-heap keyed `(gen desc, commit_time desc)`. */
export const heapPush = (heap: Array<WalkHeapNode>, node: WalkHeapNode): void => {
  heap.push(node);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (!heapBefore(heap[i]!, heap[parent]!)) break;
    const tmp = heap[parent]!;
    heap[parent] = heap[i]!;
    heap[i] = tmp;
    i = parent;
  }
};

/** Pops the max node. Callers must check `heap.length > 0` first. */
export const heapPop = (heap: Array<WalkHeapNode>): WalkHeapNode => {
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let max = i;
      if (left < heap.length && heapBefore(heap[left]!, heap[max]!)) {
        max = left;
      }
      if (right < heap.length && heapBefore(heap[right]!, heap[max]!)) {
        max = right;
      }
      if (max === i) break;
      const tmp = heap[max]!;
      heap[max] = heap[i]!;
      heap[i] = tmp;
      i = max;
    }
  }
  return top;
};

/** Decompresses a request body when it is gzip (header or 1f8b sniff). */
export const gunzipIfNeeded = (
  body: Uint8Array,
  contentEncoding: string | undefined,
): Effect.Effect<Uint8Array, PackIngestError> => {
  const looksGzip = body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b;
  if (contentEncoding?.toLowerCase() !== "gzip" && !looksGzip) {
    return Effect.succeed(body);
  }
  if (!looksGzip) {
    // Content-Encoding claimed gzip but the magic disagrees — trust bytes.
    return Effect.succeed(body);
  }
  return Effect.tryPromise({
    try: () =>
      new Response(
        new Response(body as BodyInit).body!.pipeThrough(new DecompressionStream("gzip")),
      )
        .arrayBuffer()
        .then((buffer) => new Uint8Array(buffer)),
    catch: (error) =>
      PackIngestError.make({
        reason: `gzip decompression failed: ${error instanceof Error ? error.message : String(error)}`,
      }),
  });
};

const noCache = { "cache-control": "no-cache" } as const;

// ─────────────────────────────────────────────────────────────────────────────
// The Durable Object
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The per-repo Durable Object class (modular form). The runtime
 * implementation is {@link GitRepoLive}; the hosting Worker provides it via
 * `Effect.provide(GitRepoLive)` and consumers `yield* GitRepo` for the
 * namespace handle.
 */
export class GitRepo extends Cloudflare.DurableObject<GitRepo, GitRepoShape>()("GitRepo", {
  // Every tagged error the RPC surface can fail with: the calling Worker
  // reconstructs real class instances from the RPC wire (see the
  // `DurableObjectProps.errors` doc), so catchTag/instanceof/HttpApi
  // encoding all see the classes the DO actually failed with.
  errors: [
    ReadOnlyRepo,
    RepoNotFound,
    RefNotFound,
    RefConflict,
    ObjectNotFound,
    WrongObjectType,
    NoMergeBase,
    PullNotFound,
    PullExists,
    PullStateConflict,
    BranchMissing,
    NothingToMerge,
    MergeConflict,
    ValidationError,
    StoreError,
    PackIngestError,
    WireProtocolError,
  ],
}) {}

/**
 * A repository's RPC stub: {@link GitRepoShape} as the Worker calls it,
 * with `fetch` taking the request.
 */
export type RepoStub = ReturnType<Cloudflare.Workers.DurableObject<GitRepoShape>["getByName"]>;

/** What {@link RepoStore} provides: a repository's stub by id. */
export interface RepoStoreShape {
  /** The repository's stub, by its registry id (a ULID). */
  readonly getByName: (repoId: string) => RepoStub;
}

/**
 * `Git.RepoStore` — the repository block as a service: every route reaches
 * a repository through it. `ReposDurableObject` provides it over the
 * {@link GitRepo} Durable Object namespace. It is the seam for decorating
 * repositories (hook `commitPush`, `updateRef`, `mergePull` to observe ref
 * moves) or for implementing {@link GitRepoShape} over another store.
 *
 * @binding
 */
export class RepoStore extends Context.Service<RepoStore, RepoStoreShape>()(
  "alchemy/Git/RepoStore",
) {}

/**
 * The Repo DO implementation Layer. Requires the {@link BlobStore}
 * service (provide `Git.BlobStoreR2(yourBucket)` — or any other
 * implementation — in the same layer graph) and the {@link Registry}
 * namespace.
 */
export const GitRepoLive = GitRepo.make(
  Effect.gen(function* () {
    // ── Outer init: resolve bindings + namespaces (runs at plan time too) ──
    const state = yield* Cloudflare.DurableObjectState;
    // The building-blocks seam: bulk bytes live behind whatever BlobStore
    // the user's layer graph provides (R2 by default, S3, ...).
    const blobs: BlobStoreShape = yield* BlobStore;
    // The push pipeline's hasher (DESIGN §22.7): a self-binding fan-out in
    // production, in-process in tests without the binding.
    const registry = yield* RegistryStore;
    const selfNamespace = yield* Cloudflare.DurableObjectScope;
    // The self binding and internal secret: the bundle cut posts its plan to
    // the Worker's bundle route so deltification never runs on this DO
    // (DESIGN §22.19). Absent in hosts without GIT_WORKER_OPTIONS.
    const workerEnv = yield* Effect.serviceOption(WorkerEnvironment);
    const selfFetcher = Option.isSome(workerEnv)
      ? ((workerEnv.value as Record<string, unknown>)[HASHER_BINDING] as
          | { readonly fetch: (input: string, init?: RequestInit) => Promise<Response> }
          | undefined)
      : undefined;
    const internalSecret = yield* InternalSecret;

    return Effect.gen(function* () {
      // ── Inner init: per-instance construction (runtime only) ────────────
      const sql = makeSqlClient(state);
      yield* initRepoSchema(sql).pipe(Effect.orDie);

      // ── config helpers ───────────────────────────────────────────────────
      const getConfig = (key: string) =>
        sql
          .first<{ value: string }>(`SELECT value FROM config WHERE key = ?`, key)
          .pipe(Effect.map((row) => row?.value));

      const setConfig = (key: string, value: string) =>
        sql.run(
          `INSERT INTO config (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
          key,
          value,
        );

      /**
       * Repo metadata from the `config` table. The `objects` breakdown is
       * a GROUP BY over the whole `objects` table — on a large repo that
       * scan walks pages dense with inline zdata and was measured at
       * ~1.5 s per call (DESIGN §22). It is therefore opt-in: only the
       * REST repo-detail responses pay for it; the wire path, auth, and
       * every other caller get zeros there and never touch the table.
       */
      const readMetaWith = (
        withStats: boolean,
      ): Effect.Effect<RepoMetaData | undefined, StoreError> =>
        Effect.gen(function* () {
          // Only the keys read below: every RPC pays for this, and config
          // also holds large values (the bundle's ref list) nobody here reads.
          const rows = yield* sql.all<{ key: string; value: string }>(
            `SELECT key, value FROM config WHERE key IN (${META_CONFIG_KEYS.map(() => "?").join(", ")})`,
            ...META_CONFIG_KEYS,
          );
          const map = new Map(rows.map((row) => [row.key, row.value]));
          const repoId = map.get("repo_id");
          if (repoId === undefined) return undefined;
          const stats = withStats
            ? yield* sql.all<{
                bucket: string;
                n: number;
                bytes: number;
              }>(
                // Row-resident blobs are "loose" (awaiting compaction);
                // row-resident commits/trees/tags are "resident" — they stay
                // in SQLite for the life of the repo (Compact.ts BLOB_TYPE).
                `SELECT CASE WHEN location = 'row' AND type <> 3 THEN 'resident'
                             WHEN location = 'row' THEN 'loose'
                             ELSE location END AS bucket,
                        COUNT(*) AS n, COALESCE(SUM(zsize), 0) AS bytes
                   FROM objects WHERE ${LIVE_OBJECTS} GROUP BY bucket`,
              )
            : [];
          const byLocation = new Map(stats.map((row) => [row.bucket, row]));
          return {
            repoId,
            owner: map.get("owner") ?? "",
            name: map.get("name") ?? "",
            defaultBranch: map.get("default_branch") ?? "main",
            description: map.get("description") ?? null,
            readOnly: map.get("read_only") === "1",
            public: map.get("public") === "1",
            forkOf: map.get("fork_of") ?? null,
            status: (map.get("status") ?? "ready") as RepoStatus,
            createdAt: Number(map.get("created_at") ?? 0),
            lastPush:
              map.get("last_push") === undefined
                ? null
                : (JSON.parse(map.get("last_push")!) as PushStatsData),
            objects: {
              loose: byLocation.get("loose")?.n ?? 0,
              resident: byLocation.get("resident")?.n ?? 0,
              packed: byLocation.get("pack")?.n ?? 0,
              r2: byLocation.get("r2")?.n ?? 0,
              bytes: stats.reduce((sum, row) => sum + row.bytes, 0),
            },
          } satisfies RepoMetaData;
        });

      const readMeta = readMetaWith(false);
      const readMetaStats = readMetaWith(true);

      const requireFrom = (
        read: Effect.Effect<RepoMetaData | undefined, StoreError>,
      ): Effect.Effect<RepoMetaData, RepoNotFound | StoreError> =>
        read.pipe(
          Effect.flatMap((meta) =>
            meta === undefined
              ? Effect.fail(RepoNotFound.make({ owner: "", repo: "" }))
              : Effect.succeed(meta),
          ),
        );
      /** Cheap: config only. `objects` reads as zeros. */
      const requireMeta = requireFrom(readMeta);
      /** The REST detail shape, with the full objects aggregate. */
      const requireMetaStats = requireFrom(readMetaStats);

      /** The object store, keyed by the current repoId. */
      const storeFor = (repoId: string): ObjectStore => makeObjectStore({ sql, blobs, repoId });

      // ── refs ─────────────────────────────────────────────────────────────
      /** Peels a (possibly annotated-tag) oid to its final non-tag target. */
      const peelOid = (repoId: string, oid: Oid): Effect.Effect<Oid | undefined, StoreError> =>
        Effect.gen(function* () {
          const objects = storeFor(repoId);
          let current = oid;
          for (let hops = 0; hops < 16; hops++) {
            const meta = yield* objects.getMeta(current);
            if (meta === undefined) return undefined;
            if (meta.type !== ObjectType.tag) {
              return hops === 0 ? undefined : current;
            }
            const content = yield* objects.readContent(current);
            const parsed = yield* parseTag(content).pipe(
              Effect.mapError((error) => StoreError.make({ reason: error.reason })),
            );
            current = parsed.object;
          }
          return current;
        });

      /**
       * Resolves a refname (short or full) or 40-hex oid to an object oid.
       * Candidates for short names: `refs/heads/<name>`, `refs/tags/<name>`.
       * `undefined` means HEAD (the default branch).
       */
      const resolveRevision = Effect.fn(function* (defaultBranch: string, rev: string | undefined) {
        const refName = rev === undefined ? `refs/heads/${defaultBranch}` : rev;
        if (isOid(refName)) return refName;
        const candidates = refName.startsWith("refs/")
          ? [refName]
          : [`refs/heads/${refName}`, `refs/tags/${refName}`];
        for (const candidate of candidates) {
          const row = yield* sql.first<RefRow>(
            `SELECT name, oid FROM refs WHERE name = ?`,
            candidate,
          );
          if (row !== undefined) return row.oid;
        }
        return yield* RefNotFound.make({ ref: refName });
      });

      /** Resolves a revision all the way to a COMMIT oid (peels tags). */
      const resolveToCommit = Effect.fn(function* (
        repoId: string,
        defaultBranch: string,
        rev: string,
      ) {
        const oid = yield* resolveRevision(defaultBranch, rev);
        const objects = storeFor(repoId);
        const meta = yield* objects.getMeta(oid);
        if (meta === undefined) return yield* ObjectNotFound.make({ oid });
        if (meta.type === ObjectType.commit) return oid;
        if (meta.type === ObjectType.tag) {
          const peeled = yield* peelOid(repoId, oid);
          if (peeled === undefined) {
            return yield* ObjectNotFound.make({ oid });
          }
          const peeledMeta = yield* objects.getMeta(peeled);
          if (peeledMeta === undefined) {
            return yield* ObjectNotFound.make({ oid: peeled });
          }
          if (peeledMeta.type !== ObjectType.commit) {
            return yield* WrongObjectType.make({
              oid: peeled,
              expected: "commit",
              actual: objectTypeName(peeledMeta.type),
            });
          }
          return peeled;
        }
        return yield* WrongObjectType.make({
          oid,
          expected: "commit",
          actual: objectTypeName(meta.type),
        });
      });

      const listAllRefs = (
        repoId: string,
        prefix?: string,
      ): Effect.Effect<Array<RefData>, StoreError> =>
        Effect.gen(function* () {
          const rows =
            prefix === undefined || prefix.length === 0
              ? yield* sql.all<RefRow>(`SELECT name, oid FROM refs ORDER BY name`)
              : yield* sql.all<RefRow>(
                  `SELECT name, oid FROM refs WHERE name >= ? AND name < ? ORDER BY name`,
                  prefix,
                  // next lexicographic sibling of the prefix
                  `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`,
                );
          const out: Array<RefData> = [];
          for (const row of rows) {
            const peeled = row.name.startsWith("refs/tags/")
              ? yield* peelOid(repoId, row.oid)
              : undefined;
            out.push(
              peeled === undefined
                ? { name: row.name, oid: row.oid }
                : { name: row.name, oid: row.oid, peeled },
            );
          }
          return out;
        });

      /**
       * The single transactional ref-CAS path (DESIGN.md §3.4). All ref
       * mutations — push commands, REST writes, import finalize — run here.
       */
      interface RefResult {
        readonly ref: string;
        readonly ok: boolean;
        readonly reason?: string | undefined;
      }
      const finalizeRefTxn = (options: {
        readonly commands: ReadonlyArray<RefCommand>;
        readonly atomic: boolean;
        /** Skip the old-oid CAS entirely (import finalize). */
        readonly unconditional?: boolean | undefined;
        readonly pushId?: string | undefined;
        /** Leave the per-row `staged_push` rewrite to `flipPush` (after the response). */
        readonly deferFlip?: boolean | undefined;
        readonly graph: ReadonlyArray<{
          readonly oid: string;
          readonly tree: string;
          readonly gen: number;
          readonly commitTime: number;
          readonly parents: ReadonlyArray<string>;
        }>;
        /**
         * Extra statements run inside the transaction body, only when at
         * least one command succeeded (right after the graph inserts) —
         * e.g. the PR merge stamps its pulls row atomically with the ref
         * flip and the staged-object promotion. MUST be fully synchronous.
         */
        readonly onCommitted?: ((raw: cf.SqlStorage) => void) | undefined;
        /**
         * Objects the caller checked exist, and the GC sweep count when it
         * did: if a sweep deleted objects since, they are checked again
         * inside this transaction (DESIGN §22.22).
         */
        readonly recheck?:
          | { readonly oids: ReadonlyArray<string>; readonly sweeps: number }
          | undefined;
      }): Effect.Effect<Array<RefResult>, StoreError, RuntimeContext> =>
        sql
          .transactionSync((raw) => {
            if (options.pushId !== undefined) {
              const push = raw
                .exec<{ state: string }>(
                  `SELECT state FROM pushes WHERE push_id = ?`,
                  options.pushId,
                )
                .toArray()[0];
              if (push?.state !== "staging")
                return options.commands.map((command) => ({
                  ref: command.ref,
                  ok: false,
                  reason: "push is no longer active",
                }));
            }
            if (options.recheck !== undefined && options.recheck.sweeps !== gcSweeps) {
              const oids = options.recheck.oids;
              let found = 0;
              for (let at = 0; at < oids.length; at += 98) {
                const part = oids.slice(at, at + 98);
                found += raw
                  .exec<{ n: number }>(
                    `SELECT COUNT(*) AS n FROM objects WHERE oid IN (${part.map(() => "?").join(", ")})
                       AND (${LIVE_OBJECTS} OR ${STAGED_BY})`,
                    ...part,
                    options.pushId ?? null,
                    options.pushId ?? null,
                  )
                  .toArray()[0]!.n;
              }
              if (found < oids.length)
                return options.commands.map((command) => ({
                  ref: command.ref,
                  ok: false,
                  reason: "missing necessary objects",
                }));
            }
            const currentOf = (name: string): string => {
              const rows = raw
                .exec<RefRow>(`SELECT name, oid FROM refs WHERE name = ?`, name)
                .toArray();
              return rows.length > 0 ? rows[0]!.oid : ZERO_OID;
            };
            const results: Array<RefResult> = [];
            // atomic: verify every CAS before writing anything
            if (options.atomic && options.unconditional !== true) {
              const failed = options.commands.some((cmd) => currentOf(cmd.ref) !== cmd.oldOid);
              if (failed) {
                for (const cmd of options.commands) {
                  results.push({
                    ref: cmd.ref,
                    ok: false,
                    reason:
                      currentOf(cmd.ref) === cmd.oldOid
                        ? "atomic transaction failed"
                        : "fetch first",
                  });
                }
                return results;
              }
            }
            let anyOk = false;
            for (const cmd of options.commands) {
              if (options.unconditional !== true && currentOf(cmd.ref) !== cmd.oldOid) {
                results.push({
                  ref: cmd.ref,
                  ok: false,
                  reason: "fetch first",
                });
                continue;
              }
              if (cmd.newOid === ZERO_OID) {
                raw.exec(`DELETE FROM refs WHERE name = ?`, cmd.ref);
              } else {
                raw.exec(
                  `INSERT INTO refs (name, oid) VALUES (?, ?)
                 ON CONFLICT (name) DO UPDATE SET oid = excluded.oid`,
                  cmd.ref,
                  cmd.newOid,
                );
              }
              results.push({ ref: cmd.ref, ok: true });
              anyOk = true;
            }
            if (anyOk || options.commands.length === 0) {
              if (options.pushId !== undefined) {
                // Rows it shares with a push still staging become its own.
                commitStagedSync(raw, options.pushId);
                // Committing the push row is what makes its objects live
                // (LIVE_OBJECTS, DESIGN §22.14); nulling `staged_push` on
                // every row is a rewrite of the whole staged set and runs
                // after the response (`flipPush`), or inside this
                // transaction for callers that want it settled now.
                if (options.deferFlip !== true) {
                  raw.exec(
                    `UPDATE objects SET staged_push = NULL WHERE staged_push = ?`,
                    options.pushId,
                  );
                }
                raw.exec(`UPDATE pushes SET state = 'committed' WHERE push_id = ?`, options.pushId);
              }
              // Multi-row inserts under SQLite's 100-parameter cap: a
              // per-row exec was most of finalize once rows were
              // coordinates (DESIGN §22.14).
              for (let at = 0; at < options.graph.length; at += 25) {
                const part = options.graph.slice(at, at + 25);
                raw.exec(
                  `INSERT OR IGNORE INTO commits (oid, tree, gen, commit_time) VALUES ${part.map(() => "(?, ?, ?, ?)").join(", ")}`,
                  ...part.flatMap((commit) => [
                    commit.oid,
                    commit.tree,
                    commit.gen,
                    commit.commitTime,
                  ]),
                );
              }
              const parentRows = options.graph.flatMap((commit) =>
                commit.parents.map((parent, ord) => [commit.oid, parent, ord]),
              );
              for (let at = 0; at < parentRows.length; at += 33) {
                const part = parentRows.slice(at, at + 33);
                raw.exec(
                  `INSERT OR IGNORE INTO commit_parents (oid, parent, ord) VALUES ${part.map(() => "(?, ?, ?)").join(", ")}`,
                  ...part.flat(),
                );
              }
              if (options.onCommitted !== undefined) {
                options.onCommitted(raw);
              }
              // First-branch-push default branch fixup: if the configured
              // default branch does not exist but a branch was just created,
              // repoint the default at it (prefer main/master).
              const configured = raw
                .exec<{ value: string }>(`SELECT value FROM config WHERE key = 'default_branch'`)
                .toArray()[0]?.value;
              if (configured !== undefined) {
                const exists = raw
                  .exec<RefRow>(
                    `SELECT name, oid FROM refs WHERE name = ?`,
                    `refs/heads/${configured}`,
                  )
                  .toArray();
                if (exists.length === 0) {
                  const branches = raw
                    .exec<RefRow>(
                      `SELECT name, oid FROM refs WHERE name LIKE 'refs/heads/%' ORDER BY name`,
                    )
                    .toArray()
                    .map((row) => row.name.slice("refs/heads/".length));
                  const pick =
                    branches.find((b) => b === "main") ??
                    branches.find((b) => b === "master") ??
                    branches[0];
                  if (pick !== undefined) {
                    raw.exec(`UPDATE config SET value = ? WHERE key = 'default_branch'`, pick);
                  }
                }
              }
            }
            return results;
          })
          .pipe(
            // Any committed ref movement changes what an anonymous reader
            // can see — republish the head snapshot (DESIGN.md §21).
            Effect.tap((results) =>
              results.some((result) => result.ok) ? writeHeadSnapshot : Effect.void,
            ),
          );

      /** Computes gen/commit_time rows for staged commits (§3.6 step 6). */
      const computeGraphRows = (
        staged: ReadonlyArray<StagedCommitInfo>,
      ): Effect.Effect<
        Array<{
          oid: string;
          tree: string;
          gen: number;
          commitTime: number;
          parents: ReadonlyArray<string>;
        }>,
        StoreError
      > =>
        Effect.gen(function* () {
          const stagedByOid = new Map(staged.map((c) => [c.oid, c]));
          const externalParents = Array.from(
            new Set(staged.flatMap((c) => c.parents.filter((p) => !stagedByOid.has(p)))),
          );
          const liveGens = new Map<string, number>();
          if (externalParents.length > 0) {
            const rows = yield* sql.inChunks<{ oid: string; gen: number }>(
              (ph) => `SELECT oid, gen FROM commits WHERE oid IN (${ph})`,
              externalParents,
            );
            for (const row of rows) liveGens.set(row.oid, row.gen);
          }
          const gens = new Map<string, number>();
          // A known generation, or undefined for a staged commit not yet
          // computed. A missing parent (shallow boundary) counts as gen 0.
          const knownGen = (oid: string): number | undefined =>
            gens.get(oid) ?? liveGens.get(oid) ?? (stagedByOid.has(oid) ? undefined : 0);
          // Iterative post-order walk: a recursive one overflows the stack
          // on a long linear history (vite's 10k commits in one push).
          const genOf = (root: string): number => {
            const stack = [root];
            while (stack.length > 0) {
              const oid = stack[stack.length - 1]!;
              if (knownGen(oid) !== undefined) {
                stack.pop();
                continue;
              }
              const commit = stagedByOid.get(oid)!;
              let max = 0;
              let pending = false;
              for (const parent of commit.parents) {
                const gen = knownGen(parent);
                if (gen === undefined) {
                  stack.push(parent);
                  pending = true;
                } else if (gen > max) {
                  max = gen;
                }
              }
              if (!pending) {
                gens.set(oid, max + 1);
                stack.pop();
              }
            }
            return knownGen(root)!;
          };
          return staged.map((commit) => ({
            oid: commit.oid,
            tree: commit.tree,
            gen: genOf(commit.oid),
            commitTime: commit.commitTime,
            parents: commit.parents,
          }));
        });

      // ── pull requests ────────────────────────────────────────────────────

      /** `main` or `refs/heads/main` → `refs/heads/main`; branches only. */
      const normalizeBranchRef = Effect.fn(function* (name: string) {
        const full = name.startsWith("refs/") ? name : `refs/heads/${name}`;
        if (
          !full.startsWith("refs/heads/") ||
          full.length <= "refs/heads/".length ||
          !REF_NAME_REGEX.test(full)
        ) {
          return yield* ValidationError.make({
            message: `not a branch name: ${name} (only refs/heads/* is legal)`,
          });
        }
        return full;
      });

      const pullStateOf = (state: string): "open" | "closed" | "merged" =>
        state === "closed" ? "closed" : state === "merged" ? "merged" : "open";

      const rowToPull = (row: PullRow): PullData => ({
        number: row.number,
        title: row.title,
        body: row.body,
        baseRef: row.base_ref,
        headRef: row.head_ref,
        state: pullStateOf(row.state),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        mergedAt: row.merged_at,
        mergeCommit: row.merge_commit,
      });

      const loadPull = Effect.fn(function* (number: number) {
        const row = yield* sql.first<PullRow>(`SELECT * FROM pulls WHERE number = ?`, number);
        if (row === undefined) {
          return yield* PullNotFound.make({ number });
        }
        return row;
      });

      /** Result of the bounded two-tip ancestor {@link paintWalk}. */
      interface PullCompare {
        /** Best common ancestor; `undefined` = none found (see saturated). */
        readonly mergeBase: string | undefined;
        /** Commits reachable from head but not base. */
        readonly aheadBy: number;
        /** Commits reachable from base but not head. */
        readonly behindBy: number;
        /** The walk hit its pop bound — counts/base are unreliable. */
        readonly saturated: boolean;
      }

      /**
       * The same gen-ordered merge-base paint walk `compareCommits` runs,
       * reduced to what the PR surface needs: the best common ancestor plus
       * ahead/behind counts. `mergeBase === head` ⇔ head is reachable from
       * base (up-to-date); `mergeBase === base` ⇔ base is reachable from
       * head (fast-forwardable) — the gen ordering guarantees a node's
       * flags are complete when it pops. A tip missing from the commit
       * graph reports `saturated` (uncomputable), never an error.
       */
      const paintWalk = Effect.fn(function* (baseOid: string, headOid: string, maxPops: number) {
        const BASE = 1;
        const HEAD = 2;
        const BOTH = 3;
        const flags = new Map<string, number>();
        flags.set(baseOid, BASE);
        flags.set(headOid, (flags.get(headOid) ?? 0) | HEAD);
        const heap: Array<WalkHeapNode> = [];
        const rowOf = (oid: string) =>
          sql.first<{ gen: number; commit_time: number }>(
            `SELECT gen, commit_time FROM commits WHERE oid = ?`,
            oid,
          );
        for (const oid of new Set([baseOid, headOid])) {
          const row = yield* rowOf(oid);
          if (row === undefined) {
            return {
              mergeBase: undefined,
              aheadBy: 0,
              behindBy: 0,
              saturated: true,
            } satisfies PullCompare;
          }
          heapPush(heap, { oid, gen: row.gen, time: row.commit_time });
        }
        let mergeBase: string | undefined;
        let aheadBy = 0;
        let behindBy = 0;
        let pops = 0;
        while (heap.length > 0 && pops < maxPops) {
          // stop once nothing in the heap can still change the counts
          if (mergeBase !== undefined && heap.every((n) => (flags.get(n.oid)! & BOTH) === BOTH)) {
            break;
          }
          const node = heapPop(heap);
          pops++;
          const f = flags.get(node.oid)!;
          if ((f & BOTH) === BOTH) {
            if (mergeBase === undefined) mergeBase = node.oid;
          } else if (f === HEAD) {
            aheadBy++;
          } else {
            behindBy++;
          }
          const parents = yield* sql.all<{ parent: string }>(
            `SELECT parent FROM commit_parents WHERE oid = ? ORDER BY ord`,
            node.oid,
          );
          for (const { parent } of parents) {
            const prev = flags.get(parent) ?? 0;
            const next = prev | f;
            if (next === prev) continue;
            flags.set(parent, next);
            if (prev === 0) {
              const row = yield* rowOf(parent);
              if (row === undefined) continue; // shallow boundary
              heapPush(heap, {
                oid: parent,
                gen: row.gen,
                time: row.commit_time,
              });
            }
          }
        }
        return {
          mergeBase,
          aheadBy,
          behindBy,
          saturated: pops >= maxPops && heap.length > 0,
        } satisfies PullCompare;
      });

      /** The root tree of a commit, via the commit-graph table. */
      const treeOfCommit = Effect.fn(function* (oid: string) {
        const row = yield* sql.first<{ tree: string }>(
          `SELECT tree FROM commits WHERE oid = ?`,
          oid,
        );
        if (row === undefined) {
          return yield* StoreError.make({
            reason: `commit ${oid} missing from the commit graph`,
          });
        }
        return row.tree;
      });

      // ── alarm scheduling ─────────────────────────────────────────────────
      const armAlarmAt = (time: number) =>
        Effect.gen(function* () {
          const existing = yield* state.storage.getAlarm();
          if (existing === null || existing > time) {
            yield* state.storage.setAlarm(time);
          }
        });

      const upsertJob = (kind: string, detail: string | null) =>
        sql.run(
          `INSERT INTO jobs (kind, state, detail, updated_at) VALUES (?, 'running', ?, ?)
           ON CONFLICT (kind) DO UPDATE SET state = 'running', detail = excluded.detail, updated_at = excluded.updated_at`,
          kind,
          detail,
          Date.now(),
        );

      // ── bootstrap (create / fork / import) ───────────────────────────────
      const seedConfig = Effect.fn(function* (input: InitRepoInput, status: RepoStatus) {
        const createdAt = yield* Clock.currentTimeMillis;
        yield* setConfig("repo_id", input.repoId);
        yield* setConfig("owner", input.owner.toLowerCase());
        yield* setConfig("name", input.name.toLowerCase());
        yield* setConfig("default_branch", input.defaultBranch);
        if (input.description !== null) {
          yield* setConfig("description", input.description);
        }
        yield* setConfig("read_only", input.readOnly ? "1" : "0");
        yield* setConfig("public", input.public ? "1" : "0");
        if (input.forkOf !== null) {
          yield* setConfig("fork_of", input.forkOf);
        }
        yield* setConfig("status", status);
        yield* readMeta.pipe(
          Effect.flatMap((meta) => (meta === undefined ? Effect.void : syncSummary(meta))),
          Effect.ignore,
        );
        const existing = yield* getConfig("created_at");
        if (existing === undefined) {
          yield* setConfig("created_at", String(createdAt));
        }
        const meta = yield* readMeta;
        return meta!;
      });

      const bootstrap = Effect.fn(function* (input: InitRepoInput, status: RepoStatus) {
        const meta = yield* seedConfig(input, status);
        return { meta } satisfies InitRepoResult;
      });

      // ── wire protocol drivers ────────────────────────────────────────────

      /** Parses `/:owner/:repo[.git]/<endpoint>` out of the request URL. */
      const parseWirePath = (
        url: string,
      ):
        | {
            readonly owner: string;
            readonly repo: string;
            readonly endpoint: string;
            readonly service: string | undefined;
          }
        | undefined => {
        const parsed = new URL(url, "http://repo");
        const segments = parsed.pathname.split("/").filter(Boolean);
        if (segments.length < 3) return undefined;
        const owner = decodeURIComponent(segments[0]!).toLowerCase();
        let repo = decodeURIComponent(segments[1]!).toLowerCase();
        if (repo.endsWith(".git")) repo = repo.slice(0, -4);
        const endpoint = segments.slice(2).join("/");
        return {
          owner,
          repo,
          endpoint,
          service: parsed.searchParams.get("service") ?? undefined,
        };
      };

      const wire503 = HttpServerResponse.empty({
        status: 503,
        headers: { "retry-after": "10" },
      });

      /** GET info/refs — the v0 advertisement. */
      const handleInfoRefs = (
        request: HttpServerRequest.HttpServerRequest,
        service: string | undefined,
        meta: RepoMetaData,
      ) =>
        Effect.gen(function* () {
          if (service !== "git-upload-pack" && service !== "git-receive-pack") {
            return HttpServerResponse.text("smart HTTP only (dumb protocol not supported)", {
              status: 400,
            });
          }
          const refs = yield* listAllRefs(meta.repoId);
          const body = buildAdvertisement({
            service,
            defaultBranch: meta.defaultBranch,
            refs,
          });
          return HttpServerResponse.uint8Array(body, {
            contentType: `application/x-${service}-advertisement`,
            headers: noCache,
          });
        });

      /** POST git-upload-pack — negotiation + pack (DESIGN.md §2.3). */
      const handleUploadPack = (request: HttpServerRequest.HttpServerRequest, meta: RepoMetaData) =>
        Effect.gen(function* () {
          const rawBody = new Uint8Array(yield* request.arrayBuffer);
          const body = yield* gunzipIfNeeded(rawBody, request.headers["content-encoding"]);
          const resultType = "application/x-git-upload-pack-result";
          const errResponse = (message: string) =>
            HttpServerResponse.uint8Array(errPkt(message), {
              contentType: resultType,
              headers: noCache,
            });

          const parsed = yield* decodePktLines(body).pipe(
            Effect.flatMap(parseUploadPackRequest),
            Effect.asSome,
            Effect.catchTags({
              PktLineError: (e) =>
                Effect.succeed(Option.none<UploadPackRequest>()).pipe(
                  Effect.tap(() => Effect.logWarning(`upload-pack: ${e.reason}`)),
                ),
              WireProtocolError: (e) =>
                Effect.succeed(Option.none<UploadPackRequest>()).pipe(
                  Effect.tap(() => Effect.logWarning(`upload-pack: ${e.reason}`)),
                ),
            }),
          );
          if (Option.isNone(parsed)) {
            return errResponse("malformed upload-pack request");
          }
          const req = parsed.value;
          const objects = storeFor(meta.repoId);
          const sideband = req.capabilities.has("side-band-64k");
          const noDone = req.capabilities.has("no-done");

          const commons = yield* objects.filterExisting(req.haves);

          // Negotiation round without done and nothing in common: answer
          // NAK and wait for the next round (or done). EXCEPT when the
          // request carries `deepen` — the shallow/unshallow section must
          // precede the NAK ("fatal: expected shallow/unshallow, got NAK"
          // otherwise), so depth-carrying rounds fall through to the
          // closure computation below.
          if (!req.done && commons.length === 0 && req.depth === undefined) {
            return HttpServerResponse.uint8Array(pktText("NAK"), {
              contentType: resultType,
              headers: noCache,
            });
          }

          // Bundle fast path (DESIGN.md §12.2): a full clone whose wants are
          // all covered by the current bundle is served as bytes straight
          // from R2 — no closure walk, no per-object reads. `bundleCovers`
          // refuses anything with haves/depth/shallow state.
          // A bundle may hold OFS_DELTA entries (DESIGN §22.19): only a client
          // that asked for ofs-delta gets one (every git client does).
          const bundle = req.capabilities.has("ofs-delta") ? yield* readBundle : undefined;
          if (
            req.done &&
            bundle !== undefined &&
            bundleCovers(bundle, {
              wants: req.wants,
              haves: req.haves,
              depth: req.depth,
              clientShallow: req.clientShallow,
            })
          ) {
            // The DO does NOT stream the pack: it hands the Worker a
            // *marker* naming the R2 object, and the Worker streams those
            // bytes to the client itself (DESIGN.md §11, serving plane).
            // Auth and planning still happen here — where tokens and refs
            // live — but no pack byte transits this object, which is the
            // whole point of splitting the planes.
            const found = yield* blobs
              .head(bundle.key)
              .pipe(
                Effect.mapError((error) => StoreError.make({ reason: `bundle: ${error.reason}` })),
              );
            if (found !== null) {
              return HttpServerResponse.empty({
                status: 200,
                headers: {
                  ...noCache,
                  "content-type": resultType,
                  [BUNDLE_KEY_HEADER]: bundle.key,
                  [BUNDLE_HASH_HEADER]: bundle.refsHash,
                  [BUNDLE_COUNT_HEADER]: String(bundle.objectCount),
                  [BUNDLE_SIDEBAND_HEADER]: sideband ? "1" : "0",
                },
              });
            }
          }

          // A depth-limited import leaves the repo itself shallow; those
          // boundary commits must bound every walk and surface as
          // `shallow` lines so clones inherit the shallowness (fsck-clean).
          const shallowRoots = JSON.parse(
            (yield* getConfig("shallow_roots")) ?? "[]",
          ) as ReadonlyArray<string>;

          // Bundle + increment (DESIGN §22.18): a full clone whose wants the
          // bundle does not all name is the bundle's bytes plus the objects
          // the bundle lacks. The increment is the closure of the uncovered
          // wants against the bundle's refs (pruned at the boundary), less
          // anything the bundle already holds — a pack must not carry an
          // object twice (`index-pack --strict` refuses it). The Worker
          // streams the bundle from R2; only the increment leaves this DO.
          const uncovered =
            req.done && bundle !== undefined && shallowRoots.length === 0
              ? bundleUncovered(bundle, {
                  wants: req.wants,
                  haves: req.haves,
                  depth: req.depth,
                  clientShallow: req.clientShallow,
                })
              : undefined;
          if (bundle !== undefined && uncovered !== undefined && uncovered.length > 0) {
            const members = yield* readBundleMembers(bundle);
            const found =
              members === undefined
                ? null
                : yield* blobs
                    .head(bundle.key)
                    .pipe(
                      Effect.mapError((error) =>
                        StoreError.make({ reason: `bundle: ${error.reason}` }),
                      ),
                    );
            if (members !== undefined && found !== null) {
              const increment = yield* Effect.result(
                computeClosure({ sql, objects })({
                  wants: uncovered,
                  haves: bundle.refs.map((ref) => ref.oid),
                  clientShallow: [],
                  repoShallow: [],
                }),
              );
              if (Result.isSuccess(increment)) {
                const extra = increment.success.entries.filter(
                  (entry) => !hasBundleMember(members, entry.oid),
                );
                const source =
                  extra.length === 0
                    ? undefined
                    : yield* packEntryStream(extra, objects).pipe(Stream.toReadableStreamEffect());
                return HttpServerResponse.raw(source ?? new Uint8Array(0), {
                  status: 200,
                  contentType: resultType,
                  headers: {
                    ...noCache,
                    [BUNDLE_KEY_HEADER]: bundle.key,
                    [BUNDLE_HASH_HEADER]: bundle.refsHash,
                    [BUNDLE_COUNT_HEADER]: String(bundle.objectCount),
                    [BUNDLE_SIDEBAND_HEADER]: sideband ? "1" : "0",
                    [BUNDLE_SIZE_HEADER]: String(bundle.size),
                    [BUNDLE_SPLICE_HEADER]: String(extra.length),
                  },
                });
              }
            }
          }
          const closureResult = yield* Effect.result(
            computeClosure({ sql, objects })({
              wants: req.wants,
              haves: commons,
              depth: req.depth,
              clientShallow: req.clientShallow,
              repoShallow: shallowRoots,
            }),
          );
          if (Result.isFailure(closureResult)) {
            const error = closureResult.failure;
            return errResponse(
              error._tag === "ManifestTooLarge"
                ? `repository too large to serve in one pack (${error.count} > ${error.cap})`
                : error.reason,
            );
          }
          const closure = closureResult.success;

          // v0 clients only parse a shallow/unshallow section when THEY
          // brought shallowness into the exchange (`deepen` or `shallow`
          // lines). If this repo's own boundary truncated the walk for a
          // client that did neither, an unsolicited section would derail
          // its parser — refuse cleanly instead.
          const clientShallowAware = req.depth !== undefined || req.clientShallow.length > 0;
          if (closure.shallow.length > 0 && !clientShallowAware) {
            return errResponse(
              "repository has shallow history (imported with depth); clone with --depth",
            );
          }
          const head: Array<Uint8Array> = [];
          if (clientShallowAware) {
            for (const oid of closure.shallow) {
              head.push(pktText(`shallow ${oid}`));
            }
            for (const oid of closure.unshallow) {
              head.push(pktText(`unshallow ${oid}`));
            }
            head.push(flushPkt);
          }

          // Depth-carrying negotiation round with nothing in common and no
          // done yet: the response is the shallow section ALONE (lines +
          // flush) — no NAK, no pack. The stateless client buffers this
          // response, sends `done`, and expects the NEXT response to begin
          // with the shallow section again; a trailing NAK here would sit
          // in its buffer and derail that parse ("expected shallow list").
          if (!req.done && commons.length === 0) {
            return HttpServerResponse.uint8Array(concatBytes(head), {
              contentType: resultType,
              headers: noCache,
            });
          }
          const lastCommon = commons[commons.length - 1];
          if (req.done) {
            head.push(lastCommon === undefined ? pktText("NAK") : pktText(`ACK ${lastCommon}`));
          } else {
            // !done implies commons.length > 0 (the NAK-only branch above).
            const ready = lastCommon ?? ZERO_OID;
            for (const common of commons) {
              head.push(pktText(`ACK ${common} common`));
            }
            head.push(pktText(`ACK ${ready} ready`));
            if (!noDone) {
              // Client will re-POST with done; no pack this round.
              return HttpServerResponse.uint8Array(concatBytes(head), {
                contentType: resultType,
                headers: noCache,
              });
            }
            head.push(pktText(`ACK ${ready}`));
          }

          // The pack goes out through the native pump (Sideband.ts
          // `pumpPackBody`, DESIGN §22.3): the emitter's batched chunks are
          // large, so the Effect→ReadableStream bridge is a handful of
          // pulls, and framing/flush happen at platform speed.
          const source = yield* packStream(closure.entries, objects).pipe(
            Stream.toReadableStreamEffect(),
          );
          const prefix = sideband
            ? concatBytes([
                concatBytes(head),
                progressMessage(`Enumerating objects: ${closure.entries.length}, done.`),
              ])
            : concatBytes(head);
          return HttpServerResponse.raw(pumpPackBody({ prefix, source, sideband }), {
            contentType: resultType,
            headers: noCache,
          });
        });

      // ── alarm jobs ───────────────────────────────────────────────────────
      /** Nulls a committed push's `staged_push` column and drops its row. */
      const flipPush = (pushId: string) =>
        Effect.gen(function* () {
          yield* sql.run(`UPDATE objects SET staged_push = NULL WHERE staged_push = ?`, pushId);
          yield* sql.run(`DELETE FROM pushes WHERE push_id = ? AND state = 'committed'`, pushId);
        });

      const runGcJob = Effect.gen(function* () {
        // Committed pushes whose deferred flip never ran (DESIGN §22.14).
        yield* sql.run(
          `UPDATE objects SET staged_push = NULL WHERE staged_push IN
             (SELECT push_id FROM pushes WHERE state = 'committed')`,
        );
        yield* sql.run(`DELETE FROM pushes WHERE state = 'committed'`);
        const cutoff = (yield* Clock.currentTimeMillis) - STAGING_TTL_MS;
        // Crashed pushes: rows another push also staged pass to it; the
        // rest go (ObjectStore.ts `releaseStagedSync`).
        const crashed = yield* sql.all<{ push_id: string }>(
          `SELECT push_id FROM pushes WHERE state = 'staging' AND started_at < ?`,
          cutoff,
        );
        for (const { push_id } of crashed)
          yield* sql.transactionSync((raw) => {
            releaseStagedSync(raw, push_id);
            raw.exec(`DELETE FROM pushes WHERE push_id = ? AND state = 'staging'`, push_id);
          });
        yield* sql.run(`DELETE FROM jobs WHERE kind = 'gc'`);
      });

      /**
       * Compaction (DESIGN.md §12.1): moves loose object bytes out of DO
       * SQLite into an immutable R2 pack, bounded per run and re-armed
       * while more remain.
       */
      const runCompactAlarm = Effect.gen(function* () {
        const meta = yield* requireMeta;
        yield* backfillForkPackKeysOnce(meta.repoId).pipe(Effect.ignore);
        // Packs a merge unreferenced are deleted by GC's queue (a minute
        // later, so any read planned before the row flip has finished its
        // ranged reads, DESIGN.md §21), which re-checks that no row uses
        // them and keeps them while the repository has forks: a fork's rows
        // name its parent's packs (DESIGN §22.22). A list an older version
        // left in `packs_pending_delete` moves there too.
        const pendingRaw = yield* getConfig("packs_pending_delete");
        if (pendingRaw !== undefined && pendingRaw !== "") {
          const legacy = JSON.parse(pendingRaw) as { keys: Array<string>; at: number };
          yield* sql.transactionSync((raw) => {
            for (const key of legacy.keys) {
              const packId = packIdOfKey(meta.repoId, key);
              if (packId !== undefined)
                queueDeleteSync(raw, { key, packId, due: legacy.at + 60_000, size: 0 });
            }
            raw.exec(`DELETE FROM config WHERE key = 'packs_pending_delete'`);
          });
        }
        const outcome = yield* runCompactJob({
          repoId: meta.repoId,
          sql,
          blobs,
        });
        // Restore the geometric invariant over the repo's packs, so pack
        // count — and with it read fan-out — stays O(log bytes).
        const merge = yield* runGeometricMergeJob({
          repoId: meta.repoId,
          sql,
          blobs,
        });
        const due = yield* nextDeleteDue;
        if (due != null) yield* armGcJob(due);
        if (outcome.more || merge.more) {
          // Loose rows still waiting: soon. Only merges left (the first
          // compaction after a large push consolidates its many resolved
          // packs, 32 MiB a run): spaced, so the repository's pushes and
          // fetches keep most of the DO's thread meanwhile (DESIGN §22.17).
          yield* armAlarmAt((yield* Clock.currentTimeMillis) + (outcome.more ? 1_000 : 10_000));
          return;
        }
        yield* sql.run(`DELETE FROM jobs WHERE kind = 'compact'`);
      });

      // ── garbage collection (Jobs/Gc.ts, DESIGN §22.22) ───────────────────
      /**
       * Sweep batches that deleted objects since this isolate started. A
       * push compares it across its connectivity check and its ref
       * transaction, and re-checks its objects inside the transaction when
       * it moved.
       */
      let gcSweeps = 0;
      const gcClock = yield* Clock.Clock;
      type GcNext = { at: number; graceMs: number; reason: string };
      const readJson = <A>(key: string) =>
        getConfig(key).pipe(
          Effect.map((value) =>
            value === undefined || value === "" ? undefined : (JSON.parse(value) as A),
          ),
        );
      const nextDeleteDue = sql
        .first<{ due: number | null }>(`SELECT MIN(due) AS due FROM gc_pending_delete`)
        .pipe(Effect.map((row) => row?.due));
      const gcOptions = (repoId: string): GcJobOptions => ({
        repoId,
        sql,
        blobs,
        forkCount: registry.bumpForkCount(repoId, 0).pipe(
          Effect.mapError((error) => StoreError.make({ reason: String(error) })),
          Effect.provide(RuntimeContext.phantom),
        ),
        readContent: (oid) => storeFor(repoId).readContent(oid as Oid),
        stagingSince: () =>
          sql
            .first<{ at: number | null }>(
              // A push staging for longer than this has crashed (its rows
              // are reaped by the staging GC); the barrier does not wait.
              `SELECT MIN(started_at) AS at FROM pushes WHERE state = 'staging' AND started_at > ?`,
              gcClock.currentTimeMillisUnsafe() - 30 * 60 * 1000,
            )
            .pipe(Effect.map((row) => row?.at ?? undefined)),
        databaseSize: () => sql.raw.databaseSize,
        onDeleted: () => {
          gcSweeps++;
        },
        now: () => gcClock.currentTimeMillisUnsafe(),
      });
      /** Arms the GC job for `due` (keeps an earlier one). */
      const armGcJob = (due: number) =>
        Effect.gen(function* () {
          const job = yield* sql.first<{ detail: string | null }>(
            `SELECT detail FROM jobs WHERE kind = 'prune'`,
          );
          const current = job?.detail == null ? Infinity : Number(job.detail);
          if (current <= due && job !== undefined) {
            yield* armAlarmAt(current);
            return;
          }
          yield* upsertJob("prune", String(due));
          yield* armAlarmAt(due);
        });
      /** {@link backfillForkPackKeys}, once per repository. */
      const backfillForkPackKeysOnce = (repoId: string) =>
        Effect.gen(function* () {
          if ((yield* getConfig("fork_pack_keys")) === "1") return;
          const parent = yield* getConfig("fork_of");
          if (parent !== undefined && parent !== "") {
            yield* backfillForkPackKeys({ sql, blobs, repoId, parentRepoId: parent });
          }
          yield* setConfig("fork_pack_keys", "1");
        });
      const gcStatus = Effect.gen(function* () {
        const state = yield* readJson<GcRunState>("gc_state");
        const pending = yield* sql.first<{ keys: number; bytes: number }>(
          `SELECT COUNT(*) AS keys, COALESCE(SUM(size), 0) AS bytes FROM gc_pending_delete`,
        );
        return {
          running:
            state === undefined
              ? null
              : {
                  runId: state.runId,
                  reason: state.reason,
                  phase: state.phase,
                  startedAt: state.startedAt,
                  graceMs: state.graceMs,
                  stats: state.stats,
                },
          last: (yield* readJson<GcRunSummary>("gc_last")) ?? null,
          next: (yield* readJson<GcNext>("gc_next")) ?? null,
          pendingDelete: {
            keys: pending?.keys ?? 0,
            bytes: pending?.bytes ?? 0,
          },
          lastFlush:
            (yield* readJson<{ at: number; keys: number; bytes: number }>("gc_flushed")) ?? null,
        } satisfies GcStatusData;
      });
      /**
       * The GC alarm job: deletes queued R2 keys that are due, then
       * advances the run in progress (or starts the next one when due) for
       * up to {@link GC_SLICE_MS}, then re-arms itself.
       */
      const runPruneAlarm = (job: JobRow) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const due = job.detail === null ? 0 : Number(job.detail);
          if (due > now) {
            yield* armAlarmAt(due);
            return;
          }
          const meta = yield* requireMeta;
          if (meta.status !== "ready") {
            yield* upsertJob("prune", String(now + GC_DELETE_DELAY_MS));
            yield* armAlarmAt(now + GC_DELETE_DELAY_MS);
            return;
          }
          yield* backfillForkPackKeysOnce(meta.repoId).pipe(Effect.ignore);
          const options = gcOptions(meta.repoId);
          const flushed = yield* flushPendingDeletes(options);
          if (flushed.deleted > 0) {
            yield* setConfig(
              "gc_flushed",
              JSON.stringify({ at: now, keys: flushed.deleted, bytes: flushed.bytes }),
            );
          }
          let state = yield* readJson<GcRunState>("gc_state");
          const next = yield* readJson<GcNext>("gc_next");
          if (state === undefined && next !== undefined && next.at <= now) {
            state = yield* beginGcRun(options, {
              runId: yield* ulid(),
              reason: next.reason,
              graceMs: next.graceMs,
            });
            yield* sql.transactionSync((raw) => {
              raw.exec(
                `INSERT OR REPLACE INTO config (key, value) VALUES ('gc_state', ?)`,
                JSON.stringify(state),
              );
              raw.exec(`DELETE FROM config WHERE key = 'gc_next'`);
            });
          }
          let delay: number | undefined;
          if (state !== undefined) {
            const outcome = yield* stepGc(options, state, options.now() + GC_SLICE_MS);
            if (outcome._tag === "continue") {
              yield* setConfig("gc_state", JSON.stringify(state));
              delay = outcome.delayMs;
            } else {
              yield* finishGcRun(state);
            }
          }
          // Due again: the next slice, the next queued delete (retried an
          // hour later while forks hold it), or the next run.
          const after = yield* readJson<GcNext>("gc_next");
          const end = yield* Clock.currentTimeMillis;
          const deletion = yield* nextDeleteDue;
          const nextDue = Math.min(
            delay === undefined ? Infinity : end + delay,
            after?.at ?? Infinity,
            flushed.blocked ? end + GC_DELETE_DELAY_MS : (deletion ?? Infinity),
          );
          if (nextDue === Infinity) {
            yield* sql.run(`DELETE FROM jobs WHERE kind = 'prune'`);
            return;
          }
          yield* upsertJob("prune", String(nextDue));
          yield* armAlarmAt(nextDue);
        });
      /**
       * Records a finished run. Runs start only through `startGc`: the host
       * decides when (DESIGN §22.22 "Triggers"); `nextAt` tells it when a run
       * could delete what this one deferred.
       */
      const finishGcRun = (state: GcRunState) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          // Objects still unreachable but not yet past the grace period: the
          // run that can delete them is due when the oldest of them is. Ones
          // this run kept past their grace period (reached from recent ones,
          // or newer than a push then staging) are tried again no sooner
          // than the minimum spacing, not in a loop.
          const cutoff = state.cutoff ?? now - state.graceMs;
          const left = yield* sql.first<{ recent: number | null; due: number }>(
            `SELECT MIN(CASE WHEN first_seen > ? THEN first_seen END) AS recent,
                    COUNT(CASE WHEN first_seen <= ? THEN 1 END) AS due
               FROM gc_candidates`,
            cutoff,
            cutoff,
          );
          const recentDue = left?.recent == null ? Infinity : left.recent + state.graceMs;
          const followUp = Math.min(
            recentDue > now ? recentDue : now + GC_MIN_SPACING_MS,
            (left?.due ?? 0) > 0 ? now + GC_MIN_SPACING_MS : Infinity,
          );
          const summary: GcRunSummary = {
            runId: state.runId,
            reason: state.reason,
            startedAt: state.startedAt,
            finishedAt: now,
            graceMs: state.graceMs,
            stats: state.stats,
            nextAt: followUp === Infinity ? null : followUp,
          };
          yield* setConfig("gc_last", JSON.stringify(summary));
          yield* setConfig("gc_state", "");
          yield* Effect.logInfo(
            `gc ${state.runId} (${state.reason}): deleted ${state.stats.deletedObjects} objects (${state.stats.deletedBytes} bytes), rewrote ${state.stats.packsRewritten} packs, ${state.stats.r2BytesFreed} R2 bytes freed, ${state.stats.deferred} deferred; database ${state.stats.databaseBytesBefore} -> ${state.stats.databaseBytesAfter} bytes`,
          );
          // A clone bundle cut before refs were removed still carries what
          // they reached: cut one for the current refs.
          const bundle = yield* readBundle;
          if (state.stats.deletedObjects > 0 && bundle !== undefined) {
            const refs = yield* sql.all<RefRow>(`SELECT name, oid FROM refs ORDER BY name`);
            if (
              hashRefs(refs.map((ref) => ({ name: ref.name, oid: ref.oid }))) !== bundle.refsHash
            ) {
              yield* upsertJob("bundle", String(now + 5_000));
              yield* armAlarmAt(now + 5_000);
            }
          }
        });

      /** The repo's current clone bundle, if one has been cut. */
      /**
       * Pushes the denormalised display fields to the Registry so listing
       * repos never has to wake this DO (DESIGN.md §15 bottleneck 7).
       * Best-effort: the DO remains the source of truth, and a failed
       * refresh only makes a listing momentarily stale.
       */
      const syncSummary = Effect.fn(function* (meta: RepoMetaData) {
        yield* registry
          .updateSummary(meta.repoId, {
            defaultBranch: meta.defaultBranch,
            readOnly: meta.readOnly,
            status: meta.status,
            public: meta.public,
          })
          .pipe(Effect.ignore);
      });

      /** Re-reads metadata and refreshes the Registry summary. */
      const refreshSummary: Effect.Effect<void, never, RuntimeContext> = readMeta.pipe(
        Effect.flatMap((meta) => (meta === undefined ? Effect.void : syncSummary(meta))),
        Effect.ignore,
      );

      /** The current bundle's sorted member oids (DESIGN §22.18), cached per bundle. */
      let bundleMembers: { readonly key: string; readonly oids: Uint8Array } | undefined;
      const readBundleMembers = Effect.fn(function* (bundle: BundleInfo) {
        if (bundleMembers?.key === bundle.key) return bundleMembers.oids;
        const object = yield* blobs
          .get(bundle.key.replace(/\.pack$/, ".oids"))
          .pipe(
            Effect.mapError((error) =>
              StoreError.make({ reason: `bundle members: ${error.reason}` }),
            ),
          );
        if (object === null) return undefined;
        const oids = yield* object.bytes.pipe(
          Effect.mapError((error) =>
            StoreError.make({ reason: `bundle members: ${error.reason}` }),
          ),
        );
        bundleMembers = { key: bundle.key, oids };
        return oids;
      });

      const readBundle: Effect.Effect<BundleInfo | undefined, StoreError> = getConfig(
        "bundle",
      ).pipe(
        Effect.map((value) =>
          value === undefined ? undefined : (JSON.parse(value) as BundleInfo),
        ),
      );

      /**
       * Republishes the repo's head snapshot (DESIGN.md §21): a tiny
       * JSON object in the BlobStore from which the Worker serves
       * anonymous public reads — the upload-pack advertisement and
       * bundle-covered clones — without waking this DO. Called after
       * every commit that changes what an anonymous reader can see.
       *
       * Best-effort by design: it runs AFTER the SQLite commit (which
       * stays authoritative), so a failed write only leaves a stale
       * snapshot that the next mutation — or the post-push bundle
       * alarm, seconds later — repairs.
       */
      const writeHeadSnapshotOnce: Effect.Effect<void, never, RuntimeContext> = Effect.gen(
        function* () {
          const meta = yield* requireMeta;
          // A purge deletes the snapshot first; never write it back.
          if (meta.status === "deleting") return;
          const refs = yield* listAllRefs(meta.repoId);
          const bundle = yield* readBundle;
          const snapshot: HeadSnapshot = {
            v: 1,
            repoId: meta.repoId,
            owner: meta.owner,
            name: meta.name,
            public: meta.public,
            readOnly: meta.readOnly,
            defaultBranch: meta.defaultBranch,
            refs,
            bundle,
          };
          const body = utf8Encode(encodeHeadSnapshot(snapshot));
          // One retry: a same-key write can be throttled by the store.
          yield* blobs
            .put(headKey(meta.repoId), body)
            .pipe(
              Effect.catch(() =>
                Effect.sleep("250 millis").pipe(
                  Effect.andThen(blobs.put(headKey(meta.repoId), body)),
                ),
              ),
            );
        },
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`head snapshot write failed: ${describeError(error)}`),
        ),
        Effect.asVoid,
      );

      /**
       * Head-snapshot writes are single-flight and spaced (DESIGN §22.17).
       * R2 accepts about one write per second to one key and answers 429
       * above that; with every push writing the snapshot, ~10% of writes
       * failed under 8 pushes/s, and concurrent writes could land out of
       * order, leaving an older ref list in place until the next push. Now
       * only one write runs at a time, at most one per
       * {@link HEAD_SNAPSHOT_SPACING_MS}, and the requests that arrive
       * meanwhile share one follow-up write that reads the refs after all
       * of their commits.
       *
       * {@link writeHeadSnapshot} waits for a write that started after the
       * call, so a push answers only once the DO-less advertisement shows
       * its refs: a client that pushes and then fetches or clones (through
       * the snapshot) sees what it pushed. Under load a push waits up to
       * about one spacing interval for its shared write.
       */
      let snapshotQueued: Deferred.Deferred<void> | undefined;
      let snapshotRunning = false;
      let snapshotLastStart = 0;
      const drainSnapshots: Effect.Effect<void, never, RuntimeContext> = Effect.gen(function* () {
        while (snapshotQueued !== undefined) {
          const wait =
            snapshotLastStart + HEAD_SNAPSHOT_SPACING_MS - (yield* Clock.currentTimeMillis);
          if (wait > 0) yield* Effect.sleep(wait);
          const batch = snapshotQueued;
          snapshotQueued = undefined;
          snapshotLastStart = yield* Clock.currentTimeMillis;
          yield* writeHeadSnapshotOnce;
          yield* Deferred.succeed(batch, undefined);
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            snapshotRunning = false;
          }),
        ),
      );
      const enqueueHeadSnapshot: Effect.Effect<
        Deferred.Deferred<void>,
        never,
        RuntimeContext
      > = Effect.gen(function* () {
        if (snapshotQueued === undefined) snapshotQueued = yield* Deferred.make<void>();
        const mine = snapshotQueued;
        if (!snapshotRunning) {
          snapshotRunning = true;
          yield* Effect.forkDetach(drainSnapshots);
        }
        return mine;
      });
      const writeHeadSnapshot: Effect.Effect<void, never, RuntimeContext> =
        enqueueHeadSnapshot.pipe(Effect.flatMap(Deferred.await));

      /** Superseded bundles awaiting deletion (DESIGN §22.17). */
      const readPendingBundleDeletes = getConfig("bundles_pending_delete").pipe(
        Effect.map(
          (raw) =>
            (raw === undefined || raw === "" ? [] : JSON.parse(raw)) as Array<{
              keys: Array<string>;
              at: number;
            }>,
        ),
      );
      /** Deletes superseded bundles once their grace period has passed. */
      const deleteSupersededBundles = Effect.gen(function* () {
        const pending = yield* readPendingBundleDeletes;
        if (pending.length === 0) return;
        const now = yield* Clock.currentTimeMillis;
        const due = pending.filter((entry) => now - entry.at > BUNDLE_GRACE_MS);
        if (due.length === 0) return;
        yield* blobs.delete(due.flatMap((entry) => entry.keys)).pipe(Effect.ignore);
        yield* setConfig(
          "bundles_pending_delete",
          JSON.stringify(pending.filter((entry) => now - entry.at <= BUNDLE_GRACE_MS)),
        );
      });

      /**
       * Counts what arrived since the last bundle cut and schedules a re-cut
       * when the policy above says it is due (DESIGN §22.17). Runs off the
       * response path; costs two config reads and one write per push.
       */
      const scheduleBundle = (newObjects: number) =>
        Effect.gen(function* () {
          const lag = Number((yield* getConfig("bundle_lag")) ?? "0") + newObjects;
          yield* setConfig("bundle_lag", String(lag));
          const scheduled = yield* sql.first<{ kind: string }>(
            `SELECT kind FROM jobs WHERE kind = 'bundle'`,
          );
          if (scheduled !== undefined) return;
          let cutAt = Number((yield* getConfig("bundle_cut_at")) ?? "0");
          let count = Number((yield* getConfig("bundle_count")) ?? "0");
          if (cutAt === 0) {
            // A bundle cut before this policy existed records only its info.
            const bundle = yield* readBundle;
            if (bundle !== undefined) {
              cutAt = bundle.createdAt;
              count = bundle.objectCount;
            }
          }
          const now = yield* Clock.currentTimeMillis;
          if (
            cutAt > 0 &&
            lag < Math.max(BUNDLE_MIN_NEW_OBJECTS, count * BUNDLE_MIN_NEW_FRACTION)
          ) {
            return;
          }
          const due =
            cutAt > 0
              ? Math.max(now + BUNDLE_SETTLE_MS, cutAt + BUNDLE_MIN_INTERVAL_MS)
              : now + BUNDLE_FIRST_SETTLE_MS;
          yield* upsertJob("bundle", String(due));
          yield* armAlarmAt(due);
        });

      /**
       * Cuts a clone bundle for the current refs (DESIGN.md §12.2) so future
       * clones are served as bytes from R2 instead of a fresh closure walk.
       */
      /**
       * Plans a delta-compressed bundle (DESIGN §22.19) and has the Worker
       * build it: the plan is the closure plus where each object's stored
       * bytes are and the name it was reached under. This DO only answers
       * the builder's batched row reads while it works.
       */
      const cutDeltaBundle = (
        repoId: string,
        refs: ReadonlyArray<{ readonly name: string; readonly oid: string }>,
        entries: ReadonlyArray<ManifestEntry>,
        names: ReadonlyMap<string, string>,
      ) =>
        Effect.gen(function* () {
          const coords = new Map<
            string,
            {
              location: string;
              r2_key: string | null;
              pack_id: string | null;
              pack_offset: number | null;
            }
          >();
          const oids = entries.map((entry) => entry.oid);
          for (let at = 0; at < oids.length; at += 2_000) {
            const rows = yield* sql.inChunks<{
              oid: string;
              location: string;
              r2_key: string | null;
              pack_id: string | null;
              pack_offset: number | null;
            }>(
              (ph) =>
                `SELECT oid, location, r2_key, pack_id, pack_offset FROM objects WHERE oid IN (${ph}) AND ${LIVE_OBJECTS}`,
              oids.slice(at, at + 2_000),
            );
            for (const row of rows) coords.set(row.oid, row);
            yield* yieldToLoop;
          }
          const planned: Array<BundlePlanEntry> = [];
          for (const entry of entries) {
            const row = coords.get(entry.oid);
            if (row === undefined) {
              return yield* StoreError.make({ reason: `bundle: ${entry.oid} vanished` });
            }
            planned.push({
              oid: entry.oid,
              type: entry.type,
              size: entry.size,
              zsize: entry.zsize,
              location: row.location,
              key:
                row.location === "pack" && row.pack_id !== null
                  ? packKeyOfRow(repoId, { pack_id: row.pack_id, r2_key: row.r2_key })
                  : row.location === "r2"
                    ? (row.r2_key ?? undefined)
                    : undefined,
              offset: row.pack_offset ?? undefined,
              name: names.get(entry.oid),
            });
          }
          const refsHash = hashRefs(refs);
          const plan: BundlePlan = {
            repoId,
            key: bundleKey(repoId, refsHash),
            refsHash,
            refs,
            entries: planned,
          };
          const token = Redacted.value(yield* internalSecret);
          const response = yield* Effect.tryPromise({
            try: () =>
              selfFetcher!.fetch(`https://self${BUNDLE_ROUTE}`, {
                method: "POST",
                headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
                body: JSON.stringify(plan),
              }),
            catch: (error) => StoreError.make({ reason: `bundle route: ${String(error)}` }),
          });
          const text = yield* Effect.tryPromise({
            try: () => response.text(),
            catch: (error) => StoreError.make({ reason: `bundle route: ${String(error)}` }),
          });
          if (response.status !== 200) {
            return yield* StoreError.make({
              reason: `bundle route ${response.status}: ${text.slice(0, 300)}`,
            });
          }
          return JSON.parse(text) as BundleInfo;
        });

      const runBundleAlarm = Effect.gen(function* () {
        const meta = yield* requireMeta;
        const objects = storeFor(meta.repoId);
        yield* deleteSupersededBundles;
        // What arrives from here on is not in this cut.
        yield* setConfig("bundle_lag", "0");
        const refRows = yield* sql.all<RefRow>(`SELECT name, oid FROM refs ORDER BY name`);
        const shallowRoots = JSON.parse(
          (yield* getConfig("shallow_roots")) ?? "[]",
        ) as ReadonlyArray<string>;
        const names = new Map<string, string>();
        const closure = yield* computeClosure({ sql, objects, names })({
          wants: refRows.map((ref) => ref.oid),
          haves: [],
          clientShallow: [],
          repoShallow: shallowRoots,
        }).pipe(
          Effect.catchTag("ManifestTooLarge", (error) =>
            Effect.fail(StoreError.make({ reason: `bundle: ${error._tag}` })),
          ),
        );
        const refs = refRows.map((ref) => ({ name: ref.name, oid: ref.oid }));
        const delta =
          selfFetcher === undefined || shallowRoots.length > 0 || closure.entries.length === 0
            ? undefined
            : yield* cutDeltaBundle(meta.repoId, refs, closure.entries, names).pipe(
                Effect.catch((error) =>
                  Effect.as(
                    Effect.logWarning(
                      `delta bundle failed, cutting a plain one: ${describeError(error)}`,
                    ),
                    undefined,
                  ),
                ),
              );
        const info =
          delta ??
          (yield* runBundleJob({
            repoId: meta.repoId,
            refs,
            entries: closure.entries,
            packStream: (entries) => packStream(entries, objects),
            blobs,
          }));
        if (info !== undefined) {
          const previous = yield* readBundle;
          if (previous !== undefined && previous.key !== info.key) {
            const pending = yield* readPendingBundleDeletes;
            pending.push({
              keys: [
                previous.key,
                previous.key.replace(/\.pack$/, ".sideband"),
                previous.key.replace(/\.pack$/, ".oids"),
              ],
              at: yield* Clock.currentTimeMillis,
            });
            yield* setConfig("bundles_pending_delete", JSON.stringify(pending));
          }
          yield* setConfig("bundle_cut_at", String(info.createdAt));
          yield* setConfig("bundle_count", String(info.objectCount));
          yield* setConfig("bundle", JSON.stringify(info));
          // The snapshot now names a bundle covering the current refs —
          // full anonymous clones go DO-less from here (DESIGN.md §21).
          yield* writeHeadSnapshot;
        }
        yield* sql.run(`DELETE FROM jobs WHERE kind = 'bundle'`);
      });

      const runImportAlarm = (job: JobRow) =>
        Effect.gen(function* () {
          const meta = yield* requireMeta;
          const detail = JSON.parse(job.detail ?? "{}") as {
            readonly source: ImportSource;
            readonly attempts?: number;
          };
          const attempts = detail.attempts ?? 0;
          const outcome = yield* Effect.result(
            runImport({ source: detail.source }).pipe(Effect.provide(FetchHttpClient.layer)),
          );
          if (Result.isFailure(outcome)) {
            if (attempts + 1 >= 3) {
              yield* sql.run(
                `UPDATE jobs SET state = 'failed', detail = ?, updated_at = ? WHERE kind = 'import'`,
                JSON.stringify({ ...detail, error: outcome.failure.reason }),
                yield* Clock.currentTimeMillis,
              );
              // Give the empty repo back rather than wedging in 'importing'.
              yield* setConfig("status", "ready");
              yield* refreshSummary;
              yield* refreshSummary;
              return;
            }
            yield* sql.run(
              `UPDATE jobs SET detail = ?, updated_at = ? WHERE kind = 'import'`,
              JSON.stringify({ ...detail, attempts: attempts + 1 }),
              yield* Clock.currentTimeMillis,
            );
            yield* armAlarmAt((yield* Clock.currentTimeMillis) + 15_000);
            return;
          }
          const result = outcome.success;
          const objects = storeFor(meta.repoId);
          const pushId = yield* ulid();
          // Imports use the same staging lifecycle as pushes: finalize
          // requires an active row, and GC needs it to reap abandoned data.
          yield* sql.run(
            `INSERT INTO pushes (push_id, started_at, state) VALUES (?, ?, 'staging')`,
            pushId,
            yield* Clock.currentTimeMillis,
          );
          yield* upsertJob("gc", null);
          yield* armAlarmAt((yield* Clock.currentTimeMillis) + STAGING_TTL_MS);
          let graph: Array<{
            oid: string;
            tree: string;
            gen: number;
            commitTime: number;
            parents: ReadonlyArray<string>;
          }> = [];
          if (result.pack !== undefined) {
            const ingest = yield* ingestPack(result.pack, {
              store: objects,
              pushId,
              allowMissingParents: true,
            }).pipe(
              Effect.mapError((error) =>
                StoreError.make({
                  reason:
                    error._tag === "PackIngestError"
                      ? `import ingest: ${error.reason}`
                      : error.reason,
                }),
              ),
            );
            // Connectivity: hard edges only — shallow imports may lack
            // parent commits (they become walk boundaries).
            const missing = yield* objects.missingObjects([...ingest.referenced], pushId);
            if (missing.length > 0) {
              return yield* StoreError.make({
                reason: `import produced ${missing.length} dangling objects`,
              });
            }
            graph = yield* computeGraphRows(ingest.commits);
            // A depth-limited import leaves parents un-ingested: record the
            // boundary commits so upload-pack serves this repo as shallow
            // (walk bound + `shallow` lines — see handleUploadPack).
            const parentOids = Array.from(
              new Set(ingest.commits.flatMap((commit) => commit.parents)),
            );
            const missingParents = new Set(yield* objects.missingObjects(parentOids, pushId));
            if (missingParents.size > 0) {
              const shallowRoots = ingest.commits
                .filter((commit) => commit.parents.some((parent) => missingParents.has(parent)))
                .map((commit) => commit.oid);
              yield* setConfig("shallow_roots", JSON.stringify(shallowRoots));
            }
          }
          const commands: Array<RefCommand> = result.refs.map((ref) => ({
            oldOid: ZERO_OID,
            newOid: ref.oid,
            ref: ref.name,
          }));
          const results = yield* finalizeRefTxn({
            commands,
            atomic: false,
            unconditional: true,
            pushId,
            graph,
          });
          const rejected = results.find((ref) => !ref.ok);
          if (rejected !== undefined) {
            return yield* StoreError.make({
              reason: `import ref ${rejected.ref}: ${rejected.reason}`,
            });
          }
          yield* flipPush(pushId);
          if (result.defaultBranch !== null) {
            yield* setConfig("default_branch", result.defaultBranch);
          }
          yield* setConfig("status", "ready");
          yield* refreshSummary;
          yield* writeHeadSnapshot;
          yield* sql.run(`DELETE FROM jobs WHERE kind = 'import'`);
        });

      const runForkAlarm = (job: JobRow) =>
        Effect.gen(function* () {
          const detail = JSON.parse(job.detail ?? "{}") as {
            readonly parentRepoId: string;
            readonly attempts?: number;
          };
          const parentStub = selfNamespace.getByName(detail.parentRepoId) as unknown as RepoStub;
          const applied = yield* Effect.result(
            runForkJob({
              sql,
              snapshot: parentStub.snapshotRows(),
            }),
          );
          if (Result.isFailure(applied)) {
            const attempts = (detail.attempts ?? 0) + 1;
            if (attempts >= 3) {
              yield* sql.run(
                `UPDATE jobs SET state = 'failed', detail = ?, updated_at = ? WHERE kind = 'fork'`,
                JSON.stringify({ ...detail, error: applied.failure.reason }),
                yield* Clock.currentTimeMillis,
              );
              yield* setConfig("status", "ready");
              yield* refreshSummary;
              yield* refreshSummary;
              return;
            }
            yield* sql.run(
              `UPDATE jobs SET detail = ?, updated_at = ? WHERE kind = 'fork'`,
              JSON.stringify({ ...detail, attempts }),
              yield* Clock.currentTimeMillis,
            );
            yield* armAlarmAt((yield* Clock.currentTimeMillis) + 15_000);
            return;
          }
          yield* setConfig("status", "ready");
          yield* refreshSummary;
          yield* writeHeadSnapshot;
          yield* sql.run(`DELETE FROM jobs WHERE kind = 'fork'`);
        });

      /** Returns true when storage was wiped (stop touching SQLite). */
      const runPurgeAlarm = Effect.gen(function* () {
        const meta = yield* readMeta;
        if (meta === undefined) return true;
        const registryStub = registry;
        const outcome = yield* runPurgeJob({
          repoId: meta.repoId,
          blobs,
          // RuntimeContext is genuinely satisfied here (we run inside the
          // DO); discharge the coloring so the purge job's deps stay R=never.
          forkCount: registryStub.bumpForkCount(meta.repoId, 0).pipe(
            Effect.mapError((error) => StoreError.make({ reason: String(error) })),
            Effect.provide(RuntimeContext.phantom),
          ),
          deleteAllStorage: Effect.gen(function* () {
            if (meta.forkOf !== null) yield* registryStub.removeRow(meta.repoId);
            yield* state.storage.deleteAll();
          }).pipe(
            Effect.mapError((error) => StoreError.make({ reason: String(error) })),
            Effect.provide(RuntimeContext.phantom),
          ),
          removeRegistryRow: registryStub.removeRow(meta.repoId).pipe(
            Effect.mapError((error) => StoreError.make({ reason: String(error) })),
            Effect.provide(RuntimeContext.phantom),
          ),
        });
        if (outcome._tag === "continue") {
          yield* armAlarmAt(
            (yield* Clock.currentTimeMillis) + (outcome.forkPinned ? 60_000 : 5_000),
          );
          return false;
        }
        yield* state.storage.deleteAlarm();
        return true;
      });

      // ── the shape ────────────────────────────────────────────────────────
      const shape: GitRepoShape = {
        initRepo: (input) => bootstrap(input, "ready").pipe(Effect.tap(() => writeHeadSnapshot)),

        startImport: Effect.fn(function* (input: StartImportInput) {
          const result = yield* bootstrap(input, "importing");
          yield* upsertJob("import", JSON.stringify({ source: input.source }));
          yield* armAlarmAt(yield* Clock.currentTimeMillis);
          return result;
        }),

        startFork: Effect.fn(function* (input: StartForkInput) {
          const result = yield* bootstrap(input, "forking");
          yield* upsertJob("fork", JSON.stringify({ parentRepoId: input.parentRepoId }));
          yield* armAlarmAt(yield* Clock.currentTimeMillis);
          return result;
        }),

        startCompact: Effect.fn(function* () {
          yield* requireMeta;
          yield* upsertJob("compact", null);
          yield* armAlarmAt(yield* Clock.currentTimeMillis);
        }),

        startGc: Effect.fn(function* (input?: StartGcInput) {
          yield* requireMeta;
          const graceMs = Math.max(0, Math.floor(input?.graceMs ?? GC_DEFAULT_GRACE_MS));
          if ((yield* readJson<GcRunState>("gc_state")) === undefined) {
            const next: GcNext = {
              at: yield* Clock.currentTimeMillis,
              graceMs,
              reason: "requested",
            };
            yield* setConfig("gc_next", JSON.stringify(next));
            yield* armGcJob(next.at);
          }
          return yield* gcStatus;
        }),

        readGcStatus: Effect.fn(function* () {
          yield* requireMeta;
          return yield* gcStatus;
        }),

        startPurge: Effect.fn(function* () {
          const meta = yield* requireMeta;
          yield* setConfig("status", "deleting");
          // Kill the DO-less fast path NOW — the prefix drain gets the
          // rest, but anonymous reads must stop serving immediately.
          yield* blobs.delete(headKey(meta.repoId)).pipe(Effect.ignore);
          yield* refreshSummary;
          yield* upsertJob("purge", null);
          yield* armAlarmAt(yield* Clock.currentTimeMillis);
        }),

        getRepoMeta: Effect.fn(function* () {
          const meta = yield* requireMetaStats;
          return meta;
        }),

        readRowZData: Effect.fn(function* (oids: ReadonlyArray<string>) {
          const rows = yield* sql.inChunks<{ oid: string; zdata: ArrayBuffer | null }>(
            (ph) =>
              `SELECT oid, zdata FROM objects WHERE oid IN (${ph}) AND location = 'row' AND ${LIVE_OBJECTS}`,
            oids,
          );
          const byOid = new Map(rows.map((row) => [row.oid, row.zdata]));
          let total = 0;
          for (const oid of oids) total += 4 + (byOid.get(oid)?.byteLength ?? 0);
          const out = new Uint8Array(total);
          const view = new DataView(out.buffer);
          let at = 0;
          for (const oid of oids) {
            const zdata = byOid.get(oid);
            if (zdata === undefined || zdata === null) {
              view.setUint32(at, 0xffffffff);
              at += 4;
              continue;
            }
            view.setUint32(at, zdata.byteLength);
            out.set(new Uint8Array(zdata), at + 4);
            at += 4 + zdata.byteLength;
          }
          return out;
        }),

        readMeta: Effect.fn(function* () {
          return yield* requireMeta;
        }),

        updateRepoMeta: Effect.fn(function* (patch: RepoMetaPatch) {
          const meta = yield* requireMeta;
          if (patch.defaultBranch !== undefined) {
            const ref = yield* sql.first<RefRow>(
              `SELECT name, oid FROM refs WHERE name = ?`,
              `refs/heads/${patch.defaultBranch}`,
            );
            if (ref === undefined) {
              return yield* RefNotFound.make({
                ref: `refs/heads/${patch.defaultBranch}`,
              });
            }
            yield* setConfig("default_branch", patch.defaultBranch);
          }
          if (patch.description !== undefined) {
            if (patch.description === null) {
              yield* sql.run(`DELETE FROM config WHERE key = 'description'`);
            } else {
              yield* setConfig("description", patch.description);
            }
          }
          if (patch.readOnly !== undefined) {
            yield* setConfig("read_only", patch.readOnly ? "1" : "0");
          }
          if (patch.public !== undefined) {
            yield* setConfig("public", patch.public ? "1" : "0");
          }
          const updated = yield* readMetaStats;
          const result = updated ?? meta;
          // Keep the Registry's denormalised copy in step (listing reads it).
          yield* syncSummary(result);
          yield* writeHeadSnapshot;
          return result;
        }),

        listRefs: Effect.fn(function* (prefix?: string) {
          const meta = yield* requireMeta;
          const refs = yield* listAllRefs(meta.repoId, prefix);
          const headRef = `refs/heads/${meta.defaultBranch}`;
          const headExists = yield* sql.first<RefRow>(
            `SELECT name, oid FROM refs WHERE name = ?`,
            headRef,
          );
          return {
            head: headExists === undefined ? null : headRef,
            refs,
          } satisfies RefsPage;
        }),

        getRef: Effect.fn(function* (name: string) {
          const meta = yield* requireMeta;
          const row = yield* sql.first<RefRow>(`SELECT name, oid FROM refs WHERE name = ?`, name);
          if (row === undefined) {
            return yield* RefNotFound.make({ ref: name });
          }
          const peeled = name.startsWith("refs/tags/")
            ? yield* peelOid(meta.repoId, row.oid)
            : undefined;
          return peeled === undefined
            ? { name: row.name, oid: row.oid }
            : ({ name: row.name, oid: row.oid, peeled } satisfies RefData);
        }),

        updateRef: Effect.fn(function* (input: UpdateRefInput) {
          const meta = yield* requireMeta;
          if (meta.readOnly) {
            return yield* ReadOnlyRepo.make({});
          }
          const objects = storeFor(meta.repoId);
          const exists = yield* objects.has(input.newOid);
          if (!exists) {
            return yield* ObjectNotFound.make({ oid: input.newOid });
          }
          yield* sql.transactionSync<string | null, RefConflict | ObjectNotFound>(
            (raw, rollback) => {
              // Again inside the transaction: a GC sweep may have deleted the
              // object since the check above, or be deleting what it reaches
              // (DESIGN §22.22). Otherwise it, and its closure, is kept.
              if (
                raw
                  .exec(`SELECT 1 FROM objects WHERE oid = ? AND ${LIVE_OBJECTS}`, input.newOid)
                  .toArray().length === 0 ||
                doomedSync(raw, [input.newOid]).size > 0
              )
                rollback(ObjectNotFound.make({ oid: input.newOid }));
              freshenSync(raw, [input.newOid]);
              const rows = raw
                .exec<RefRow>(`SELECT name, oid FROM refs WHERE name = ?`, input.name)
                .toArray();
              const current = rows.length > 0 ? rows[0]!.oid : null;
              if (input.expectedOid !== undefined) {
                const expected = input.expectedOid; // string | null
                if (current !== expected) {
                  rollback(
                    RefConflict.make({
                      ref: input.name,
                      currentOid: current === null ? null : asOid(current),
                    }),
                  );
                }
              }
              raw.exec(
                `INSERT INTO refs (name, oid) VALUES (?, ?)
               ON CONFLICT (name) DO UPDATE SET oid = excluded.oid`,
                input.name,
                input.newOid,
              );
              return current;
            },
          );
          yield* writeHeadSnapshot;
          return { name: input.name, oid: input.newOid } satisfies RefData;
        }),

        removeRef: Effect.fn(function* (input: RemoveRefInput) {
          const meta = yield* requireMeta;
          if (meta.readOnly) {
            return yield* ReadOnlyRepo.make({});
          }
          yield* sql.transactionSync<void, RefConflict | RefNotFound>((raw, rollback) => {
            const rows = raw
              .exec<RefRow>(`SELECT name, oid FROM refs WHERE name = ?`, input.name)
              .toArray();
            if (rows.length === 0) {
              rollback(RefNotFound.make({ ref: input.name }));
            }
            const current = rows[0]!.oid;
            if (input.expectedOid !== undefined && current !== input.expectedOid) {
              rollback(
                RefConflict.make({
                  ref: input.name,
                  currentOid: asOid(current),
                }),
              );
            }
            raw.exec(`DELETE FROM refs WHERE name = ?`, input.name);
          });
          yield* writeHeadSnapshot;
        }),

        beginPush: Effect.fn(function* (_input: BeginPushInput) {
          const meta = yield* requireMeta;
          if (meta.readOnly) {
            return {
              _tag: "denied",
              reason: "repository is read-only",
            } as const;
          }
          const pushId = yield* ulid();
          yield* sql.run(
            `INSERT INTO pushes (push_id, started_at, state) VALUES (?, ?, 'staging')`,
            pushId,
            yield* Clock.currentTimeMillis,
          );
          return { _tag: "ok", pushId } as const;
        }),

        stagePush: Effect.fn(function* (pushId: string, batch: Uint8Array) {
          const meta = yield* requireMeta;
          yield* storeFor(meta.repoId).insertStagedBatch(pushId, decodeStagedBatch(batch));
        }),

        abortPush: Effect.fn(function* (pushId: string, packIds: ReadonlyArray<string> = []) {
          yield* requireMeta;
          return yield* sql.transactionSync((raw) => {
            const push = raw
              .exec<{ state: string }>(`SELECT state FROM pushes WHERE push_id = ?`, pushId)
              .toArray()[0];
            if (push?.state === "committed") return false;
            // Rows another push also staged pass to it; the rest go.
            releaseStagedSync(raw, pushId);
            raw.exec(`DELETE FROM pushes WHERE push_id = ? AND state = 'staging'`, pushId);
            // Another concurrent push may share staged rows. Retain any
            // shared pack bytes even though this transaction has been aborted.
            for (const packId of packIds) {
              if (
                raw.exec(`SELECT 1 FROM objects WHERE pack_id = ? LIMIT 1`, packId).toArray()
                  .length > 0
              )
                return false;
            }
            return true;
          });
        }),

        validatePush: Effect.fn(function* (input: CommitPushInput) {
          const meta = yield* requireMeta;
          const referenced = new Set([...input.referenced, ...input.referencedParents]);
          for (const command of input.commands)
            if (command.newOid !== ZERO_OID) referenced.add(command.newOid);
          const missing = yield* storeFor(meta.repoId).missingObjects(
            Array.from(referenced),
            input.pushId,
          );
          if (missing.length > 0)
            return yield* StoreError.make({
              reason: `missing objects (${missing.length})`,
            });
        }),

        readPreparedObject: Effect.fn(function* (pushId: string, oid: Oid, maxBytes: number) {
          const meta = yield* requireMeta;
          const push = yield* sql.first<{ state: string }>(
            `SELECT state FROM pushes WHERE push_id = ?`,
            pushId,
          );
          if (push?.state !== "staging")
            return yield* StoreError.make({
              reason: "push is no longer active",
            });
          return yield* storeFor(meta.repoId).readPrepared(pushId, oid, maxBytes);
        }),

        readPushBase: Effect.fn(function* (oid: Oid) {
          const meta = yield* requireMeta;
          return yield* ingestStoreOf(storeFor(meta.repoId)).readBase(oid);
        }),

        commitPush: Effect.fn(function* (input: CommitPushInput) {
          const meta = yield* requireMeta;
          const objects = storeFor(meta.repoId);
          const startedAt = yield* Effect.sync(() => performance.now());
          const since = (from: number) => Effect.sync(() => performance.now() - from);
          const allNg = (reason: string) =>
            input.commands.map((cmd) => ({
              ref: cmd.ref,
              ok: false,
              reason,
            }));
          if (meta.readOnly) return { unpack: "ok", results: allNg("repository is read-only") };
          // Full connectivity check (§3.6 step 5) over the staged rows.
          const referenced = new Set<string>(input.referenced);
          for (const parent of input.referencedParents) referenced.add(parent);
          for (const cmd of input.commands) {
            if (cmd.newOid !== ZERO_OID) referenced.add(cmd.newOid);
          }
          const connectivityStarted = yield* Effect.sync(() => performance.now());
          const sweeps = gcSweeps;
          const missing = yield* objects.missingObjects(Array.from(referenced), input.pushId);
          const connectivityMs = yield* since(connectivityStarted);
          if (missing.length > 0) {
            return {
              unpack: `missing objects (${missing.length})`,
              results: allNg("missing necessary objects"),
            } satisfies CommitPushResult;
          }
          const graph = yield* computeGraphRows(input.commits);
          const finalizeStarted = yield* Effect.sync(() => performance.now());
          const results = yield* finalizeRefTxn({
            commands: input.commands,
            atomic: input.atomic,
            pushId: input.pushId,
            deferFlip: true,
            graph,
            recheck: { oids: Array.from(referenced), sweeps },
          });
          const finalizeMs = yield* since(finalizeStarted);
          // The per-row flip, off the response path (DESIGN §22.14).
          yield* state.waitUntil(flipPush(input.pushId).pipe(Effect.ignore));

          yield* setConfig(
            "last_push",
            JSON.stringify({
              objects: input.stats.objects,
              bytes: input.stats.bytes,
              ingestMs: Math.round(input.stats.ingestMs),
              phases:
                input.stats.phases === undefined
                  ? undefined
                  : Object.fromEntries(
                      Object.entries(input.stats.phases).map(([k, v]) => [k, Math.round(v)]),
                    ),
              stageMs: Math.round(input.stats.stageMs),
              connectivityMs: Math.round(connectivityMs),
              finalizeMs: Math.round(finalizeMs),
              totalMs: Math.round(yield* since(startedAt)),
            } satisfies PushStatsData),
          ).pipe(Effect.ignore);

          // Post-commit bookkeeping off the response path: staged-row GC
          // and, once enough loose bytes have accumulated, compaction into
          // an R2 pack (DESIGN.md §12.1).
          yield* state.waitUntil(
            upsertJob("gc", null).pipe(
              Effect.flatMap(() => armAlarmAt(Date.now() + STAGING_TTL_MS)),
              Effect.flatMap(() => shouldCompact(sql)),
              Effect.flatMap((due) =>
                due
                  ? upsertJob("compact", null).pipe(
                      Effect.flatMap(() => armAlarmAt(Date.now() + 1_000)),
                    )
                  : Effect.void,
              ),
              // Re-cut the clone bundle only when enough has arrived since the
              // last cut (DESIGN §22.17); clones in between are served as the
              // bundle plus an increment.
              Effect.flatMap(() => scheduleBundle(input.stats.objects)),
              Effect.ignore,
            ),
          );
          return { unpack: "ok", results } satisfies CommitPushResult;
        }),

        readObject: Effect.fn(function* (input: ReadObjectInput) {
          const meta = yield* requireMeta;
          const objects = storeFor(meta.repoId);
          const objectMeta = yield* objects.getMeta(input.oid);
          if (objectMeta === undefined) {
            return yield* ObjectNotFound.make({ oid: input.oid });
          }
          const actual = objectTypeName(objectMeta.type);
          if (input.expect !== undefined && actual !== input.expect) {
            return yield* WrongObjectType.make({
              oid: input.oid,
              expected: input.expect,
              actual,
            });
          }
          const content = yield* objects.readContent(input.oid);
          return {
            oid: input.oid,
            type: actual,
            size: objectMeta.size,
            content,
          } satisfies ObjectData;
        }),

        readCommitLog: Effect.fn(function* (input: CommitLogInput) {
          const meta = yield* requireMeta;
          const objects = storeFor(meta.repoId);
          const limit = Math.max(1, Math.min(input.limit ?? 20, 100));

          // Resolve the starting commit.
          const start = yield* resolveRevision(meta.defaultBranch, input.ref);

          // Commit-time-ordered walk (v1: recomputed from the start each
          // page; the cursor is the last emitted oid).
          const frontier: Array<{ oid: string; time: number }> = [];
          const visited = new Set<string>();
          const items: Array<CommitData> = [];
          let skipping = input.cursor !== undefined;
          let hasMore = false;

          const pushFrontier = Effect.fn(function* (oid: string) {
            if (visited.has(oid)) return;
            visited.add(oid);
            const row = yield* sql.first<{ commit_time: number }>(
              `SELECT commit_time FROM commits WHERE oid = ?`,
              oid,
            );
            if (row !== undefined) {
              frontier.push({ oid, time: row.commit_time });
            }
          });
          // The start may be a tag — peel to a commit.
          const startMeta = yield* objects.getMeta(start);
          if (startMeta === undefined) {
            return yield* RefNotFound.make({ ref: input.ref ?? "HEAD" });
          }
          const startCommit =
            startMeta.type === ObjectType.tag
              ? yield* peelOid(meta.repoId, start).pipe(Effect.map((peeled) => peeled ?? start))
              : start;
          yield* pushFrontier(startCommit);

          while (frontier.length > 0) {
            // pop max commit_time
            let best = 0;
            for (let i = 1; i < frontier.length; i++) {
              if (frontier[i]!.time > frontier[best]!.time) best = i;
            }
            const [next] = frontier.splice(best, 1);
            const oid = next!.oid;
            const parents = yield* sql.all<{ parent: string; ord: number }>(
              `SELECT parent, ord FROM commit_parents WHERE oid = ? ORDER BY ord`,
              oid,
            );
            for (const parent of parents) {
              yield* pushFrontier(parent.parent);
            }
            if (skipping) {
              if (oid === input.cursor) skipping = false;
              continue;
            }
            if (items.length >= limit) {
              hasMore = true;
              break;
            }
            const content = yield* objects.readContent(oid);
            const parsed = yield* parseCommit(content).pipe(
              Effect.mapError((error) => StoreError.make({ reason: error.reason })),
            );
            items.push({
              oid,
              tree: parsed.tree,
              parents: parsed.parents,
              author: {
                name: parsed.author.name,
                email: parsed.author.email,
                date: parsed.author.when,
                tz: parsed.author.tz,
              },
              committer: {
                name: parsed.committer.name,
                email: parsed.committer.email,
                date: parsed.committer.when,
                tz: parsed.committer.tz,
              },
              message: parsed.message,
            });
          }

          return {
            items,
            nextCursor: hasMore ? items[items.length - 1]!.oid : null,
            hasMore,
          } satisfies CommitLogPage;
        }),

        readCommitDiff: Effect.fn(function* (input: { readonly oid: string }) {
          const meta = yield* requireMeta;
          const objects = storeFor(meta.repoId);

          const readCommitOrFail = Effect.fn(function* (oid: string) {
            const objectMeta = yield* objects.getMeta(oid);
            if (objectMeta === undefined) {
              return yield* ObjectNotFound.make({ oid });
            }
            if (objectMeta.type !== ObjectType.commit) {
              return yield* WrongObjectType.make({
                oid,
                expected: "commit",
                actual: objectTypeName(objectMeta.type),
              });
            }
            const content = yield* objects.readContent(oid);
            return yield* parseCommit(content).pipe(
              Effect.mapError((error) => StoreError.make({ reason: error.reason })),
            );
          });

          const commit = yield* readCommitOrFail(input.oid);
          // First-parent diff (the GitHub default for merge commits).
          const parent = commit.parents[0] ?? null;
          const parentTree = parent === null ? undefined : (yield* readCommitOrFail(parent)).tree;

          const result = yield* diffTrees(objects, parentTree, commit.tree);
          return {
            oid: input.oid,
            parent,
            files: result.files,
            truncated: result.truncated,
          } satisfies CommitDiffData;
        }),

        compareCommits: Effect.fn(function* (input: CompareInput) {
          const meta = yield* requireMeta;
          const objects = storeFor(meta.repoId);

          const baseOid = yield* resolveToCommit(meta.repoId, meta.defaultBranch, input.base);
          const headOid = yield* resolveToCommit(meta.repoId, meta.defaultBranch, input.head);

          // The classic merge-base paint walk over the commit-graph tables,
          // ordered by the pre-computed generation number (`gen`, maintained
          // at ingest): a common ancestor's gen is strictly less than any
          // node on a path to it, so processing gen-descending guarantees
          // the first both-flagged pop is a best common ancestor. Nodes
          // carrying both flags propagate both but are counted as neither.
          const BASE = 1;
          const HEAD = 2;
          const BOTH = 3;
          const flags = new Map<string, number>();
          flags.set(baseOid, BASE);
          flags.set(headOid, (flags.get(headOid) ?? 0) | HEAD);
          const heap: Array<WalkHeapNode> = [];
          const timeOf = new Map<string, number>();

          const rowOf = (oid: string) =>
            sql.first<{ gen: number; commit_time: number }>(
              `SELECT gen, commit_time FROM commits WHERE oid = ?`,
              oid,
            );

          // seed (base === head short-circuits: mergeBase = both, 0/0)
          for (const oid of new Set([baseOid, headOid])) {
            const row = yield* rowOf(oid);
            if (row === undefined) {
              return yield* ObjectNotFound.make({ oid });
            }
            heapPush(heap, { oid, gen: row.gen, time: row.commit_time });
            timeOf.set(oid, row.commit_time);
          }

          let mergeBase: string | undefined;
          let aheadBy = 0;
          let behindBy = 0;
          let pops = 0;
          const headSide: Array<string> = [];

          while (heap.length > 0 && pops < MAX_COMPARE_WALK) {
            // stop when nothing in the heap can still change the counts
            if (mergeBase !== undefined && heap.every((n) => (flags.get(n.oid)! & BOTH) === BOTH)) {
              break;
            }
            const node = heapPop(heap);
            pops++;
            const f = flags.get(node.oid)!;
            if ((f & BOTH) === BOTH) {
              if (mergeBase === undefined) mergeBase = node.oid;
            } else if (f === HEAD) {
              aheadBy++;
              headSide.push(node.oid);
            } else {
              behindBy++;
            }
            const parents = yield* sql.all<{ parent: string }>(
              `SELECT parent FROM commit_parents WHERE oid = ? ORDER BY ord`,
              node.oid,
            );
            for (const { parent } of parents) {
              const prev = flags.get(parent) ?? 0;
              const next = prev | f;
              if (next === prev) continue;
              flags.set(parent, next);
              if (prev === 0) {
                const row = yield* rowOf(parent);
                if (row === undefined) continue; // shallow boundary
                heapPush(heap, {
                  oid: parent,
                  gen: row.gen,
                  time: row.commit_time,
                });
                timeOf.set(parent, row.commit_time);
              }
              // already-heaped nodes just get richer flags; no decrease-key
              // needed (flags only grow; both-flagged pops count as neither)
            }
          }
          if (mergeBase === undefined) {
            return yield* NoMergeBase.make({
              base: asOid(baseOid),
              head: asOid(headOid),
            });
          }

          // head-side commits, committer-time descending, capped.
          headSide.sort((a, b) => (timeOf.get(b) ?? 0) - (timeOf.get(a) ?? 0));
          const commitOids = headSide.slice(0, MAX_COMPARE_COMMITS);
          const commits: Array<CommitData> = [];
          for (const oid of commitOids) {
            const content = yield* objects.readContent(oid);
            const parsed = yield* parseCommit(content).pipe(
              Effect.mapError((error) => StoreError.make({ reason: error.reason })),
            );
            commits.push({
              oid,
              tree: parsed.tree,
              parents: parsed.parents,
              author: {
                name: parsed.author.name,
                email: parsed.author.email,
                date: parsed.author.when,
                tz: parsed.author.tz,
              },
              committer: {
                name: parsed.committer.name,
                email: parsed.committer.email,
                date: parsed.committer.when,
                tz: parsed.committer.tz,
              },
              message: parsed.message,
            });
          }

          // three-dot file diff: mergeBase tree vs head tree
          const treeOf = Effect.fn(function* (oid: string) {
            const row = yield* sql.first<{ tree: string }>(
              `SELECT tree FROM commits WHERE oid = ?`,
              oid,
            );
            if (row === undefined) {
              return yield* StoreError.make({
                reason: `commit ${oid} missing from the commit graph`,
              });
            }
            return row.tree;
          });
          const mergeBaseTree = yield* treeOf(mergeBase);
          const headTree = yield* treeOf(headOid);
          const filesResult = yield* diffTrees(objects, mergeBaseTree, headTree);

          return {
            base: baseOid,
            head: headOid,
            mergeBase,
            aheadBy,
            behindBy,
            commits,
            commitsTruncated: headSide.length > MAX_COMPARE_COMMITS || pops >= MAX_COMPARE_WALK,
            files: filesResult.files,
            filesTruncated: filesResult.truncated,
          } satisfies CompareData;
        }),

        readFileAtPath: Effect.fn(function* (input: ReadFileInput) {
          const meta = yield* requireMeta;
          const objects = storeFor(meta.repoId);

          const startOid = yield* resolveRevision(meta.defaultBranch, input.ref);

          // Resolve start → commit → root tree (peel tags on the way).
          const resolveRootTree = Effect.gen(function* () {
            let current = startOid;
            for (let hops = 0; hops < 16; hops++) {
              const objectMeta = yield* objects.getMeta(current);
              if (objectMeta === undefined) {
                return yield* ObjectNotFound.make({ oid: current });
              }
              if (objectMeta.type === ObjectType.tree) return current;
              const content = yield* objects.readContent(current);
              if (objectMeta.type === ObjectType.commit) {
                const parsed = yield* parseCommit(content).pipe(
                  Effect.mapError((error) => StoreError.make({ reason: error.reason })),
                );
                return parsed.tree;
              }
              if (objectMeta.type === ObjectType.tag) {
                const parsed = yield* parseTag(content).pipe(
                  Effect.mapError((error) => StoreError.make({ reason: error.reason })),
                );
                current = parsed.object;
                continue;
              }
              return yield* ObjectNotFound.make({ oid: current });
            }
            return yield* ObjectNotFound.make({ oid: current });
          });
          const rootTree = yield* resolveRootTree;

          const segments = input.path.split("/").filter(Boolean);
          if (segments.length === 0) {
            return yield* ObjectNotFound.make({ oid: rootTree });
          }
          let treeOid = rootTree;
          for (let i = 0; i < segments.length; i++) {
            const content = yield* objects.readContent(treeOid);
            const entries = yield* parseTree(content).pipe(
              Effect.mapError((error) => StoreError.make({ reason: error.reason })),
            );
            const entry = entries.find((e) => e.name === segments[i]);
            if (entry === undefined) {
              return yield* ObjectNotFound.make({ oid: `${input.path}` });
            }
            const kind = treeEntryKind(entry.mode);
            if (i === segments.length - 1) {
              if (kind !== "blob") {
                return yield* ObjectNotFound.make({ oid: input.path });
              }
              const blobMeta = yield* objects.getMeta(entry.oid);
              if (blobMeta === undefined) {
                return yield* ObjectNotFound.make({ oid: entry.oid });
              }
              const blob = yield* objects.readContent(entry.oid);
              return {
                oid: entry.oid,
                mode: entry.mode,
                size: blobMeta.size,
                content: blob,
              } satisfies FileData;
            }
            if (kind !== "tree") {
              return yield* ObjectNotFound.make({ oid: input.path });
            }
            treeOid = entry.oid;
          }
          // unreachable — the loop returns or fails
          return yield* ObjectNotFound.make({ oid: input.path });
        }),

        createPull: Effect.fn(function* (input: CreatePullInput) {
          yield* requireMeta;
          const baseRef = yield* normalizeBranchRef(input.base);
          const headRef = yield* normalizeBranchRef(input.head);
          if (baseRef === headRef) {
            return yield* ValidationError.make({
              message: "base and head must be different branches",
            });
          }
          for (const ref of [baseRef, headRef]) {
            const row = yield* sql.first<RefRow>(`SELECT name, oid FROM refs WHERE name = ?`, ref);
            if (row === undefined) {
              return yield* BranchMissing.make({ ref });
            }
          }
          const duplicate = yield* sql.first<{ number: number }>(
            `SELECT number FROM pulls WHERE state = 'open' AND base_ref = ? AND head_ref = ?`,
            baseRef,
            headRef,
          );
          if (duplicate !== undefined) {
            return yield* PullExists.make({ number: duplicate.number });
          }
          const now = yield* Clock.currentTimeMillis;
          // Allocate the number and insert the row in ONE transaction —
          // the DO's input/output gates make the counter race-free.
          const number = yield* sql.transactionSync((raw) => {
            const seq = raw
              .exec<{ value: string }>(`SELECT value FROM config WHERE key = 'pull_seq'`)
              .toArray()[0];
            const next = (seq === undefined ? 0 : Number(seq.value)) + 1;
            raw.exec(
              `INSERT INTO config (key, value) VALUES ('pull_seq', ?)
               ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
              String(next),
            );
            raw.exec(
              `INSERT INTO pulls (number, title, body, base_ref, head_ref, state, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
              next,
              input.title,
              input.body ?? null,
              baseRef,
              headRef,
              now,
              now,
            );
            return next;
          });
          return {
            number,
            title: input.title,
            body: input.body ?? null,
            baseRef,
            headRef,
            state: "open",
            createdAt: now,
            updatedAt: now,
            mergedAt: null,
            mergeCommit: null,
          } satisfies PullData;
        }),

        listPulls: Effect.fn(function* (input: ListPullsInput) {
          yield* requireMeta;
          const state = input.state ?? "open";
          const limit = Math.max(1, Math.min(input.limit ?? 20, 100));
          const cursor = input.cursor === undefined ? undefined : Number(input.cursor);
          const where: Array<string> = [];
          const bindings: Array<string | number> = [];
          if (state !== "all") {
            where.push("state = ?");
            bindings.push(state);
          }
          if (cursor !== undefined && Number.isFinite(cursor)) {
            where.push("number < ?");
            bindings.push(cursor);
          }
          const rows = yield* sql.all<PullRow>(
            `SELECT * FROM pulls
             ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
             ORDER BY number DESC LIMIT ?`,
            ...bindings,
            limit + 1,
          );
          const items = rows.slice(0, limit).map(rowToPull);
          const hasMore = rows.length > limit;
          return {
            items,
            nextCursor: hasMore ? String(items[items.length - 1]!.number) : null,
            hasMore,
          } satisfies PullsPage;
        }),

        getPull: Effect.fn(function* (number: number) {
          const meta = yield* requireMeta;
          const row = yield* loadPull(number);
          const pull = rowToPull(row);
          const empty = {
            baseOid: null,
            headOid: null,
            mergeBase: null,
            aheadBy: null,
            behindBy: null,
            mergeable: null,
            mergeableReason: null,
          } as const;
          // A merged PR's record is `mergeCommit` — live fields stay null.
          if (pull.state === "merged") {
            return { ...pull, ...empty } satisfies PullDetailData;
          }
          const baseRow = yield* sql.first<RefRow>(
            `SELECT name, oid FROM refs WHERE name = ?`,
            row.base_ref,
          );
          const headRow = yield* sql.first<RefRow>(
            `SELECT name, oid FROM refs WHERE name = ?`,
            row.head_ref,
          );
          if (baseRow === undefined || headRow === undefined) {
            // A branch is gone: everything downstream is uncomputable.
            return {
              ...pull,
              ...empty,
              baseOid: baseRow?.oid ?? null,
              headOid: headRow?.oid ?? null,
            } satisfies PullDetailData;
          }
          const baseTip = baseRow.oid;
          const headTip = headRow.oid;
          const cmp = yield* paintWalk(baseTip, headTip, MAX_PULL_WALK);
          if (cmp.saturated) {
            return {
              ...pull,
              ...empty,
              baseOid: baseTip,
              headOid: headTip,
              mergeableReason: "unknown",
            } satisfies PullDetailData;
          }
          const live = {
            ...pull,
            baseOid: baseTip,
            headOid: headTip,
            mergeBase: cmp.mergeBase ?? null,
            aheadBy: cmp.aheadBy,
            behindBy: cmp.behindBy,
          };
          if (cmp.mergeBase === undefined) {
            // Disjoint histories: our trivial-merge rules can never merge.
            return {
              ...live,
              mergeable: false,
              mergeableReason: "conflict",
            } satisfies PullDetailData;
          }
          if (cmp.mergeBase === headTip) {
            return {
              ...live,
              mergeable: false,
              mergeableReason: "up-to-date",
            } satisfies PullDetailData;
          }
          if (cmp.mergeBase === baseTip) {
            return {
              ...live,
              mergeable: true,
              mergeableReason: "ff",
            } satisfies PullDetailData;
          }
          // Trivial-merge dry run: diff intersection only, no tree building.
          const objects = storeFor(meta.repoId);
          const mbTree = yield* treeOfCommit(cmp.mergeBase);
          const baseChanges = yield* diffTrees(objects, mbTree, yield* treeOfCommit(baseTip));
          const headChanges = yield* diffTrees(objects, mbTree, yield* treeOfCommit(headTip));
          if (baseChanges.truncated || headChanges.truncated) {
            // Can't see every change — conservatively not mergeable.
            return {
              ...live,
              mergeable: false,
              mergeableReason: "conflict",
            } satisfies PullDetailData;
          }
          const conflicts = conflictingPaths(baseChanges.files, headChanges.files);
          return {
            ...live,
            mergeable: conflicts.length === 0,
            mergeableReason: conflicts.length === 0 ? "merge-commit" : "conflict",
          } satisfies PullDetailData;
        }),

        updatePull: Effect.fn(function* (input: UpdatePullInput) {
          yield* requireMeta;
          const row = yield* loadPull(input.number);
          const current = pullStateOf(row.state);
          if (input.state !== undefined && current === "merged") {
            return yield* PullStateConflict.make({
              number: input.number,
              state: "merged",
            });
          }
          const title = input.title ?? row.title;
          const body = input.body === undefined ? row.body : input.body;
          const state = input.state ?? current;
          yield* sql.run(
            `UPDATE pulls SET title = ?, body = ?, state = ?, updated_at = ? WHERE number = ?`,
            title,
            body,
            state,
            yield* Clock.currentTimeMillis,
            input.number,
          );
          return rowToPull(yield* loadPull(input.number));
        }),

        mergePull: Effect.fn(function* (input: MergePullInput) {
          const meta = yield* requireMeta;
          if (meta.readOnly) {
            return yield* ReadOnlyRepo.make({});
          }
          const row = yield* loadPull(input.number);
          const state = pullStateOf(row.state);
          if (state !== "open") {
            return yield* PullStateConflict.make({
              number: input.number,
              state,
            });
          }
          // Both branches must exist — the ref CAS below must NEVER
          // (re)create a deleted base branch.
          const baseRow = yield* sql.first<RefRow>(
            `SELECT name, oid FROM refs WHERE name = ?`,
            row.base_ref,
          );
          if (baseRow === undefined) {
            return yield* BranchMissing.make({ ref: row.base_ref });
          }
          const headRow = yield* sql.first<RefRow>(
            `SELECT name, oid FROM refs WHERE name = ?`,
            row.head_ref,
          );
          if (headRow === undefined) {
            return yield* BranchMissing.make({ ref: row.head_ref });
          }
          const baseTip = baseRow.oid;
          if (input.expectedBaseOid !== undefined && input.expectedBaseOid !== baseTip) {
            return yield* RefConflict.make({
              ref: row.base_ref,
              currentOid: asOid(baseTip),
            });
          }
          const headTip = headRow.oid;
          if (input.expectedHeadOid !== undefined && input.expectedHeadOid !== headTip) {
            return yield* RefConflict.make({
              ref: row.head_ref,
              currentOid: asOid(headTip),
            });
          }
          const cmp = yield* paintWalk(baseTip, headTip, MAX_PULL_MERGE_WALK);
          if (cmp.mergeBase === headTip) {
            return yield* NothingToMerge.make({ number: input.number });
          }
          const now = yield* Clock.currentTimeMillis;

          // ── fast-forward: base is an ancestor of head ──────────────────
          if (cmp.mergeBase === baseTip) {
            // No new objects, no graph rows (all present from the push) —
            // one transaction re-checks the CAS, flips the ref, and stamps
            // the pulls row atomically.
            const pull = yield* sql.transactionSync<PullData, RefConflict>((raw, rollback) => {
              const rows = raw
                .exec<RefRow>(`SELECT name, oid FROM refs WHERE name = ?`, row.base_ref)
                .toArray();
              const currentOid = rows.length > 0 ? rows[0]!.oid : null;
              if (currentOid !== baseTip) {
                rollback(
                  RefConflict.make({
                    ref: row.base_ref,
                    currentOid: currentOid === null ? null : asOid(currentOid),
                  }),
                );
              }
              raw.exec(
                `INSERT INTO refs (name, oid) VALUES (?, ?)
                   ON CONFLICT (name) DO UPDATE SET oid = excluded.oid`,
                row.base_ref,
                headTip,
              );
              raw.exec(
                `UPDATE pulls SET state = 'merged', merged_at = ?, merge_commit = ?, updated_at = ? WHERE number = ?`,
                now,
                headTip,
                now,
                input.number,
              );
              const updated = raw
                .exec<PullRow>(`SELECT * FROM pulls WHERE number = ?`, input.number)
                .toArray()[0]!;
              return rowToPull(updated);
            });
            // The base moved: the head snapshot (which serves clones
            // without waking this object) must say so.
            yield* writeHeadSnapshot;
            return {
              method: "ff",
              oid: headTip,
              pull,
            } satisfies MergePullResult;
          }

          // ── trivial three-way merge commit ─────────────────────────────
          if (cmp.mergeBase === undefined) {
            // Unrelated histories (or a saturated walk): conservative
            // conflict — the server never guesses.
            return yield* MergeConflict.make({
              number: input.number,
              paths: [],
            });
          }
          const objects = storeFor(meta.repoId);
          const mbTree = yield* treeOfCommit(cmp.mergeBase);
          const baseTree = yield* treeOfCommit(baseTip);
          const baseChanges = yield* diffTrees(objects, mbTree, baseTree);
          const headChanges = yield* diffTrees(objects, mbTree, yield* treeOfCommit(headTip));
          if (baseChanges.truncated || headChanges.truncated) {
            // A truncated diff hides changes — conflict detection would be
            // unsound, so refuse conservatively.
            return yield* MergeConflict.make({
              number: input.number,
              paths: [],
            });
          }
          const conflicts = conflictingPaths(baseChanges.files, headChanges.files);
          if (conflicts.length > 0) {
            return yield* MergeConflict.make({
              number: input.number,
              paths: conflicts.slice(0, MAX_CONFLICT_PATHS),
            });
          }

          // Build the merged tree: head's mergeBase→head changes applied
          // onto the CURRENT base tree (disjoint by the check above).
          const applied = yield* applyTreeChanges(objects, baseTree, headChanges.files);
          const shortHead = row.head_ref.startsWith("refs/heads/")
            ? row.head_ref.slice("refs/heads/".length)
            : row.head_ref;
          const message =
            input.message ?? `Merge pull request #${input.number} from ${shortHead}\n`;
          const when = Math.floor(now / 1000);
          const identity = {
            name: "git-service",
            email: "git-service@localhost",
            when,
            tz: "+0000",
          };
          const commitContent = yield* encodeCommit({
            tree: applied.root,
            parents: [baseTip, headTip],
            author: identity,
            committer: identity,
            message,
          }).pipe(Effect.mapError((e) => StoreError.make({ reason: e.reason })));
          const mergeOid = yield* hashObject(ObjectType.commit, commitContent);

          // Stage under a synthetic push id WITH a pushes staging row first,
          // so the staging-GC alarm reaps the objects if we crash (or the
          // CAS below loses) — the exact crash-safety story of a push.
          const pushId = `pr-${input.number}-${yield* ulid()}`;
          yield* sql.run(
            `INSERT INTO pushes (push_id, started_at, state) VALUES (?, ?, 'staging')`,
            pushId,
            now,
          );
          const zlibToStore = (error: Zlib.ZlibError): StoreError =>
            StoreError.make({ reason: error.reason });
          const staged: Array<StagedObject> = [];
          for (const tree of applied.newTrees) {
            staged.push({
              oid: tree.oid,
              type: ObjectType.tree,
              size: tree.content.length,
              zdata: yield* Zlib.deflate(tree.content).pipe(Effect.mapError(zlibToStore)),
            });
          }
          staged.push({
            oid: mergeOid,
            type: ObjectType.commit,
            size: commitContent.length,
            zdata: yield* Zlib.deflate(commitContent).pipe(Effect.mapError(zlibToStore)),
          });
          yield* objects.insertStagedBatch(pushId, staged);
          // Crash safety: arm the staging-GC alarm (like the push path) so
          // a lost CAS below — or a crash before finalize — cannot leak the
          // staged objects; a committed push's row is ignored by the GC.
          yield* upsertJob("gc", null);
          yield* armAlarmAt((yield* Clock.currentTimeMillis) + STAGING_TTL_MS);

          const graph = yield* computeGraphRows([
            {
              oid: mergeOid,
              tree: applied.root,
              parents: [baseTip, headTip],
              commitTime: when,
            },
          ]);
          const results = yield* finalizeRefTxn({
            commands: [{ oldOid: baseTip, newOid: mergeOid, ref: row.base_ref }],
            atomic: true,
            pushId,
            graph,
            // Atomic with the ref flip + staged-object promotion.
            onCommitted: (raw) => {
              raw.exec(
                `UPDATE pulls SET state = 'merged', merged_at = ?, merge_commit = ?, updated_at = ? WHERE number = ?`,
                now,
                mergeOid,
                now,
                input.number,
              );
            },
          });
          const outcome = results[0];
          if (outcome === undefined || !outcome.ok) {
            // Base moved between the pre-check and the transaction. The
            // staged objects stay parked under `pushId` for the GC alarm.
            const current = yield* sql.first<RefRow>(
              `SELECT name, oid FROM refs WHERE name = ?`,
              row.base_ref,
            );
            return yield* RefConflict.make({
              ref: row.base_ref,
              currentOid: current === undefined ? null : asOid(current.oid),
            });
          }
          // Post-merge compaction check deliberately skipped: the merge
          // adds at most a handful of small trees + one commit (the push
          // path's thresholds cover accumulation).
          yield* writeHeadSnapshot;
          return {
            method: "merge-commit",
            oid: mergeOid,
            pull: rowToPull(yield* loadPull(input.number)),
          } satisfies MergePullResult;
        }),

        snapshotRows: () =>
          Stream.unwrap(
            requireMeta.pipe(
              Effect.map((meta) => snapshotStream(sql, meta.repoId)),
              Effect.mapError((error) =>
                error._tag === "StoreError"
                  ? error
                  : StoreError.make({ reason: "repository not found" }),
              ),
            ),
          ),

        fetch: Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const path = parseWirePath(request.url);
          if (path === undefined) {
            return HttpServerResponse.text("not found", { status: 404 });
          }
          const meta = yield* readMeta;
          if (meta === undefined) {
            return HttpServerResponse.text("repository not found", {
              status: 404,
            });
          }
          // Stale-cache fail-safe (DESIGN.md §2.1): this DO only answers
          // for its own owner/name.
          if (path.owner !== meta.owner || path.repo !== meta.name) {
            return HttpServerResponse.text("repository not found", {
              status: 404,
            });
          }
          if (meta.status !== "ready") {
            return wire503;
          }
          if (path.endpoint === "info/refs" && request.method === "GET") {
            return yield* handleInfoRefs(request, path.service, meta);
          }
          if (path.endpoint === "git-upload-pack" && request.method === "POST") {
            return yield* handleUploadPack(request, meta);
          }
          return HttpServerResponse.text("not found", { status: 404 });
        }).pipe(
          Effect.catchTags({
            StoreError: (error) =>
              Effect.as(
                Effect.logError("git wire: storage failure", error),
                HttpServerResponse.text("internal error", { status: 500 }),
              ),
            PackIngestError: (error) =>
              Effect.succeed(
                HttpServerResponse.uint8Array(errPkt(error.reason), {
                  status: 200,
                  headers: noCache,
                }),
              ),
          }),
        ),

        alarm: () =>
          Effect.gen(function* () {
            const jobs = yield* sql.all<JobRow>(`SELECT * FROM jobs WHERE state = 'running'`);
            // `purge` runs FIRST and every job is individually isolated: a
            // job that keeps crashing must never starve the others. (It
            // did: a fork job dying on every alarm blocked the purge job
            // behind it forever, wedging the repo in `status: deleting`
            // and reserving its name.)
            const order = (kind: string) => (kind === "purge" ? 0 : kind === "gc" ? 2 : 1);
            const ordered = [...jobs].sort((a, b) => order(a.kind) - order(b.kind));
            for (const job of ordered) {
              const isolated = Effect.gen(function* () {
                switch (job.kind) {
                  case "purge": {
                    const wiped = yield* runPurgeAlarm;
                    return wiped; // storage is gone — stop the whole alarm
                  }
                  case "import":
                    yield* runImportAlarm(job);
                    return false;
                  case "fork":
                    yield* runForkAlarm(job);
                    return false;
                  case "gc":
                    yield* runGcJob;
                    return false;
                  case "compact":
                    yield* runCompactAlarm;
                    return false;
                  case "prune":
                    yield* runPruneAlarm(job).pipe(
                      Effect.tapCause(() => armAlarmAt(gcClock.currentTimeMillisUnsafe() + 30_000)),
                    );
                    return false;
                  case "bundle": {
                    // Scheduled for later (DESIGN §22.17): another job's alarm
                    // must not run it early.
                    const due = job.detail === null ? 0 : Number(job.detail);
                    if (due > (yield* Clock.currentTimeMillis)) {
                      yield* armAlarmAt(due);
                      return false;
                    }
                    yield* runBundleAlarm;
                    return false;
                  }
                  default:
                    yield* sql.run(`DELETE FROM jobs WHERE kind = ?`, job.kind);
                    return false;
                }
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.as(
                    Effect.logError(`repo alarm job '${job.kind}' failed: ${describeCause(cause)}`),
                    false,
                  ),
                ),
              );
              if (yield* isolated) return;
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                yield* Effect.logError(`repo alarm failed: ${describeCause(cause)}`);
                // Best-effort retry — never let the alarm defect.
                yield* armAlarmAt((yield* Clock.currentTimeMillis) + 30_000).pipe(Effect.ignore);
              }),
            ),
            Effect.asVoid,
          ),
      };

      return shape;
    });
  }),
);

export default GitRepoLive;
