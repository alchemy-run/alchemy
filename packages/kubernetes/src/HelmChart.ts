import { hashDirectory } from "alchemy/Command/Memo";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { collectRedactedSecrets, reveal } from "alchemy/Util/Redaction";
import { sha256Object } from "alchemy/Util/sha256";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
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
import { HelmError, renderHelmChart } from "./internal/helm.ts";
import {
  deleteAndWait,
  hooksOf,
  isDeleteHook,
  runHooks,
  type HookPhase,
} from "./internal/helmHooks.ts";
import { connectionIdentity, connectionOfOutput, tryConnectionOf } from "./internal/workload.ts";
import {
  kubernetesObjectKey,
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
   * How long to wait for each hook Job or Pod to finish, and for each deleted
   * object to be gone. Same as `helm install --timeout`: it limits every wait
   * on its own, not the whole deploy.
   * @default "5 minutes"
   */
  timeout?: Duration.Input;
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
    /** References to the applied Kubernetes objects. Hooks aren't included. */
    objects: KubernetesObjectRef[];
    /** The deployed chart's `pre-delete` and `post-delete` hooks, which destroy runs. */
    deleteHooks?: Redacted.Redacted<KubernetesObjectDefinition[]>;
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
 * out of the render, and deletes everything on destroy. There is no
 * in-cluster Helm release record; the target `cluster` can be a managed
 * cluster resource (e.g. `AWS.EKS.Cluster`) or any cluster your kubeconfig
 * can reach.
 *
 * The chart's hooks run as they do under `helm install`, `helm upgrade` and
 * `helm uninstall`: install or upgrade hooks before and after the objects are
 * applied, and delete hooks around the destroy. A hook Job that fails fails
 * the deploy, and the next deploy runs that phase's hooks again. Deploying an
 * unchanged chart runs no hooks. `helm test` and rollback hooks never run.
 * Templates always render as an install (`.Release.IsInstall`), so a hook
 * the chart renders only under `.Release.IsUpgrade` doesn't run.
 *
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
 * ### Running Hooks
 * **Example:** Wait longer for a migration Job
 * ```typescript
 * const app = yield* Kubernetes.HelmChart("App", {
 *   cluster,
 *   chart: "./charts/app",
 *   timeout: "20 minutes",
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

const defaultTimeout: Duration.Input = "5 minutes";

/** Objects everything else in the chart may need: applied first, deleted last. */
const isPrerequisite = (object: Pick<KubernetesObjectRef, "kind">) =>
  object.kind === "Namespace" || object.kind === "CustomResourceDefinition";

/** Whether one of these CRDs serves the object's kind. */
const isDefinedBy = (
  crds: ReadonlyArray<KubernetesObjectDefinition>,
  object: KubernetesObjectDefinition,
) =>
  crds.some((crd) => {
    const spec = crd.spec as
      | {
          group?: string;
          names?: { kind?: string };
          versions?: { name?: string; served?: boolean }[];
        }
      | undefined;
    return (
      spec?.names?.kind === object.kind &&
      spec.versions?.some(
        (version) => version.served && `${spec.group}/${version.name}` === object.apiVersion,
      )
    );
  });

/**
 * Charts commonly omit `metadata.namespace` and rely on the install
 * namespace. Server-side apply addresses objects by explicit path, so
 * inject the target namespace into namespaced objects that omit it
 * (resolving each kind's scope; cluster-scoped objects pass through).
 *
 * The API server takes a moment to serve a CRD the chart just applied, so
 * this also waits for the kinds `crds` defines.
 */
const injectNamespace = Effect.fn(function* (
  transport: ClusterTransport,
  objects: ReadonlyArray<KubernetesObjectDefinition>,
  namespace: string,
  crds: ReadonlyArray<KubernetesObjectDefinition>,
  timeout: Duration.Input,
) {
  return yield* Effect.forEach(objects, (object) =>
    Effect.gen(function* () {
      const defined = isDefinedBy(crds, object);
      if (object.metadata.namespace !== undefined && !defined) return object;
      const spec = yield* resolveKindSpec({ transport, input: object }).pipe(
        Effect.retry({
          while: (error) => defined && error._tag === "KubernetesNotFound",
          schedule: Schedule.spaced("500 millis"),
        }),
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new HelmError({
                message: `Timed out waiting for the cluster to serve ${object.apiVersion} ${object.kind}`,
              }),
            ),
        }),
      );
      if (spec.scope === "Cluster" || object.metadata.namespace !== undefined) return object;
      return {
        ...object,
        metadata: { ...object.metadata, namespace },
      } satisfies KubernetesObjectDefinition;
    }),
  );
});

/** Stamped on hooks, so one chart never deletes another's. */
const hookOwner = Effect.fn(function* (fqn: string) {
  const stack = yield* Stack;
  const stage = yield* Stage;
  return `${stack.name}/${stage}/${fqn}`;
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
        reconcile: Effect.fn(function* ({ id, fqn, news, olds, output, session }) {
          const releaseName = yield* resolveReleaseName(id, news, output);
          const namespace = news.namespace ?? "default";
          const timeout = news.timeout ?? defaultTimeout;
          const connection = toConnection(news.cluster);
          const transport = yield* connectCluster(connection);
          const hash = yield* computeChartHash(news, releaseName);

          yield* session.note(
            `Rendering Helm chart ${news.chart}${news.version ? `@${news.version}` : ""}...`,
          );
          // Hooks run when the chart changes, not when a deploy only repairs
          // drift. The hash can't see inside Redacted values, so compare them.
          const changed =
            output === undefined ||
            hash !== output.code.hash ||
            (olds !== undefined && !deepEqual(olds.values, news.values));
          const event = output === undefined ? "install" : "upgrade";
          const redactions = news.values === undefined ? [] : collectRedactedSecrets(news.values);
          const rendered = yield* renderHelmChart({
            chart: news.chart,
            repo: news.repo,
            version: news.version,
            releaseName,
            namespace,
            values: news.values,
            includeCrds: news.includeCrds,
          });

          yield* session.note(
            `Applying ${String(rendered.objects.length)} objects from ${news.chart}...`,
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
          // Hooks can need the chart's Namespace and CRDs, so those go first.
          const prerequisites = rendered.objects.filter(isPrerequisite);
          if (
            news.createNamespace &&
            namespace !== "default" &&
            !prerequisites.some((o) => o.kind === "Namespace" && o.metadata.name === namespace)
          ) {
            prerequisites.unshift({
              apiVersion: "v1",
              kind: "Namespace",
              metadata: { name: namespace },
            });
          }
          const applied = yield* reconcileObjects({
            transport,
            previousObjects: [],
            desiredObjects: prerequisites,
            redactions,
          });

          const place = (objects: ReadonlyArray<KubernetesObjectDefinition>) =>
            injectNamespace(transport, objects, namespace, prerequisites, timeout);
          const desiredObjects = yield* place(
            rendered.objects.filter((object) => !isPrerequisite(object)),
          );
          const hooks = changed ? yield* place(rendered.hooks) : [];
          const owner = yield* hookOwner(fqn);
          const run = (phase: HookPhase) =>
            runHooks({
              transport,
              hooks,
              phase,
              owner,
              managed: previousObjects,
              timeout,
              redactions,
              note: session.note,
            });

          yield* run(`pre-${event}`);

          // An object that became a hook is no longer the chart's to prune.
          const settled = new Set(
            [...applied, ...hooksOf(hooks, `pre-${event}`).map(toKubernetesObjectRef)].map(
              kubernetesObjectKey,
            ),
          );
          const objects = yield* reconcileObjects({
            transport,
            previousObjects: previousObjects.filter(
              (object) => !settled.has(kubernetesObjectKey(object)),
            ),
            desiredObjects,
            redactions,
          });
          yield* run(`post-${event}`);

          return {
            connection,
            releaseName,
            namespace,
            chart: news.chart,
            version: news.version,
            objects: [...applied, ...objects],
            // Rendering again can roll new random values, so an unchanged
            // chart keeps the hooks it was deployed with.
            deleteHooks: changed ? Redacted.make(hooks.filter(isDeleteHook)) : output.deleteHooks,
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
        delete: Effect.fn(function* ({ fqn, olds, output, session }) {
          const connection = connectionOfOutput(output);
          if (!connection) return;
          const transport = yield* ifClusterExists(connectCluster(connection));
          if (!transport) return;

          const hooks = output.deleteHooks === undefined ? [] : reveal(output.deleteHooks);
          if (hooks.length === 0) {
            return yield* deleteObjects({ transport, objects: output.objects });
          }
          const timeout = olds?.timeout ?? defaultTimeout;
          const owner = yield* hookOwner(fqn);
          const run = (phase: HookPhase) =>
            runHooks({
              transport,
              hooks,
              phase,
              owner,
              managed: output.objects,
              timeout,
              redactions: collectRedactedSecrets(olds?.values),
              note: session.note,
            });

          const ordinary = output.objects.filter((object) => !isPrerequisite(object));
          // When a destroy that got past this point is run again, the objects a
          // pre-delete hook works on are gone and it could never finish.
          const remaining = yield* Effect.filter(
            ordinary,
            (object) =>
              readObject({ transport, object }).pipe(
                Effect.as(true),
                Effect.catchTag("KubernetesNotFound", () => Effect.succeed(false)),
              ),
            { concurrency: 8 },
          );
          if (remaining.length > 0 || ordinary.length === 0) yield* run("pre-delete");
          yield* deleteAndWait(transport, sortRefsForDelete(remaining), timeout);
          yield* run("post-delete");
          yield* deleteObjects({ transport, objects: output.objects.filter(isPrerequisite) });
        }),
      };
    }),
  );
