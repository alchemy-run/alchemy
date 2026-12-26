import * as Arr from "effect/Array";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schedule from "effect/Schedule";
import { applyObject, deleteObject, readObject } from "../Client.ts";
import type { ClusterTransport } from "../ClusterAdapter.ts";
import {
  kubernetesObjectKey,
  toKubernetesObjectRef,
  type KubernetesObjectDefinition,
  type KubernetesObjectRef,
} from "../Objects.ts";
import { HelmError } from "./helm.ts";

/** The events a deploy or destroy runs. `test` and rollback hooks never run. */
export type HookPhase =
  | "pre-install"
  | "post-install"
  | "pre-upgrade"
  | "post-upgrade"
  | "pre-delete"
  | "post-delete";

type HookDeletePolicy = "before-hook-creation" | "hook-succeeded" | "hook-failed";

const helmEvents = new Set([
  "pre-install",
  "post-install",
  "pre-upgrade",
  "post-upgrade",
  "pre-delete",
  "post-delete",
  "pre-rollback",
  "post-rollback",
  "test",
  "test-success",
]);

const annotationOf = (object: KubernetesObjectDefinition, name: string) => {
  const value: unknown = object.metadata?.annotations?.[name];
  return typeof value === "string" ? value : undefined;
};

const commaList = (value: string | undefined) =>
  value === undefined ? [] : value.split(",").map((item) => item.trim().toLowerCase());

/** Whether an object is a Helm hook, of any event. */
export const isHelmHook = (object: KubernetesObjectDefinition) =>
  annotationOf(object, "helm.sh/hook") !== undefined;

/** The events a hook runs on. Like Helm, a hook naming an unknown event never runs. */
const hookEvents = (hook: KubernetesObjectDefinition) => {
  const events = commaList(annotationOf(hook, "helm.sh/hook"));
  return events.every((event) => helmEvents.has(event)) ? events : [];
};

/** Whether a deploy or destroy ever runs the hook. */
export const isLifecycleHook = (hook: KubernetesObjectDefinition) =>
  hookEvents(hook).some((event) => !event.startsWith("test") && !event.endsWith("-rollback"));

/** Whether a destroy runs the hook. */
export const isDeleteHook = (hook: KubernetesObjectDefinition) =>
  hookEvents(hook).some((event) => event.endsWith("-delete"));

/** Helm reads anything that isn't an integer as 0. */
const hookWeight = (hook: KubernetesObjectDefinition) => {
  const weight = annotationOf(hook, "helm.sh/hook-weight") ?? "";
  return /^[+-]?\d+$/.test(weight) ? Number(weight) : 0;
};

const hasDeletePolicy = (hook: KubernetesObjectDefinition, policy: HookDeletePolicy) => {
  const policies = commaList(annotationOf(hook, "helm.sh/hook-delete-policy"));
  return policies.length === 0 ? policy === "before-hook-creation" : policies.includes(policy);
};

/**
 * The hooks of one phase in the order Helm runs them: by weight, then name.
 * The sort is stable, so ties keep the kind order `helm template` rendered.
 */
export const hooksOf = (hooks: ReadonlyArray<KubernetesObjectDefinition>, phase: HookPhase) =>
  Arr.sortBy(
    Order.mapInput(Order.Number, hookWeight),
    Order.mapInput(Order.String, (hook: KubernetesObjectDefinition) => hook.metadata.name),
  )(hooks.filter((hook) => hookEvents(hook).includes(phase)));

const ownerAnnotation = "alchemy.run/helm-hook-owner";

/**
 * A Job is only readable until its TTL removes it, and one with a TTL of a
 * few seconds can be gone before its result is read.
 */
const minimumJobTtlSeconds = 60;

const pollInterval = Schedule.spaced("500 millis");

interface LiveObject {
  metadata?: { uid?: string; annotations?: Record<string, string> };
  status?: {
    phase?: string;
    conditions?: { type?: string; status?: string; message?: string }[];
  };
}

const isJob = (ref: KubernetesObjectRef) => ref.kind === "Job" && ref.apiVersion === "batch/v1";
const isCrd = (object: KubernetesObjectDefinition) => object.kind === "CustomResourceDefinition";
const isPod = (ref: KubernetesObjectRef) => ref.kind === "Pod" && ref.apiVersion === "v1";

const describe = (ref: KubernetesObjectRef) =>
  `${ref.kind} ${ref.namespace === undefined ? "" : `${ref.namespace}/`}${ref.name}`;

/** Read an object, or `undefined` when it doesn't exist. */
const observe = (transport: ClusterTransport, object: KubernetesObjectRef) =>
  readObject({ transport, object }).pipe(
    // A wait can outlast an API server restart. The caller's timeout bounds it.
    Effect.retry({
      while: (error) =>
        error._tag === "KubernetesApiError" &&
        "statusCode" in error &&
        Number(error.statusCode) >= 500,
      schedule: Schedule.max([Schedule.spaced("2 seconds"), Schedule.recurs(30)]),
    }),
    Effect.map((live) => live as LiveObject | undefined),
    Effect.catchTag("KubernetesNotFound", () => Effect.undefined),
  );

/** Delete objects and wait until every one of them is gone from the API server. */
export const deleteAndWait = Effect.fn(function* (
  transport: ClusterTransport,
  objects: ReadonlyArray<KubernetesObjectRef>,
  timeout: Duration.Input,
) {
  const deleted: { object: KubernetesObjectRef; uid: string | undefined }[] = [];
  for (const object of objects) {
    const live = yield* observe(transport, object);
    if (live === undefined) continue;
    yield* deleteObject({ transport, object });
    deleted.push({ object, uid: live.metadata?.uid });
  }
  yield* Effect.forEach(
    deleted,
    ({ object, uid }) =>
      observe(transport, object).pipe(
        Effect.repeat({
          // An object recreated under the same name has another UID.
          while: (live) => live !== undefined && live.metadata?.uid === uid,
          schedule: pollInterval,
        }),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new HelmError({ message: `Timed out waiting for ${describe(object)} to be deleted` }),
            ),
        }),
      ),
    { concurrency: 8, discard: true },
  );
});

/** Wait for a Job to complete or a Pod to succeed. Helm waits on no other kind. */
const awaitHook = (transport: ClusterTransport, ref: KubernetesObjectRef, name: string) =>
  observe(transport, ref).pipe(
    Effect.flatMap((live) => {
      if (live === undefined) {
        return Effect.fail(new HelmError({ message: `${name} was deleted before it finished` }));
      }
      const condition = (type: string) =>
        live.status?.conditions?.find((c) => c.type === type && c.status === "True");
      const failed = isJob(ref) ? condition("Failed") : undefined;
      if (failed || (isPod(ref) && live.status?.phase === "Failed")) {
        return Effect.fail(
          new HelmError({
            message: `${name} failed${failed?.message ? `: ${failed.message}` : ""}`,
          }),
        );
      }
      return Effect.succeed(
        isJob(ref) ? condition("Complete") !== undefined : live.status?.phase === "Succeeded",
      );
    }),
    Effect.repeat({ until: (finished) => finished, schedule: pollInterval }),
  );

/** Mark the hook as this chart's, and keep a finished Job long enough to read it. */
const stampHook = (hook: KubernetesObjectDefinition, owner: string) => {
  const stamped = {
    ...hook,
    metadata: {
      ...hook.metadata,
      annotations: { ...hook.metadata.annotations, [ownerAnnotation]: owner },
    },
  };
  const spec = hook.spec as { ttlSecondsAfterFinished?: unknown } | undefined;
  const ttl = spec?.ttlSecondsAfterFinished;
  return isJob(toKubernetesObjectRef(hook)) && typeof ttl === "number" && ttl < minimumJobTtlSeconds
    ? { ...stamped, spec: { ...spec, ttlSecondsAfterFinished: minimumJobTtlSeconds } }
    : stamped;
};

/**
 * Run every hook of one phase the way Helm does: one at a time, each created
 * afresh and waited on before the next. Hooks are deleted by their
 * `helm.sh/hook-delete-policy` when the phase ends.
 *
 * Helm deletes whatever has the hook's name before creating it. This refuses
 * to touch an object that isn't stamped with `owner` or listed in `managed`,
 * the chart's ordinary objects.
 */
export const runHooks = Effect.fn(function* <E, R>({
  transport,
  hooks,
  phase,
  owner,
  managed,
  timeout,
  redactions,
  note,
}: {
  transport: ClusterTransport;
  hooks: ReadonlyArray<KubernetesObjectDefinition>;
  phase: HookPhase;
  owner: string;
  managed: ReadonlyArray<KubernetesObjectRef>;
  timeout: Duration.Input;
  redactions: ReadonlyArray<string>;
  note: (message: string) => Effect.Effect<void, E, R>;
}) {
  const succeeded: KubernetesObjectDefinition[] = [];
  const managedKeys = new Set(managed.map(kubernetesObjectKey));

  // Helm never deletes a CRD: that would delete every object of its kind.
  const remove = (hook: KubernetesObjectDefinition) =>
    isCrd(hook) ? Effect.void : deleteAndWait(transport, [toKubernetesObjectRef(hook)], timeout);
  const removeSucceeded = Effect.suspend(() =>
    Effect.forEach(
      succeeded.filter((hook) => hasDeletePolicy(hook, "hook-succeeded")).reverse(),
      remove,
      { discard: true },
    ),
  );

  for (const hook of hooksOf(hooks, phase)) {
    const ref = toKubernetesObjectRef(hook);
    const name = `Helm ${phase} hook ${describe(ref)}`;
    yield* note(`Running ${phase} hook ${describe(ref)}...`);

    const live = yield* observe(transport, ref);
    if (live !== undefined && !isCrd(hook)) {
      if (
        live.metadata?.annotations?.[ownerAnnotation] !== owner &&
        !managedKeys.has(kubernetesObjectKey(ref))
      ) {
        return yield* new HelmError({
          message: `${name} would replace an object this chart didn't create. Delete that object, or rename one of them, and deploy again.`,
        });
      }
      if (hasDeletePolicy(hook, "before-hook-creation")) yield* remove(hook);
    }

    const applied = yield* applyObject({
      transport,
      object: stampHook(hook, owner),
      redactions,
    }).pipe(
      Effect.as(true),
      // A destroy that is run again can find the hook's namespace or kind
      // already gone, and with it whatever the hook would have cleaned up.
      Effect.catchIf(
        (error) => error._tag === "KubernetesNotFound" && phase.endsWith("-delete"),
        () => Effect.succeed(false),
      ),
    );
    if (!applied) continue;

    if (isJob(ref) || isPod(ref)) {
      yield* awaitHook(transport, ref, name).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new HelmError({
                message: `${name} didn't finish in time. Set \`timeout\` on the HelmChart to wait longer.`,
              }),
            ),
        }),
        // The hook's own failure is the one to report, so a failed cleanup
        // doesn't replace it.
        Effect.tapError(() =>
          (hasDeletePolicy(hook, "hook-failed") ? remove(hook) : Effect.void).pipe(
            Effect.andThen(removeSucceeded),
            Effect.ignore,
          ),
        ),
      );
    }
    succeeded.push(hook);
  }

  yield* removeSucceeded;
});
