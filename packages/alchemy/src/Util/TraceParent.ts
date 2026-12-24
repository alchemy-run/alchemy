import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { optionalEnv } from "./Env.ts";

/**
 * The span a child process or RPC call runs under, so its records and spans
 * join the caller's trace instead of starting their own.
 */
export interface TraceParent {
  readonly traceId: string;
  readonly spanId: string;
}

/** Set on alchemy child processes to the trace they report under. */
export const TRACE_PARENT_ENV = "ALCHEMY_TRACE_PARENT";

/**
 * This process's trace, for records logged outside any span (startup,
 * shutdown, finalizers): a new one by default, or the parent's when
 * {@link withProcessTrace} read one from {@link TRACE_PARENT_ENV}. It ties a
 * process's untraced records together and to its parent's, without a span
 * that would stay open for the life of the process.
 */
export const ProcessTrace = Context.Reference<TraceParent>("alchemy/Util/ProcessTrace", {
  defaultValue: () => ({ traceId: Hex.random(32), spanId: Hex.random(16) }),
});

/** The trace a parent passed this process in {@link TRACE_PARENT_ENV}, if any. */
const parentTrace: Effect.Effect<TraceParent | undefined> = Effect.map(
  optionalEnv(TRACE_PARENT_ENV),
  (value) => {
    const [traceId, spanId] = (value ?? "").split("-");
    return traceId && spanId ? { traceId, spanId } : undefined;
  },
);

/**
 * Run a child process's program under the trace its parent passed in
 * {@link TRACE_PARENT_ENV}: its spans join that trace, and records logged
 * outside them carry it as {@link ProcessTrace}.
 */
export const withProcessTrace = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.flatMap(parentTrace, (parent) =>
    parent === undefined
      ? effect
      : withTraceParent(parent)(effect).pipe(Effect.provideService(ProcessTrace, parent)),
  );

/** The caller's current span, if it is in one. */
export const currentTraceParent: Effect.Effect<TraceParent | undefined> =
  Effect.currentParentSpan.pipe(
    Effect.option,
    Effect.map(
      Option.match({
        onNone: () => undefined,
        onSome: (span) => ({ traceId: span.traceId, spanId: span.spanId }),
      }),
    ),
  );

/**
 * {@link TRACE_PARENT_ENV} for a child process: the current span, or this
 * process's trace outside one.
 */
export const traceParentEnv: Effect.Effect<Record<string, string>> = Effect.gen(function* () {
  const parent = (yield* currentTraceParent) ?? (yield* ProcessTrace);
  return { [TRACE_PARENT_ENV]: `${parent.traceId}-${parent.spanId}` };
});

const spanOf = (parent: TraceParent) => Tracer.externalSpan({ ...parent, sampled: true });

/** Run `effect` as a child of `parent`, when there is one. */
export const withTraceParent =
  (parent: TraceParent | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    parent === undefined ? effect : Effect.withParentSpan(effect, spanOf(parent));

/** Run `stream` (its whole execution, not just its construction) as a child of `parent`. */
export const withStreamTraceParent =
  (parent: TraceParent | undefined) =>
  <A, E, R>(stream: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
    parent === undefined
      ? stream
      : Stream.provideService(stream, Tracer.ParentSpan, spanOf(parent));
