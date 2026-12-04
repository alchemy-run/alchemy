import * as Arr from "effect/Array";
import * as BigInt from "effect/BigInt";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import {
  createHookObject,
  deleteObject,
  KubernetesApiError,
  KubernetesHookCreateUncertain,
  observeHookObject,
} from "../Client.ts";
import type { ClusterTransport } from "../ClusterAdapter.ts";
import {
  kubernetesObjectKey,
  kubernetesPhysicalObjectKey,
  toKubernetesObjectRef,
  type KubernetesObjectDefinition,
  type KubernetesObjectRef,
} from "../Objects.ts";
import { appliedObjectsMatch } from "./declared.ts";
import { HelmError, hookEvents, supportedHookPhases, type HookPhase } from "./helm.ts";

const HookPolicy = Schema.Literals(["before-hook-creation", "hook-failed", "hook-succeeded"]);
const isHookPolicy = Schema.is(HookPolicy);
const ownerAnnotation = "alchemy.run/helm-hook-owner";
const runAnnotation = "alchemy.run/helm-hook-run";
const pollInterval = Schedule.spaced("500 millis");
const timeout = "5 minutes";

// Helm uses strconv.Atoi: signed decimal, no whitespace, zero for invalid
// input or overflow. Keep the entire signed 64-bit range, not just safe JS integers.
const parseWeight = (input: string | undefined) =>
  input !== undefined && /^[+-]?\d+$/.test(input)
    ? BigInt.fromString(input).pipe(
        Option.filter((n) => n >= -(1n << 63n) && n < 1n << 63n),
        Option.getOrElse(() => 0n),
      )
    : 0n;

export const prepareHook = (declaration: KubernetesObjectDefinition) => {
  const annotations = declaration.metadata.annotations;
  const policy = annotations?.["helm.sh/hook-delete-policy"];
  const ref = toKubernetesObjectRef(declaration);
  return {
    declaration,
    ref,
    identity: kubernetesPhysicalObjectKey(ref),
    phases: supportedHookPhases(annotations?.["helm.sh/hook"] ?? ""),
    weight: parseWeight(annotations?.["helm.sh/hook-weight"]),
    policies: new Set<typeof HookPolicy.Type>(
      policy === undefined ? ["before-hook-creation"] : hookEvents(policy).filter(isHookPolicy),
    ),
    execution:
      ref.apiVersion === "batch/v1" && ref.kind === "Job"
        ? "job"
        : ref.apiVersion === "v1" && ref.kind === "Pod"
          ? "pod"
          : "accepted",
  } as const;
};

export type PreparedHook = ReturnType<typeof prepareHook>;

/** Helm's kind order is already present in the render and is stable on ties. */
export const orderHooks = Arr.sortBy(
  Order.mapInput(Order.BigInt, (hook: PreparedHook) => hook.weight),
  Order.mapInput(Order.String, (hook: PreparedHook) => hook.ref.name),
);

const Metadata = Schema.Struct({
  uid: Schema.NonEmptyString,
  annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  deletionTimestamp: Schema.NullOr(Schema.String).pipe(Schema.optionalKey),
});
const decodeMetadata = Schema.decodeUnknownResult(Schema.Struct({ metadata: Metadata }));
const PodPhase = Schema.Literals(["Pending", "Running", "Succeeded", "Failed", "Unknown"]);
const decodePod = Schema.decodeUnknownResult(
  Schema.Struct({
    status: Schema.optionalKey(Schema.Struct({ phase: Schema.optionalKey(PodPhase) })),
  }),
);
const decodeJob = Schema.decodeUnknownResult(
  Schema.Struct({
    status: Schema.optionalKey(
      Schema.Struct({
        conditions: Schema.Array(
          Schema.Struct({
            type: Schema.String,
            status: Schema.Literals(["True", "False", "Unknown"]),
          }),
        ).pipe(Schema.optionalKey),
      }),
    ),
  }),
);

const failure = (ref: KubernetesObjectRef, message: string) =>
  new HelmError({ message: `Helm hook ${kubernetesObjectKey(ref)}: ${message}` });

/** A 404 is absent; invalid success JSON is a protocol error, not absence. */
export const observeHookRef = Effect.fn(function* (
  transport: ClusterTransport,
  ref: KubernetesObjectRef,
) {
  const raw = yield* observeHookObject(transport, ref);
  if (Option.isNone(raw)) return { _tag: "Absent" } as const;
  const observed = decodeMetadata(raw.value);
  if (Result.isFailure(observed))
    return yield* failure(ref, "API returned invalid object metadata");
  return { _tag: "Present", metadata: observed.success.metadata, raw: raw.value } as const;
});

const hookStatus = (hook: PreparedHook, raw: unknown) => {
  if (hook.execution === "job") {
    const job = decodeJob(raw);
    if (Result.isFailure(job)) return "Invalid";
    const conditions = job.success.status?.conditions;
    const observed = (type: string) =>
      conditions?.some((c) => c.type === type && c.status === "True");
    return observed("Failed") ? "Failed" : observed("Complete") ? "Succeeded" : "Pending";
  }
  const pod = decodePod(raw);
  if (Result.isFailure(pod)) return "Invalid";
  const phase = pod.success.status?.phase;
  return phase === "Failed" || phase === "Succeeded" ? phase : "Pending";
};

/** Wait on the named workload's concrete execution, not just object readiness. */
export const awaitHookCompletion = Effect.fn(function* <E, R>(
  hook: PreparedHook,
  uid: string,
  observe: Effect.Effect<Effect.Success<ReturnType<typeof observeHookRef>>, E, R>,
) {
  if (hook.execution === "accepted") return "Succeeded" as const;
  return yield* Effect.gen(function* () {
    const live = yield* observe;
    if (live._tag === "Absent" || live.metadata.uid !== uid)
      return yield* failure(hook.ref, "disappeared or was replaced before completion");
    const status = hookStatus(hook, live.raw);
    if (status === "Invalid")
      return yield* failure(hook.ref, "API returned invalid workload status");
    return status;
  }).pipe(
    Effect.repeat({ while: (status) => status === "Pending", schedule: pollInterval }),
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.fail(failure(hook.ref, "timed out waiting for Kubernetes")),
    }),
  );
});

const remove = (transport: ClusterTransport, hook: PreparedHook, uid: string) =>
  // Deleting a CRD would cascade unrelated custom resources.
  hook.ref.kind === "CustomResourceDefinition"
    ? Effect.void
    : deleteObject({
        transport,
        object: hook.ref,
        uid,
        omitErrorBody: true,
        propagationPolicy: "Foreground",
      }).pipe(
        Effect.andThen(
          observeHookRef(transport, hook.ref).pipe(
            Effect.repeat({
              while: (item) => item._tag === "Present" && item.metadata.uid === uid,
              schedule: pollInterval,
            }),
          ),
        ),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () => Effect.fail(failure(hook.ref, "timed out deleting the previous object")),
        }),
        Effect.asVoid,
      );

const ensureHook = Effect.fn(function* (
  transport: ClusterTransport,
  hook: PreparedHook,
  owner: string,
  run: string,
) {
  const annotated = {
    ...hook.declaration,
    metadata: {
      ...hook.declaration.metadata,
      annotations: {
        ...hook.declaration.metadata.annotations,
        [ownerAnnotation]: owner,
        [runAnnotation]: run,
      },
    },
  };
  const initial = yield* observeHookRef(transport, hook.ref);
  if (initial._tag === "Present") {
    const { annotations, uid, deletionTimestamp } = initial.metadata;
    if (annotations?.[ownerAnnotation] !== owner) {
      return yield* failure(
        hook.ref,
        "name already belongs to an object outside this chart instance",
      );
    }
    if (annotations[runAnnotation] === run) {
      if (deletionTimestamp || !appliedObjectsMatch(initial.raw, annotated, annotated)) {
        return yield* failure(
          hook.ref,
          "retained hook does not match the rendered declaration or is being deleted; inspect it before retrying",
        );
      }
      return uid;
    }
    if (
      !hook.policies.has("before-hook-creation") ||
      hook.ref.kind === "CustomResourceDefinition"
    ) {
      return yield* failure(
        hook.ref,
        "a previous hook still exists and cannot be replaced under its deletion policy",
      );
    }
    yield* remove(transport, hook, uid);
  }

  return yield* createHookObject(transport, annotated).pipe(
    Effect.flatMap((result) => {
      const receipt = decodeMetadata(result);
      if (Result.isFailure(receipt))
        return Effect.fail(
          new KubernetesHookCreateUncertain({
            message: `Helm hook ${kubernetesObjectKey(hook.ref)}: API returned no usable creation receipt`,
          }),
        );
      return Effect.succeed(receipt.success.metadata.uid);
    }),
    Effect.catchIf(
      (error) =>
        error instanceof KubernetesHookCreateUncertain ||
        (error instanceof KubernetesApiError && error.statusCode === 409),
      (original) =>
        Effect.gen(function* () {
          const observed = yield* Effect.exit(observeHookRef(transport, hook.ref));
          if (Exit.isFailure(observed))
            return yield* Effect.failCause(Cause.combine(Cause.fail(original), observed.cause));
          const current = observed.value;
          if (
            current._tag === "Present" &&
            !current.metadata.deletionTimestamp &&
            current.metadata.annotations?.[ownerAnnotation] === owner &&
            current.metadata.annotations[runAnnotation] === run &&
            appliedObjectsMatch(current.raw, annotated, annotated)
          )
            return current.metadata.uid;
          return yield* Effect.fail(original);
        }),
    ),
  );
});

type Cleanup = { hook: PreparedHook; uid: string };

const cleanupHooks = Effect.fn(function* (transport: ClusterTransport, cleanup: Cleanup[]) {
  // Each observed UID is independently safe to remove. Don't lose errors or
  // skip the remaining deletions if one of them fails.
  const exits = yield* Effect.forEach(cleanup, ({ hook, uid }) =>
    Effect.exit(remove(transport, hook, uid)),
  );
  const failures = exits.filter(Exit.isFailure);
  if (failures.length) {
    return yield* Effect.failCause(
      Cause.fromReasons(failures.flatMap((exit) => exit.cause.reasons)),
    );
  }
});

export const runHookPhase = Effect.fn(function* <E, R>(
  transport: ClusterTransport,
  hooks: readonly PreparedHook[],
  phase: HookPhase,
  owner: string,
  revision: string,
  guard: (ref: KubernetesObjectRef) => Effect.Effect<boolean, E, R> = () => Effect.succeed(true),
) {
  const cleanup: Cleanup[] = [];
  let terminalFailure = false;
  const run = revision + ":" + phase;
  yield* Effect.forEach(
    hooks,
    (hook) =>
      Effect.gen(function* () {
        if (!(yield* guard(hook.ref))) return;
        const uid = yield* ensureHook(transport, hook, owner, run);
        const status = yield* awaitHookCompletion(hook, uid, observeHookRef(transport, hook.ref));
        if (status === "Failed") {
          terminalFailure = true;
          if (hook.policies.has("hook-failed")) cleanup.push({ hook, uid });
          return yield* failure(hook.ref, "Kubernetes reported a terminal failure");
        }
        if (hook.policies.has("hook-succeeded")) cleanup.push({ hook, uid });
      }),
    { discard: true },
  ).pipe(
    // A timeout, uncertain outcome or interruption may leave an active workload.
    // Keep it *and* its dependencies so the same generation can be resumed.
    Effect.onExitIf(
      (exit) =>
        Exit.isSuccess(exit) ||
        (terminalFailure && Exit.isFailure(exit) && !Cause.hasInterrupts(exit.cause)),
      () => Effect.interruptible(cleanupHooks(transport, cleanup.toReversed())),
    ),
  );
});

/** Background DELETE acknowledges a request; observe the installed UID's disappearance. */
export const waitForDeletes = (transport: ClusterTransport, refs: readonly KubernetesObjectRef[]) =>
  Effect.forEach(
    refs,
    (ref) =>
      observeHookRef(transport, ref).pipe(
        Effect.repeat({
          while: (item) => item._tag === "Present" && (!ref.uid || item.metadata.uid === ref.uid),
          schedule: pollInterval,
        }),
        Effect.map((item) => (item._tag === "Present" ? ref : undefined)),
      ),
    { concurrency: 8 },
  ).pipe(
    Effect.map((replacements) => replacements.filter((ref) => ref !== undefined)),
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail(
          new HelmError({
            message: "Timed out waiting for ordinary objects to disappear before post-delete",
          }),
        ),
    }),
  );
