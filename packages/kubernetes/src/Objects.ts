import * as Schema from "effect/Schema";

/**
 * Internal Kubernetes object model + ordering/path helpers powering
 * `Kubernetes.Manifest` and the workload platforms (`Deployment`, `Job`).
 * Not part of the public surface — the public manifest shape is the literal
 * `KubernetesManifest` on `Kubernetes.Manifest`.
 */

export interface KubernetesObjectMetadata {
  name: string;
  namespace?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

export type KubernetesObjectDefinition = {
  apiVersion: string;
  kind: string;
  metadata: KubernetesObjectMetadata;
} & Record<string, unknown>;

export interface KubernetesObjectRef {
  /** Installed UID when lifecycle operations must not target a replacement by name. */
  uid?: string;
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
  /**
   * Fingerprint of the declared fields last applied. Reads compare a GET
   * projected through {@link driftMask} to this.
   */
  baselineHash?: string;
  /**
   * Declared-field mask from the last apply. Absent on state written before
   * selections existed; those rows still detect a deleted object.
   */
  driftMask?: unknown;
}

export interface KubernetesObjectBinding {
  type: "kubernetes-object";
  object: KubernetesObjectDefinition;
}

export const KubernetesObjectScope = Schema.Literals(["Cluster", "Namespaced"]);
export type KubernetesObjectScope = typeof KubernetesObjectScope.Type;

/** The part of an API response that authorizes observation/deletion by UID. */
export const KubernetesObservedObject = Schema.Struct({
  apiVersion: Schema.NonEmptyString,
  kind: Schema.NonEmptyString,
  metadata: Schema.Struct({
    name: Schema.NonEmptyString,
    namespace: Schema.optionalKey(Schema.NonEmptyString),
    uid: Schema.NonEmptyString,
    annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    deletionTimestamp: Schema.NullOr(Schema.String).pipe(Schema.optionalKey),
  }),
});

export const isNamespace = (object: Pick<KubernetesObjectRef, "apiVersion" | "kind">) =>
  object.apiVersion === "v1" && object.kind === "Namespace";

export const isCustomResourceDefinition = (
  object: Pick<KubernetesObjectRef, "apiVersion" | "kind">,
) => object.apiVersion === "apiextensions.k8s.io/v1" && object.kind === "CustomResourceDefinition";

export const kubernetesApiVersion = (apiVersion: string) => {
  const slash = apiVersion.indexOf("/");
  return slash < 0
    ? { group: "", version: apiVersion }
    : { group: apiVersion.slice(0, slash), version: apiVersion.slice(slash + 1) };
};

export const kubernetesDiscoveryPath = (apiVersion: string) => {
  const { group, version } = kubernetesApiVersion(apiVersion);
  return group ? `/apis/${group}/${version}` : `/api/${version}`;
};

export interface KubernetesObjectKindSpec {
  plural: string;
  scope: KubernetesObjectScope;
  applyRank: number;
}

/** Apply rank for kinds not in the static table (applied last, deleted first). */
export const DEFAULT_APPLY_RANK = 100;

const supportedKinds: Record<string, KubernetesObjectKindSpec> = {
  "v1/Namespace": {
    plural: "namespaces",
    scope: "Cluster",
    applyRank: 10,
  },
  // CRDs apply right after namespaces so a chart's custom resources
  // (default rank 100) always find their definition registered.
  "apiextensions.k8s.io/v1/CustomResourceDefinition": {
    plural: "customresourcedefinitions",
    scope: "Cluster",
    applyRank: 15,
  },
  "v1/ServiceAccount": {
    plural: "serviceaccounts",
    scope: "Namespaced",
    applyRank: 20,
  },
  "v1/ConfigMap": {
    plural: "configmaps",
    scope: "Namespaced",
    applyRank: 30,
  },
  "v1/Secret": {
    plural: "secrets",
    scope: "Namespaced",
    applyRank: 30,
  },
  "v1/Service": {
    plural: "services",
    scope: "Namespaced",
    applyRank: 40,
  },
  "apps/v1/Deployment": {
    plural: "deployments",
    scope: "Namespaced",
    applyRank: 50,
  },
  "apps/v1/StatefulSet": {
    plural: "statefulsets",
    scope: "Namespaced",
    applyRank: 50,
  },
  "apps/v1/DaemonSet": {
    plural: "daemonsets",
    scope: "Namespaced",
    applyRank: 50,
  },
  "batch/v1/Job": {
    plural: "jobs",
    scope: "Namespaced",
    applyRank: 60,
  },
  "batch/v1/CronJob": {
    plural: "cronjobs",
    scope: "Namespaced",
    applyRank: 60,
  },
  "v1/Pod": {
    plural: "pods",
    scope: "Namespaced",
    applyRank: 60,
  },
};

const objectTypeKey = (input: Pick<KubernetesObjectRef, "apiVersion" | "kind">) =>
  `${input.apiVersion}/${input.kind}`;

/** Look up the static kind table; `undefined` for kinds needing discovery. */
export const lookupKubernetesKindSpec = (
  input: Pick<KubernetesObjectRef, "apiVersion" | "kind">,
): KubernetesObjectKindSpec | undefined => supportedKinds[objectTypeKey(input)];

export const getKubernetesKindSpec = (input: Pick<KubernetesObjectRef, "apiVersion" | "kind">) => {
  const spec = lookupKubernetesKindSpec(input);
  if (!spec) {
    throw new Error(`Unsupported Kubernetes object ${input.apiVersion}/${input.kind}`);
  }
  return spec;
};

const applyRankOf = (input: Pick<KubernetesObjectRef, "apiVersion" | "kind">) =>
  lookupKubernetesKindSpec(input)?.applyRank ?? DEFAULT_APPLY_RANK;

export const toKubernetesObjectRef = (object: KubernetesObjectDefinition): KubernetesObjectRef => ({
  apiVersion: object.apiVersion,
  kind: object.kind,
  name: object.metadata.name,
  namespace: object.metadata.namespace,
});

export const kubernetesObjectKey = (
  input: Pick<KubernetesObjectRef, "apiVersion" | "kind" | "name" | "namespace">,
) => [input.apiVersion, input.kind, input.namespace ?? "_cluster", input.name].join("/");

/**
 * Kubernetes versions of the same group/kind address the same physical object.
 * Input must already be normalized for Kubernetes resource scope. An object's
 * UID, unlike this key, changes if the named object is deleted and recreated.
 */
export const kubernetesPhysicalObjectKey = (
  input: Pick<KubernetesObjectRef, "apiVersion" | "kind" | "name" | "namespace">,
) => {
  const { group } = kubernetesApiVersion(input.apiVersion);
  return [group, input.kind, input.namespace ?? "_cluster", input.name].join("/");
};

const compareRefs = (a: KubernetesObjectRef, b: KubernetesObjectRef) =>
  kubernetesObjectKey(a).localeCompare(kubernetesObjectKey(b));

export const sortObjectsForApply = (objects: ReadonlyArray<KubernetesObjectDefinition>) =>
  [...objects].sort(
    (a, b) =>
      applyRankOf(a) - applyRankOf(b) ||
      compareRefs(toKubernetesObjectRef(a), toKubernetesObjectRef(b)),
  );

export const sortRefsForDelete = <Ref extends KubernetesObjectRef>(objects: readonly Ref[]) =>
  [...objects].sort((a, b) => applyRankOf(b) - applyRankOf(a) || compareRefs(a, b));

export const chunkByApplyRank = (objects: ReadonlyArray<KubernetesObjectDefinition>) => {
  const chunks: KubernetesObjectDefinition[][] = [];

  for (const object of sortObjectsForApply(objects)) {
    const rank = applyRankOf(object);
    const current = chunks[chunks.length - 1];
    if (!current) {
      chunks.push([object]);
      continue;
    }

    const currentRank = applyRankOf(current[0]);
    if (currentRank === rank) {
      current.push(object);
    } else {
      chunks.push([object]);
    }
  }

  return chunks;
};

/**
 * Build the REST path for an object given its (statically-known or
 * discovered) kind spec.
 */
export const buildKubernetesObjectPathWithSpec = (
  input: Pick<KubernetesObjectRef, "apiVersion" | "kind" | "name" | "namespace">,
  spec: KubernetesObjectKindSpec,
) => {
  const base = kubernetesDiscoveryPath(input.apiVersion);

  if (spec.scope === "Namespaced") {
    if (!input.namespace) {
      throw new Error(
        `Kubernetes object ${input.apiVersion}/${input.kind}/${input.name} requires a namespace`,
      );
    }

    return `${base}/namespaces/${encodeURIComponent(input.namespace)}/${spec.plural}/${encodeURIComponent(input.name)}`;
  }

  return `${base}/${spec.plural}/${encodeURIComponent(input.name)}`;
};

export const buildKubernetesObjectPath = (
  input: Pick<KubernetesObjectRef, "apiVersion" | "kind" | "name" | "namespace">,
) => buildKubernetesObjectPathWithSpec(input, getKubernetesKindSpec(input));
