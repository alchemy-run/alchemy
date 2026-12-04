import { hashDirectory } from "alchemy/Command/Memo";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { isPlainObject } from "alchemy/Util/data";
import { collectRedactedSecrets } from "alchemy/Util/Redaction";
import { sha256Object } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import {
  connectCluster,
  deleteObjects,
  ifClusterExists,
  readObject,
  reconcileObjects,
  resolveKindSpec,
} from "./Client.ts";
import type { ClusterTransport } from "./ClusterAdapter.ts";
import { toConnection, type ClusterLike, type Connection } from "./Connection.ts";
import { hashDriftSelection } from "./internal/declared.ts";
import {
  HelmError,
  hasHookPhase,
  hookPhases,
  isHelmHook,
  renderHelmChart,
} from "./internal/helm.ts";
import { runHookPhase, waitForDeletes } from "./internal/helmHooks.ts";
import { connectionIdentity, connectionOfOutput, tryConnectionOf } from "./internal/workload.ts";
import {
  kubernetesObjectKey,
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
  const hooks = yield* injectNamespace(transport, rendered.filter(isHelmHook), namespace, scopes);
  const placed = yield* injectNamespace(
    transport,
    rendered.filter((object) => !isHelmHook(object)),
    namespace,
    scopes,
  );
  const objects =
    props.createNamespace && namespace !== "default"
      ? [
          {
            apiVersion: "v1",
            kind: "Namespace",
            metadata: { name: namespace },
          } satisfies KubernetesObjectDefinition,
          ...placed,
        ]
      : placed;
  // Served versions project the same physical object (e.g. autoscaling/v1
  // and v2 HPAs). A hook must not acquire or delete an ordinary object.
  const identity = ({ apiVersion, kind, metadata }: KubernetesObjectDefinition) => {
    const slash = apiVersion.indexOf("/");
    const group = slash < 0 ? "" : apiVersion.slice(0, slash);
    return [group, kind, metadata.namespace ?? "_cluster", metadata.name].join("/");
  };
  const managed = new Set(objects.map(identity));
  for (const phase of hookPhases) {
    const names = new Set<string>();
    for (const hook of hooks.filter((o) => hasHookPhase(o, phase))) {
      const key = identity(hook);
      if (managed.has(key) || names.has(key)) {
        return yield* new HelmError({
          message: `Helm hook ${key} has a conflicting identity in ${phase}`,
        });
      }
      names.add(key);
    }
  }
  return { objects, hooks, redactions };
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
            (news.hooks && olds !== undefined && !deepEqual(olds.values, news.values));
          const isUpgrade = changed
            ? output !== undefined && olds !== undefined
            : (output?.hookGeneration?.isUpgrade ?? false);
          const phase =
            news.hooks && changed
              ? !output
                ? "install"
                : olds
                  ? "upgrade"
                  : undefined
              : undefined;
          const revision = (output?.hookGeneration?.revision ?? 0) + (phase ? 1 : 0);
          const generation = `${revision}:${hash}`;
          const {
            objects: desiredObjects,
            hooks,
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
          // A chart-created namespace must exist for its namespaced pre hooks.
          const namespaces = phase
            ? desiredObjects.filter((o) => o.apiVersion === "v1" && o.kind === "Namespace")
            : [];
          const bootstrapKeys = new Set(
            namespaces.map((o) => kubernetesObjectKey(toKubernetesObjectRef(o))),
          );
          const deletes = hooks.filter(
            (o) => hasHookPhase(o, "pre-delete") || hasHookPhase(o, "post-delete"),
          );
          const bootstrap = yield* reconcileObjects({
            transport,
            previousObjects: [],
            desiredObjects: namespaces,
            recordNamespaceUids: deletes.length > 0,
            redactions,
          });
          if (phase) yield* runHookPhase(transport, hooks, `pre-${phase}`, instanceId, generation);
          const objects = yield* reconcileObjects({
            transport,
            recordNamespaceUids: deletes.length > 0,
            previousObjects: previousObjects.filter(
              (o) => !bootstrapKeys.has(kubernetesObjectKey(o)),
            ),
            desiredObjects: desiredObjects.filter(
              (o) => !bootstrapKeys.has(kubernetesObjectKey(toKubernetesObjectRef(o))),
            ),
            redactions,
          });
          if (phase) yield* runHookPhase(transport, hooks, `post-${phase}`, instanceId, generation);
          // Renders can vary even on drift repair (random templates); deletion belongs
          // to the installed generation, never a later re-read of its source directory.
          const hookGeneration = !changed
            ? output?.hookGeneration
            : news.hooks || output?.hookGeneration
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
          if (!saved?.deleteHooks)
            return yield* deleteObjects({ transport, objects: output.objects });
          // Destroy may replay after deleting the namespace but before saving State.
          // Its replacement is not part of this release, even if names match.
          const namespaces = output.objects.filter(
            (o) => o.apiVersion === "v1" && o.kind === "Namespace",
          );
          const skipped = new Set<string>();
          for (const object of namespaces) {
            const live = yield* readObject({ transport, object }).pipe(
              Effect.catchTag("KubernetesNotFound", () => Effect.undefined),
            );
            const meta =
              isPlainObject(live) && isPlainObject(live.metadata) ? live.metadata : undefined;
            if (!meta || meta.deletionTimestamp || (object.uid && meta.uid !== object.uid))
              skipped.add(object.name);
          }
          const hooks = Redacted.value(saved.deleteHooks).filter(
            (hook) => !hook.metadata.namespace || !skipped.has(hook.metadata.namespace),
          );
          const generation = `${saved.revision}:${output.code.hash}`;
          yield* runHookPhase(transport, hooks, "pre-delete", instanceId, generation);
          const ordinary = output.objects.filter(
            (o) => !namespaces.includes(o) && (!o.namespace || !skipped.has(o.namespace)),
          );
          yield* deleteObjects({ transport, objects: ordinary });
          if (hooks.some((hook) => hasHookPhase(hook, "post-delete"))) {
            yield* waitForDeletes(transport, ordinary);
            yield* runHookPhase(transport, hooks, "post-delete", instanceId, generation);
          }
          yield* deleteObjects({
            transport,
            objects: namespaces.filter((o) => !skipped.has(o.name)),
          });
        }),
      };
    }),
  );
