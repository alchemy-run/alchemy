import { isPlainObject } from "alchemy/Util/data";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { createHookObject, deleteObject, KubernetesApiError, readObject } from "../Client.ts";
import type { ClusterTransport } from "../ClusterAdapter.ts";
import {
  kubernetesObjectKey,
  toKubernetesObjectRef,
  type KubernetesObjectDefinition,
  type KubernetesObjectRef,
} from "../Objects.ts";
import { appliedObjectsMatch } from "./declared.ts";
import { HelmError, hasHookPhase, type HookPhase } from "./helm.ts";

const events = (object: KubernetesObjectDefinition, key: string) =>
  object.metadata.annotations?.[key]?.split(",").map((value) => value.trim()) ?? [];

const deletionPolicy = (hook: KubernetesObjectDefinition, policy: string) => {
  const policies = events(hook, "helm.sh/hook-delete-policy").filter(Boolean);
  return policies.length === 0 ? policy === "before-hook-creation" : policies.includes(policy);
};

const weight = (hook: KubernetesObjectDefinition) => {
  const raw = hook.metadata.annotations?.["helm.sh/hook-weight"] ?? "";
  const n = Number(raw);
  return /^[+-]?\d+$/.test(raw) && Number.isSafeInteger(n) ? n : 0;
};

const ownerAnnotation = "alchemy.run/helm-hook-owner";
const runAnnotation = "alchemy.run/helm-hook-run";
const fields = (value: unknown) => (isPlainObject(value) ? value : {});
const keyOf = (object: KubernetesObjectDefinition) =>
  kubernetesObjectKey(toKubernetesObjectRef(object));
const failure = (object: KubernetesObjectDefinition, message: string) =>
  new HelmError({ message: `Helm hook ${keyOf(object)}: ${message}` });
const bounded = <A, E, R>(effect: Effect.Effect<A, E, R>, hook: KubernetesObjectDefinition) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: "5 minutes",
      orElse: () => Effect.fail(failure(hook, "timed out waiting for Kubernetes")),
    }),
  );

const observe = (transport: ClusterTransport, hook: KubernetesObjectDefinition) =>
  readObject({ transport, object: toKubernetesObjectRef(hook) }).pipe(
    Effect.map((object) => {
      const raw = fields(object);
      const metadata = fields(raw.metadata);
      return {
        raw,
        uid: metadata.uid,
        annotations: fields(metadata.annotations),
        status: fields(raw.status),
      };
    }),
    Effect.catchTag("KubernetesNotFound", () => Effect.undefined),
  );

const remove = Effect.fn(function* (
  transport: ClusterTransport,
  hook: KubernetesObjectDefinition,
  uid: string,
) {
  // Deleting a CRD would cascade all its custom resources, including unrelated ones.
  if (hook.kind === "CustomResourceDefinition") return;
  yield* deleteObject({ transport, object: toKubernetesObjectRef(hook), uid });
  yield* bounded(
    observe(transport, hook).pipe(
      Effect.repeat({
        while: (live) => live?.uid === uid,
        schedule: Schedule.spaced("500 millis"),
      }),
    ),
    hook,
  );
});

const waitForHook = Effect.fn(function* (
  transport: ClusterTransport,
  hook: KubernetesObjectDefinition,
  uid: string,
) {
  if (
    !(hook.apiVersion === "batch/v1" && hook.kind === "Job") &&
    !(hook.apiVersion === "v1" && hook.kind === "Pod")
  )
    return;
  const check = Effect.gen(function* () {
    const live = yield* observe(transport, hook);
    if (!live || live.uid !== uid)
      return yield* failure(hook, "disappeared or was replaced before completion");
    const conditions = Array.isArray(live.status.conditions) ? live.status.conditions : [];
    const observed = (type: string) =>
      conditions.some((c: unknown) => {
        const cond = fields(c);
        return cond.type === type && cond.status === "True";
      });
    if (hook.kind === "Pod" ? live.status.phase === "Failed" : observed("Failed")) {
      return yield* failure(hook, "Kubernetes reported a terminal failure");
    }
    return hook.kind === "Pod" ? live.status.phase === "Succeeded" : observed("Complete");
  });
  yield* bounded(
    check.pipe(Effect.repeat({ while: (done) => !done, schedule: Schedule.spaced("500 millis") })),
    hook,
  );
});

const ensureHook = Effect.fn(function* (
  transport: ClusterTransport,
  hook: KubernetesObjectDefinition,
  owner: string,
  run: string,
) {
  const annotated = {
    ...hook,
    metadata: {
      ...hook.metadata,
      annotations: {
        ...hook.metadata.annotations,
        [ownerAnnotation]: owner,
        [runAnnotation]: run,
      },
    },
  };
  const initial = yield* observe(transport, hook);
  if (initial !== undefined) {
    if (initial.annotations[ownerAnnotation] !== owner || typeof initial.uid !== "string") {
      return yield* failure(hook, "name already belongs to an object outside this chart instance");
    }
    if (initial.annotations[runAnnotation] === run) {
      if (!appliedObjectsMatch(initial.raw, annotated, annotated))
        return yield* failure(
          hook,
          "retained hook does not match the rendered declaration; inspect it before retrying",
        );
      return initial.uid;
    }
    if (!deletionPolicy(hook, "before-hook-creation") || hook.kind === "CustomResourceDefinition") {
      return yield* failure(
        hook,
        "a previous hook still exists and cannot be replaced under its deletion policy",
      );
    }
    yield* remove(transport, hook, initial.uid);
  }
  const result = yield* createHookObject(transport, annotated).pipe(
    Effect.map((value) => fields(fields(value).metadata).uid),
    Effect.catch((err) =>
      Effect.gen(function* () {
        // A lost POST response or concurrent create isn't permission to run it twice.
        if (err instanceof KubernetesApiError && err.statusCode !== 409) return yield* err;
        const current = yield* observe(transport, hook);
        if (
          current?.annotations[ownerAnnotation] === owner &&
          current.annotations[runAnnotation] === run
        )
          if (appliedObjectsMatch(current.raw, annotated, annotated)) return current.uid;
          else
            return yield* failure(hook, "concurrent hook does not match the rendered declaration");
        return yield* Effect.fail(err);
      }),
    ),
  );
  if (typeof result !== "string") return yield* failure(hook, "API did not return an object UID");
  return result;
});

/** Preserve both the original failure and a failed cleanup. Interruptions don't
 * tear down an active hook that a retry can observe. */
const onFailure = <A, E, R, E2, R2>(
  work: Effect.Effect<A, E, R>,
  cleanup: () => Effect.Effect<void, E2, R2>,
) =>
  work.pipe(
    Effect.catch((error) =>
      cleanup().pipe(
        Effect.matchCauseEffect({
          onFailure: (cause) => Effect.failCause(Cause.combine(Cause.fail<E | E2>(error), cause)),
          onSuccess: () => Effect.fail(error),
        }),
      ),
    ),
  );

/** Run hooks serially. Helm sorts equal weights by name and preserves its
 * rendered kind ordering on ties (notably SA, Role, RoleBinding, then Job). */
export const runHookPhase = Effect.fn(function* (
  transport: ClusterTransport,
  hooks: readonly KubernetesObjectDefinition[],
  phase: HookPhase,
  owner: string,
  revision: string,
) {
  const ordered = hooks
    .filter((h) => hasHookPhase(h, phase))
    .sort(
      (a, b) =>
        weight(a) - weight(b) ||
        (a.metadata.name < b.metadata.name ? -1 : a.metadata.name > b.metadata.name ? 1 : 0),
    );
  const success: Array<{ hook: KubernetesObjectDefinition; uid: string }> = [];
  const cleanup = () =>
    Effect.forEach(success.toReversed(), ({ hook, uid }) => remove(transport, hook, uid), {
      discard: true,
    });
  yield* onFailure(
    Effect.forEach(
      ordered,
      (hook) =>
        Effect.gen(function* () {
          const uid = yield* ensureHook(transport, hook, owner, revision + ":" + phase);
          yield* onFailure(waitForHook(transport, hook, uid), () =>
            deletionPolicy(hook, "hook-failed") ? remove(transport, hook, uid) : Effect.void,
          );
          if (deletionPolicy(hook, "hook-succeeded")) success.push({ hook, uid });
        }),
      { discard: true },
    ),
    cleanup,
  );
  // Dependencies (e.g. RBAC) live through the entire phase, not just their creation.
  yield* cleanup();
});

/** Background DELETE acknowledges a request; post-delete observes actual disappearance. */
export const waitForDeletes = Effect.fn(function* (
  transport: ClusterTransport,
  refs: readonly KubernetesObjectRef[],
) {
  yield* Effect.forEach(
    refs,
    (object) =>
      readObject({ transport, object }).pipe(
        Effect.as(true),
        Effect.catchTag("KubernetesNotFound", () => Effect.succeed(false)),
        Effect.repeat({ while: Boolean, schedule: Schedule.spaced("500 millis") }),
        Effect.timeoutOrElse({
          duration: "5 minutes",
          orElse: () =>
            Effect.fail(
              new HelmError({
                message: `Timed out waiting for deletion of ${kubernetesObjectKey(object)} before post-delete`,
              }),
            ),
        }),
      ),
    { concurrency: 8, discard: true },
  );
});
