import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import {
  createNamedObject,
  decodeNamedObject,
  deleteObservedObject,
  isKubernetesConflict,
  KubernetesHookCreateUncertain,
  observeDeletion,
  observeNamedObject,
} from "../Client.ts";
import type { ClusterTransport } from "../ClusterAdapter.ts";
import {
  isCustomResourceDefinition,
  kubernetesObjectKey,
  kubernetesPhysicalObjectKey,
  toKubernetesObjectRef,
  type KubernetesObjectDefinition,
  type KubernetesObjectRef,
} from "../Objects.ts";
import { appliedObjectsMatch } from "./declared.ts";
import { HelmError, hookDeletionPolicies, type HelmHookSettings, type HookPhase } from "./helm.ts";

const hookStamp = {
  owner: "alchemy.run/helm-hook-owner",
  run: "alchemy.run/helm-hook-run",
} as const;
const pollInterval = Schedule.spaced("500 millis");
const timeout = "5 minutes";

export const prepareHook = (
  declaration: KubernetesObjectDefinition,
  settings: HelmHookSettings,
) => {
  const ref = toKubernetesObjectRef(declaration);
  return {
    declaration,
    ref,
    identity: kubernetesPhysicalObjectKey(ref),
    ...settings,
    // Go compares strings in byte order. Most Kubernetes names are ASCII, but
    // some kinds use the more permissive URL path-segment name rules.
    nameBytes: Buffer.from(ref.name),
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
  Order.mapInput(
    Order.make<Uint8Array>((a, b) => Buffer.compare(a, b)),
    (hook: PreparedHook) => hook.nameBytes,
  ),
);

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

class HelmHookTerminalFailure extends Data.TaggedError("HelmHookTerminalFailure")<{
  readonly message: string;
}> {}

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
  observe: Effect.Effect<Effect.Success<ReturnType<typeof observeNamedObject>>, E, R>,
) {
  if (hook.execution === "accepted") return "Succeeded" as const;
  return yield* Effect.gen(function* () {
    const live = yield* observe;
    if (Option.isNone(live) || live.value.metadata.uid !== uid)
      return yield* failure(hook.ref, "disappeared or was replaced before completion");
    const status = hookStatus(hook, live.value.raw);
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

const remove = Effect.fn(function* (transport: ClusterTransport, hook: PreparedHook, uid: string) {
  // Deleting a CRD would cascade unrelated custom resources.
  if (isCustomResourceDefinition(hook.ref)) return "Retained" as const;
  return yield* Effect.gen(function* () {
    const outcome = yield* deleteObservedObject(transport, { ...hook.ref, uid }, "Foreground");
    if (outcome !== "Deleted") return outcome;
    const current = yield* observeDeletion(transport, { ...hook.ref, uid });
    return Option.isSome(current) ? ("Replaced" as const) : ("Absent" as const);
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.fail(failure(hook.ref, "timed out deleting the previous object")),
    }),
  );
});

type Receipt = Result.Result.Success<ReturnType<typeof decodeNamedObject>>;
const matchesRun = (
  receipt: Receipt,
  annotated: KubernetesObjectDefinition,
  owner: string,
  run: string,
) =>
  !receipt.metadata.deletionTimestamp &&
  receipt.metadata.annotations?.[hookStamp.owner] === owner &&
  receipt.metadata.annotations[hookStamp.run] === run &&
  appliedObjectsMatch(receipt.raw, annotated, annotated);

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
        [hookStamp.owner]: owner,
        [hookStamp.run]: run,
      },
    },
  };
  const initial = yield* observeNamedObject(transport, hook.ref);
  if (Option.isSome(initial)) {
    const receipt = initial.value;
    const { annotations, uid } = receipt.metadata;
    if (annotations?.[hookStamp.owner] !== owner) {
      return yield* failure(
        hook.ref,
        "name already belongs to an object outside this chart instance",
      );
    }
    if (annotations[hookStamp.run] === run) {
      if (!matchesRun(receipt, annotated, owner, run)) {
        return yield* failure(
          hook.ref,
          "retained hook does not match the rendered declaration or is being deleted; inspect it before retrying",
        );
      }
      return uid;
    }
    if (
      !hook.policies.has(hookDeletionPolicies.beforeCreation) ||
      isCustomResourceDefinition(hook.ref)
    ) {
      return yield* failure(
        hook.ref,
        "a previous hook still exists and cannot be replaced under its deletion policy",
      );
    }
    const outcome = yield* remove(transport, hook, uid);
    if (outcome === "Replaced") {
      return yield* failure(
        hook.ref,
        "the previous hook was replaced while being deleted; refusing to create",
      );
    }
  }

  return yield* createNamedObject(transport, annotated).pipe(
    Effect.flatMap((raw) =>
      Effect.gen(function* () {
        const receipt = decodeNamedObject(raw, hook.ref);
        if (Result.isFailure(receipt)) {
          if (receipt.failure.reason === "Malformed")
            return yield* new KubernetesHookCreateUncertain({
              message: `Helm hook ${kubernetesObjectKey(hook.ref)}: API returned no usable creation receipt`,
            });
          return yield* receipt.failure;
        }
        // A 201 can describe a mutating admission result. Server-added fields
        // may differ, but do not claim a modified declaration as our witness.
        if (!matchesRun(receipt.success, annotated, owner, run)) {
          return yield* failure(
            hook.ref,
            "created object does not match the rendered hook declaration or ownership stamp",
          );
        }
        return receipt.success.metadata.uid;
      }),
    ),
    Effect.catchIf(
      (error) => error instanceof KubernetesHookCreateUncertain || isKubernetesConflict(error),
      (original) =>
        Effect.gen(function* () {
          const observed = yield* Effect.exit(observeNamedObject(transport, hook.ref));
          if (Exit.isFailure(observed))
            return yield* Cause.fail(original).pipe(
              Cause.combine(observed.cause),
              Effect.failCause,
            );
          if (
            Option.isSome(observed.value) &&
            matchesRun(observed.value.value, annotated, owner, run)
          )
            return observed.value.value.metadata.uid;
          return yield* original;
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
  const run = revision + ":" + phase;
  yield* Effect.forEach(
    hooks,
    (hook) =>
      Effect.gen(function* () {
        if (!(yield* guard(hook.ref))) return;
        const uid = yield* ensureHook(transport, hook, owner, run);
        const status = yield* awaitHookCompletion(
          hook,
          uid,
          observeNamedObject(transport, hook.ref),
        );
        if (status === "Failed") {
          if (hook.policies.has(hookDeletionPolicies.failed)) cleanup.push({ hook, uid });
          return yield* new HelmHookTerminalFailure({
            message: `Helm hook ${kubernetesObjectKey(hook.ref)}: Kubernetes reported a terminal failure`,
          });
        }
        if (hook.policies.has(hookDeletionPolicies.succeeded)) cleanup.push({ hook, uid });
      }),
    { discard: true },
  ).pipe(
    // A timeout, uncertain outcome or interruption may leave an active workload.
    // Keep it *and* its dependencies so the same generation can be resumed.
    Effect.onExitIf(
      (exit) => {
        if (Exit.isSuccess(exit)) return true;
        const cause = exit.cause;
        return (
          !Cause.hasInterrupts(cause) &&
          !Cause.hasDies(cause) &&
          cause.reasons.some(
            (reason) =>
              Cause.isFailReason(reason) && reason.error instanceof HelmHookTerminalFailure,
          )
        );
      },
      () => Effect.interruptible(cleanupHooks(transport, cleanup.toReversed())),
    ),
  );
});
