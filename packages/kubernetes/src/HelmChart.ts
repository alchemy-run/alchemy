import { hashDirectory } from "alchemy/Command/Memo";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { isPlainObject } from "alchemy/Util/data";
import { collectRedactedSecrets } from "alchemy/Util/Redaction";
import { sha256Object } from "alchemy/Util/sha256";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Match from "effect/Match";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import {
  connectCluster,
  deleteObject,
  deleteObjects,
  ifClusterExists,
  KubernetesApiError,
  readObject,
  reconcileObjects,
  resolveKindSpec,
} from "./Client.ts";
import type { ClusterTransport } from "./ClusterAdapter.ts";
import { toConnection, type ClusterLike, type Connection } from "./Connection.ts";
import { hashDriftSelection } from "./internal/declared.ts";
import { HelmError, isHelmHook, renderHelmChart, type HookPhase } from "./internal/helm.ts";
import {
  observeHookRef,
  orderHooks,
  prepareHook,
  runHookPhase,
  waitForDeletes,
  type PreparedHook,
} from "./internal/helmHooks.ts";
import { connectionIdentity, connectionOfOutput, tryConnectionOf } from "./internal/workload.ts";
import {
  kubernetesObjectKey,
  kubernetesPhysicalObjectKey,
  sortRefsForDelete,
  toKubernetesObjectRef,
  type KubernetesObjectDefinition,
  type KubernetesObjectRef,
} from "./Objects.ts";
import type { Providers } from "./Providers.ts";

export interface HelmChartProps {
  /**
   * Target cluster the chart's objects are applied onto. Pass a managed
   * cluster resource (e.g. `AWS.EKS.Cluster`), a
   * `Kubernetes.KubeConfig(...)`, or a raw `Kubernetes.Connection`.
   */
  cluster: ClusterLike;
  /**
   * Chart reference: a repository chart name (used with {@link repo}, e.g.
   * `"ingress-nginx"`), an `oci://` registry reference, or a local chart
   * directory path.
   */
  chart: string;
  /**
   * Classic chart repository URL, e.g.
   * `https://kubernetes.github.io/ingress-nginx`. Not needed for `oci://`
   * references or local chart directories.
   */
  repo?: string;
  /**
   * Chart version to render. Pin this for repository/OCI charts — without
   * it, helm resolves the latest version at each deploy and the rendered
   * objects can drift between runs. Ignored for local chart directories.
   */
  version?: string;
  /**
   * Helm release name the chart's templates render with
   * (`.Release.Name`). If omitted, a deterministic name is derived from
   * the stack, stage, and logical ID.
   */
  releaseName?: string;
  /**
   * Kubernetes namespace the objects are rendered into
   * (`.Release.Namespace`; also injected as `metadata.namespace` on
   * namespaced objects the chart leaves namespace-less). The namespace
   * must already exist unless {@link createNamespace} is set.
   * @default "default"
   */
  namespace?: string;
  /**
   * Values passed to the chart — a literal object, the same shape as a
   * `values.yaml` file.
   */
  values?: Record<string, unknown>;
  /**
   * Render objects from the chart's `crds/` directory too.
   * @default true
   */
  includeCrds?: boolean;
  /**
   * Create the target Namespace and track it while this flag stays on.
   * Turning it off leaves the Namespace in the cluster.
   * @default false
   */
  createNamespace?: boolean;
  /**
   * Execute chart install, upgrade and delete hooks around the ordinary apply.
   * Tests and rollback hooks are not run. Jobs and Pods must succeed within
   * five minutes; other hooks are ready when accepted by Kubernetes.
   * @default false
   */
  hooks?: boolean;
}

export interface HelmChart extends Resource<
  "Kubernetes.HelmChart",
  HelmChartProps,
  {
    /** The connection of the cluster the chart is applied to. */
    connection: Connection;
    /** The Helm release name the chart rendered with. */
    releaseName: string;
    /** The namespace the chart rendered into. */
    namespace: string;
    /** The chart reference that was rendered. */
    chart: string;
    /** The pinned chart version, when one was declared. */
    version: string | undefined;
    /** Last hook generation: unchanged redeploys and drift repairs do not start a new one. */
    hookGeneration?: {
      /** Successful Alchemy hook transition ordinal, not Helm's release revision. */
      revision: number;
      /** Whether this generation used the upgrade render; preserved during drift repair. */
      isUpgrade: boolean;
      /** Installed delete declarations are Redacted; at-rest encryption follows the configured State backend. */
      deleteHooks?: Redacted.Redacted<KubernetesObjectDefinition[]>;
    };
    /** References to ordinary managed objects, never the hook objects. */
    objects: KubernetesObjectRef[];
    /** Content hash of the chart inputs (and local chart files). */
    code: {
      hash: string;
    };
    /**
     * Set by `read` when an applied object is missing or its fingerprint
     * changed. Reconcile does not persist it; the extra field is what
     * `alchemy drift` compares.
     */
    observedHash?: string;
  },
  {},
  Providers
> {}

/**
 * Renders a Helm chart and converges its objects onto any Kubernetes
 * cluster via server-side apply.
 *
 * The chart is rendered locally with the `helm` CLI (`helm template` —
 * install helm on the deploying machine, like Docker for image builds);
 * the rendered objects then flow through the same apply machinery as
 * `Kubernetes.Manifest`: Alchemy owns the object lifecycle, re-applies the
 * full render whenever the chart's inputs change, prunes objects that drop
 * out of the render, and deletes its managed objects on destroy. There is no
 * in-cluster Helm release record; the target `cluster` can be a managed
 * cluster resource (e.g. `AWS.EKS.Cluster`) or any cluster your kubeconfig
 * can reach.
 *
 * Hooks are skipped by default. With `hooks: true`, install/upgrade hooks
 * bracket server-side apply; delete hooks bracket removal on destroy. Post
 * hooks wait for ordinary writes, not arbitrary controller readiness. Pre hooks
 * that use a custom kind require its CRD to exist before deployment. A
 * surviving hook of the same generation is observed on retry; if its TTL,
 * deletion policy or another actor removed it before the state was saved,
 * a retry can execute it again. External side effects must be idempotent.
 * A surviving declaration must still match; its result cannot attest to
 * changes outside that declaration. A failed first install has no complete
 * inventory to roll back: retry it or explicitly clean up its resources.
 * Retained hooks follow their chart's deletion policies, not ordinary prune.
 * Helm release history, rollback/test events and Helm revision numbering are
 * not emulated.
 * ### Installing a Chart
 * **Example:** Chart from a repository
 * ```typescript
 * const ingress = yield* Kubernetes.HelmChart("IngressNginx", {
 *   cluster,
 *   chart: "ingress-nginx",
 *   repo: "https://kubernetes.github.io/ingress-nginx",
 *   version: "4.11.2",
 *   namespace: "ingress-nginx",
 *   createNamespace: true,
 *   values: {
 *     controller: { replicaCount: 2 },
 *   },
 * });
 * ```
 *
 * **Example:** OCI chart
 * ```typescript
 * const karpenter = yield* Kubernetes.HelmChart("Karpenter", {
 *   cluster,
 *   chart: "oci://public.ecr.aws/karpenter/karpenter",
 *   version: "1.0.6",
 *   namespace: "kube-system",
 * });
 * ```
 *
 * **Example:** Local chart directory
 * ```typescript
 * const app = yield* Kubernetes.HelmChart("App", {
 *   cluster,
 *   chart: "./charts/app",
 *   values: { image: { tag: "v1.2.3" } },
 * });
 * ```
 *
 * ### Running lifecycle hooks
 * **Example:** A chart whose gateway needs a certificate generated by a pre-install Job
 * ```typescript
 * const gateway = yield* Kubernetes.HelmChart("Gateway", {
 *   cluster,
 *   chart: "oci://ghcr.io/nginx/charts/nginx-gateway-fabric",
 *   version: "2.8.0",
 *   hooks: true,
 * });
 * ```
 *
 * @resource
 * @product Helm
 */
export const HelmChart = Resource<HelmChart>("Kubernetes.HelmChart", {
  aliases: ["AWS.EKS.HelmChart"],
});

/**
 * Hash the chart identity: every render input, plus the chart directory's
 * content hash when `chart` is a local path (so editing a local chart is
 * visible to `diff` even though no prop changed).
 */
const computeChartHash = Effect.fn(function* (news: HelmChartProps, releaseName: string) {
  const fs = yield* FileSystem.FileSystem;
  const isLocalDir = !news.chart.startsWith("oci://") && (yield* fs.exists(news.chart));
  return yield* sha256Object({
    chart: news.chart,
    repo: news.repo,
    version: news.version,
    releaseName,
    namespace: news.namespace ?? "default",
    values: news.values,
    includeCrds: news.includeCrds ?? true,
    createNamespace: news.createNamespace ?? false,
    ...(news.hooks ? { hooks: true } : {}),
    localChart: isLocalDir ? yield* hashDirectory({ cwd: news.chart }) : undefined,
  });
});

const resolveReleaseName = (
  id: string,
  news: HelmChartProps,
  output: HelmChart["Attributes"] | undefined,
) =>
  Effect.suspend(() => {
    if (news.releaseName) return Effect.succeed(news.releaseName);
    if (output?.releaseName) return Effect.succeed(output.releaseName);
    // Helm rejects release names longer than 53 characters.
    return createPhysicalName({ id, maxLength: 53, lowercase: true });
  });

/** Discovery cannot see a CRD shipped by this render until its ordinary apply. */
const declaredScopes = (objects: KubernetesObjectDefinition[]) => {
  const scopes = new Map<string, "Namespaced" | "Cluster">();
  for (const object of objects) {
    if (
      object.apiVersion !== "apiextensions.k8s.io/v1" ||
      object.kind !== "CustomResourceDefinition" ||
      isHelmHook(object)
    )
      continue;
    const spec = object.spec;
    if (
      !isPlainObject(spec) ||
      !isPlainObject(spec.names) ||
      typeof spec.names.kind !== "string" ||
      typeof spec.group !== "string" ||
      (spec.scope !== "Namespaced" && spec.scope !== "Cluster") ||
      !Array.isArray(spec.versions)
    )
      continue;
    for (const version of spec.versions) {
      if (isPlainObject(version) && version.served === true && typeof version.name === "string")
        scopes.set(`${spec.group}/${version.name}/${spec.names.kind}`, spec.scope);
    }
  }
  return scopes;
};

/**
 * Charts commonly omit `metadata.namespace` and rely on the install
 * namespace. Server-side apply addresses objects by explicit path, so
 * inject the target namespace into namespaced objects that omit it
 * (resolving each kind's scope; cluster-scoped objects pass through).
 */
const injectNamespace = Effect.fn(function* (
  transport: ClusterTransport,
  objects: ReadonlyArray<KubernetesObjectDefinition>,
  namespace: string,
  scopes?: ReturnType<typeof declaredScopes>,
) {
  return yield* Effect.forEach(objects, (object) =>
    Effect.gen(function* () {
      if (!scopes && object.metadata.namespace !== undefined) return object;
      const declared = scopes?.get(`${object.apiVersion}/${object.kind}`);
      const scope = yield* resolveKindSpec({ transport, input: object }).pipe(
        Effect.map((spec) => spec.scope),
        Effect.catchTag("KubernetesNotFound", (error) =>
          declared ? Effect.succeed(declared) : Effect.fail(error),
        ),
      );
      if (scope === "Cluster") {
        if (object.metadata.namespace === undefined) return object;
        // The API server clears this field for cluster-scoped requests. It must
        // not distinguish physical identities or suppress a cluster-wide delete hook.
        const { namespace: _, ...metadata } = object.metadata;
        return { ...object, metadata };
      }
      return {
        ...object,
        metadata: { ...object.metadata, namespace: object.metadata.namespace ?? namespace },
      };
    }),
  );
});

const chartObjects = Effect.fn(function* (
  transport: ClusterTransport,
  props: HelmChartProps,
  releaseName: string,
  isUpgrade: boolean,
) {
  const namespace = props.namespace ?? "default";
  const redactions = props.values === undefined ? [] : collectRedactedSecrets(props.values);
  const rendered = yield* renderHelmChart({
    chart: props.chart,
    repo: props.repo,
    version: props.version,
    releaseName,
    namespace,
    values: props.values,
    includeCrds: props.includeCrds,
    hooks: props.hooks,
    isUpgrade: props.hooks && isUpgrade,
  });
  const scopes = props.hooks ? declaredScopes(rendered) : undefined;
  const [hookDeclarations, ordinary] = Arr.partition(rendered, (o) =>
    isHelmHook(o) ? Result.succeed(o) : Result.fail(o),
  );
  const hooks = (yield* injectNamespace(transport, hookDeclarations, namespace, scopes)).map(
    prepareHook,
  );
  const placed = yield* injectNamespace(transport, ordinary, namespace, scopes);
  const objects =
    props.createNamespace &&
    namespace !== "default" &&
    !placed.some((o) => isNamespace(o) && o.metadata.name === namespace)
      ? [
          {
            apiVersion: "v1",
            kind: "Namespace",
            metadata: { name: namespace },
          } satisfies KubernetesObjectDefinition,
          ...placed,
        ]
      : placed;
  const phases = new Map<HookPhase, PreparedHook[]>();
  const managed = new Set(
    objects.map((object) => kubernetesPhysicalObjectKey(toKubernetesObjectRef(object))),
  );
  for (const hook of hooks) {
    for (const phase of new Set(hook.phases)) {
      const group = phases.get(phase) ?? [];
      if (managed.has(hook.identity) || group.some((item) => item.identity === hook.identity)) {
        return yield* new HelmError({
          message: `Helm hook ${hook.identity} has a conflicting identity in ${phase}`,
        });
      }
      group.push(hook);
      phases.set(phase, group);
    }
  }
  const deletes = hooks
    .filter((h) => h.phases.includes("pre-delete") || h.phases.includes("post-delete"))
    .map((h) => h.declaration);
  return { objects, phases, deletes, redactions };
});

const isNamespace = (object: Pick<KubernetesObjectRef, "apiVersion" | "kind">) =>
  object.apiVersion === "v1" && object.kind === "Namespace";

type Transition = "Install" | "Upgrade" | "Repair" | "Adopt" | "Disabled";

const classifyTransition = (
  hooks: boolean | undefined,
  changed: boolean,
  prior: HelmChart["Attributes"] | undefined,
  olds: unknown,
): Transition => {
  if (!hooks) return "Disabled";
  if (prior === undefined) return "Install";
  if (olds === undefined) return "Adopt";
  return changed ? "Upgrade" : "Repair";
};

const namespaceGuard = (
  transport: ClusterTransport,
  namespaces: readonly KubernetesObjectRef[],
) => {
  const installed = new Map(namespaces.map((ns) => [ns.name, ns]));
  return (ref: KubernetesObjectRef) =>
    Effect.gen(function* () {
      const parent = installed.get(isNamespace(ref) ? ref.name : (ref.namespace ?? ""));
      if (!parent) return true;
      const current = yield* observeHookRef(transport, parent);
      return (
        current._tag === "Present" &&
        !current.metadata.deletionTimestamp &&
        (parent.uid === undefined || parent.uid === current.metadata.uid)
      );
    });
};

/** Legacy snapshots had no UID. Don't turn a late name lookup into deletion
 * authority unless the observed declaration still matches our saved baseline. */
const installedRef = Effect.fn(function* (transport: ClusterTransport, ref: KubernetesObjectRef) {
  if (ref.uid) return { ...ref, uid: ref.uid };
  const live = yield* observeHookRef(transport, ref);
  if (live._tag === "Absent") return undefined;
  if (
    !ref.driftMask ||
    !ref.baselineHash ||
    (yield* hashDriftSelection(ref.driftMask, live.raw)) !== ref.baselineHash
  ) {
    return yield* new HelmError({
      message: `Cannot establish the installed UID for ${kubernetesObjectKey(ref)}; inspect or reconcile this legacy chart first`,
    });
  }
  return { ...ref, uid: live.metadata.uid };
});

export const HelmChartProvider = () =>
  Provider.effect(
    HelmChart,
    Effect.gen(function* () {
      return {
        stables: ["connection", "releaseName", "namespace"],
        // In-cluster objects have no cloud-side enumeration that attributes
        // them to alchemy; refresh happens per-instance through `read`.
        list: () => Effect.succeed([] as HelmChart["Attributes"][]),
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const releaseName = yield* resolveReleaseName(id, news, output);
          const oldCluster = connectionIdentity(tryConnectionOf(olds?.cluster));
          const newCluster = connectionIdentity(tryConnectionOf(news.cluster));
          // Object identity is the (cluster, release, namespace) triple —
          // moving any of it means a different set of objects.
          if (
            output &&
            ((oldCluster !== undefined && newCluster !== undefined && oldCluster !== newCluster) ||
              output.releaseName !== releaseName ||
              output.namespace !== (news.namespace ?? "default"))
          ) {
            return { action: "replace" } as const;
          }
          if (output) {
            const hash = yield* computeChartHash(news, releaseName);
            if (hash !== output.code.hash) {
              return { action: "update" } as const;
            }
          }
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, olds, output, session }) {
          const releaseName = yield* resolveReleaseName(id, news, output);
          const namespace = news.namespace ?? "default";
          const connection = toConnection(news.cluster);
          const transport = yield* connectCluster(connection);
          const hash = yield* computeChartHash(news, releaseName);

          yield* session.note(
            `Rendering Helm chart ${news.chart}${news.version ? `@${news.version}` : ""}...`,
          );
          // The public input hash intentionally does not reveal Redacted values.
          const changed =
            hash !== output?.code.hash ||
            (news.hooks === true && olds !== undefined && !deepEqual(olds.values, news.values));
          const prior = output?.hookGeneration;
          const transition = classifyTransition(news.hooks, changed, output, olds);
          const phase = Match.value<Transition>(transition).pipe(
            Match.when("Install", () => "install" as const),
            Match.when("Upgrade", () => "upgrade" as const),
            Match.orElse(() => undefined),
          );
          const isUpgrade =
            phase === "upgrade" || (transition === "Repair" && prior?.isUpgrade === true);
          const revision = (prior?.revision ?? 0) + (phase ? 1 : 0);
          const generation = `${revision}:${hash}`;
          const {
            objects: desiredObjects,
            phases,
            deletes,
            redactions,
          } = yield* chartObjects(transport, news, releaseName, isUpgrade);

          yield* session.note(
            `Applying ${String(desiredObjects.length)} objects from ${news.chart}...`,
          );
          // Turning createNamespace off releases the Namespace. It stays in the cluster.
          const previousObjects = (output?.objects ?? []).filter(
            (object) =>
              !(
                olds?.createNamespace === true &&
                news.createNamespace !== true &&
                object.kind === "Namespace" &&
                object.name === namespace
              ),
          );
          // Install/upgrade hooks need managed namespaces before the normal apply.
          const [namespaces, ordinary] = phase
            ? Arr.partition(desiredObjects, (o) =>
                isNamespace(o) ? Result.succeed(o) : Result.fail(o),
              )
            : [[], desiredObjects];
          if (news.hooks) {
            const priorNamespaces = previousObjects.filter(
              (object) => isNamespace(object) && object.uid !== undefined,
            );
            for (const ref of priorNamespaces) {
              const live = yield* observeHookRef(transport, ref);
              if (
                live._tag === "Present" &&
                (live.metadata.uid !== ref.uid || live.metadata.deletionTimestamp)
              ) {
                return yield* new HelmError({
                  message: `Managed namespace '${ref.name}' was replaced or is terminating; refusing to attach this chart to it`,
                });
              }
            }
          }
          const bootstrap = yield* reconcileObjects({
            transport,
            previousObjects: [],
            desiredObjects: namespaces,
            recordUids: news.hooks,
            redactions,
          });
          const bootstrapNames = new Set(bootstrap.map((o) => o.name));
          const guard = namespaceGuard(transport, bootstrap);
          const run = (event: HookPhase) =>
            runHookPhase(
              transport,
              orderHooks(phases.get(event) ?? []),
              event,
              instanceId,
              generation,
              (ref) =>
                guard(ref).pipe(
                  Effect.filterOrFail(
                    Boolean,
                    () =>
                      new HelmError({
                        message: `Managed namespace changed during Helm hook ${kubernetesObjectKey(ref)}`,
                      }),
                  ),
                ),
            );
          if (phase) yield* run(`pre-${phase}`);
          for (const namespace of bootstrap) {
            if (!(yield* guard(namespace))) {
              return yield* new HelmError({
                message: `Managed namespace '${namespace.name}' changed during Helm chart reconciliation`,
              });
            }
          }
          const objects = yield* reconcileObjects({
            transport,
            recordUids: news.hooks,
            previousObjects: previousObjects.filter(
              (o) => !isNamespace(o) || !bootstrapNames.has(o.name),
            ),
            desiredObjects: ordinary,
            redactions,
          });
          if (phase) yield* run(`post-${phase}`);
          // Preserve the installed delete declaration on repair; templating can
          // generate fresh random values even when the chart did not change.
          const hookGeneration =
            transition === "Repair" || !changed
              ? prior
              : news.hooks || prior
                ? {
                    revision,
                    isUpgrade,
                    ...(deletes.length ? { deleteHooks: Redacted.make(deletes) } : {}),
                  }
                : undefined;
          return {
            connection,
            releaseName,
            namespace,
            chart: news.chart,
            version: news.version,
            objects: [...bootstrap, ...objects],
            ...(hookGeneration ? { hookGeneration } : {}),
            code: { hash },
          };
        }),
        read: Effect.fn(function* ({ output }) {
          if (!output) return undefined;
          const connection = connectionOfOutput(output);
          if (!connection) return undefined;
          // ClusterNotFound fails the drift row. undefined means an object is gone.
          // GETs only: a dry-run PATCH needs `patch`, and re-rendering a chart
          // rerolls randAlphaNum into a false drift.
          const transport = yield* connectCluster(connection);
          const notes = yield* Effect.forEach(
            output.objects,
            (object) =>
              Effect.gen(function* () {
                const key = kubernetesObjectKey(object);
                const observed = yield* readObject({ transport, object }).pipe(
                  Effect.catchTag("KubernetesNotFound", () => Effect.undefined),
                );
                if (!observed) return `missing:${key}`;
                // Older rows stored no selection. Re-rendering the chart is
                // not a read, so only a missing object is drift until apply
                // writes a mask.
                if (object.driftMask === undefined || object.baselineHash === undefined) {
                  return undefined;
                }
                const liveHash = yield* hashDriftSelection(object.driftMask, observed);
                return liveHash === object.baselineHash ? undefined : liveHash;
              }),
            { concurrency: 8 },
          );
          const drifted = notes.filter((note): note is string => note !== undefined);
          if (drifted.length === 0) return output;
          return {
            ...output,
            observedHash: yield* sha256Object({ notes: drifted }),
          };
        }),
        delete: Effect.fn(function* ({ output, instanceId }) {
          const connection = connectionOfOutput(output);
          if (!connection) return;
          const transport = yield* ifClusterExists(connectCluster(connection));
          if (!transport) return;
          const saved = output.hookGeneration;
          if (!saved && !output.objects.some((o) => o.uid))
            return yield* deleteObjects({ transport, objects: output.objects });
          // A replacement namespace is not the installed one. Check again
          // before each action; ordinary child deletion is guarded by its UID.
          const [namespaces, ordinary] = Arr.partition(output.objects, (o) =>
            isNamespace(o) ? Result.succeed(o) : Result.fail(o),
          );
          // Pin legacy Namespace UIDs before running hooks, not only before
          // the final Namespace DELETE. A Namespace missing now is not adopted
          // if another actor creates it after this observation.
          const pinned = (yield* Effect.forEach(namespaces, (ref) => installedRef(transport, ref), {
            concurrency: 8,
          })).filter((ref) => ref !== undefined);
          const missing = new Set(namespaces.map((ref) => ref.name));
          for (const ref of pinned) missing.delete(ref.name);
          const checkNamespace = namespaceGuard(transport, pinned);
          const guard = (ref: KubernetesObjectRef) =>
            missing.has(isNamespace(ref) ? ref.name : (ref.namespace ?? ""))
              ? Effect.succeed(false)
              : checkNamespace(ref);
          const hooks = saved?.deleteHooks
            ? orderHooks(Redacted.value(saved.deleteHooks).map(prepareHook))
            : [];
          const generation = `${saved?.revision ?? 0}:${output.code.hash}`;
          const run = (phase: HookPhase) =>
            runHookPhase(
              transport,
              hooks.filter((h) => h.phases.includes(phase)),
              phase,
              instanceId,
              generation,
              guard,
            );
          yield* run("pre-delete");
          const deleted: KubernetesObjectRef[] = [];
          const retainedNamespaces = new Set<string>();
          for (const ref of sortRefsForDelete(ordinary)) {
            if (!(yield* guard(ref))) continue;
            const installed = yield* installedRef(transport, ref);
            if (!installed || !(yield* guard(ref))) continue;
            const removed = yield* deleteObject({
              transport,
              object: installed,
              omitErrorBody: true,
            }).pipe(
              Effect.as(true),
              Effect.catchIf(
                (error) => error instanceof KubernetesApiError && error.statusCode === 409,
                (error) =>
                  Effect.gen(function* () {
                    const live = yield* observeHookRef(transport, ref);
                    if (live._tag === "Absent") return true;
                    if (live.metadata.uid === installed.uid) return yield* Effect.fail(error);
                    return false;
                  }),
              ),
            );
            if (removed) deleted.push(installed);
            else if (ref.namespace) retainedNamespaces.add(ref.namespace);
          }
          if (hooks.some((hook) => hook.phases.includes("post-delete"))) {
            const replacements = yield* waitForDeletes(transport, deleted);
            for (const ref of replacements)
              if (ref.namespace) retainedNamespaces.add(ref.namespace);
            yield* run("post-delete");
          }
          for (const ref of pinned) {
            if (retainedNamespaces.has(ref.name) || !(yield* guard(ref))) continue;
            yield* deleteObject({ transport, object: ref, omitErrorBody: true });
          }
        }),
      };
    }),
  );
