import * as https from "node:https";
import { isPlainObject, unwrapRedacted } from "alchemy/Util/data";
import { collectRedactedSecrets, redactJson } from "alchemy/Util/Redaction";
/**
 * Internal Kubernetes API client: transport-agnostic server-side apply and
 * kind discovery for arbitrary (CRD) manifests. Powers
 * `Kubernetes.Manifest`, `Kubernetes.Deployment`, `Kubernetes.Job`,
 * `Kubernetes.HelmChart`, and the `AWS.EKS.Cluster` kubernetes-object
 * binding channel. Not exported from the Kubernetes index.
 *
 * Authentication is delegated to the connection's {@link ClusterAdapter}:
 * every request mints headers through the resolved
 * {@link ClusterTransport}, so short-lived tokens (EKS SigV4 presigns,
 * exec-plugin credentials) stay fresh.
 */
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import {
  ClusterNotFoundError,
  findClusterAdapter,
  type ClusterTransport,
} from "./ClusterAdapter.ts";
import type { Connection } from "./Connection.ts";
import { driftMask, hashDriftSelection } from "./internal/declared.ts";
import {
  buildKubernetesObjectPathWithSpec,
  chunkByApplyRank,
  DEFAULT_APPLY_RANK,
  isNamespace,
  kubernetesDiscoveryPath,
  KubernetesObservedObject,
  kubernetesObjectKey,
  kubernetesPhysicalObjectKey,
  lookupKubernetesKindSpec,
  sortRefsForDelete,
  toKubernetesObjectRef,
  type KubernetesObjectDefinition,
  type KubernetesObjectKindSpec,
  type KubernetesObjectRef,
} from "./Objects.ts";

export class KubernetesClientOperationFailed extends Data.TaggedError(
  "KubernetesClientOperationFailed",
)<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** POST reached the wire, or returned without a usable commit receipt. Observe; never replay it. */
export class KubernetesHookCreateUncertain extends Data.TaggedError(
  "KubernetesHookCreateUncertain",
)<{
  readonly message: string;
}> {}

/** A successful HTTP status did not carry the expected Kubernetes response. */
export class KubernetesInvalidResponse extends Data.TaggedError("KubernetesInvalidResponse")<{
  readonly message: string;
  readonly reason?: "Malformed" | "Identity";
}> {}

const decodeJson = Schema.decodeResult(Schema.fromJsonString(Schema.Unknown));
const decodeObservedObject = Schema.decodeUnknownResult(KubernetesObservedObject);
type KubernetesRequestMethod = "GET" | "POST" | "PATCH" | "DELETE";

const isWrite = (method: KubernetesRequestMethod) => method === "POST" || method === "PATCH";
const isSuccess = (status: number) => status >= 200 && status < 300;

export class KubernetesApiError extends Data.TaggedError("KubernetesApiError")<{
  method: string;
  path: string;
  statusCode: number;
  body: string;
}> {
  override get message(): string {
    return `${this.method} ${this.path} responded ${this.statusCode}: ${
      this.body.length > 0 ? this.body.slice(0, 1000) : "(empty body)"
    }`;
  }
}

export const isKubernetesConflict = (error: unknown): error is KubernetesApiError =>
  error instanceof KubernetesApiError && error.statusCode === 409;

/** An object ref that cannot be mapped to a REST path (e.g. a namespaced kind without a namespace). */
export class KubernetesObjectPathError extends Data.TaggedError("KubernetesObjectPathError")<{
  message: string;
  cause?: unknown;
}> {}

const fieldManager = "alchemy";

/** Deadline for auth-header minting and for each read or delete attempt. */
const requestTimeout = "10 seconds";

/**
 * Deadline for each write attempt. The API server validates a write against
 * its schema before answering, and a CRD with a multi-megabyte schema takes
 * it well over 10s. 60s is the API server's own default `--request-timeout`,
 * so a write still waiting by then has stalled, not slowed down.
 */
const writeTimeout = "60 seconds";

/**
 * Resolve the {@link ClusterTransport} for a connection through its
 * registered adapter.
 */
export const connectCluster = (connection: Connection) =>
  findClusterAdapter(connection.auth.kind).pipe(
    Effect.flatMap((adapter) => adapter.connect(connection)),
  );

/** 404 from the apiserver, including a removed CRD's discovery 404. */
export class KubernetesNotFound extends Data.TaggedError("KubernetesNotFound")<{
  method: string;
  path: string;
  body: string;
}> {
  override get message(): string {
    return `${this.method} ${this.path} responded 404: ${
      this.body.length > 0 ? this.body.slice(0, 1000) : "(empty body)"
    }`;
  }
}

/**
 * The effect's result when the cluster exists. `ClusterNotFoundError`
 * becomes `undefined`; auth and HTTP failures stay failures.
 */
export const ifClusterExists = <A, E, R>(effect: Effect.Effect<A, ClusterNotFoundError | E, R>) =>
  effect.pipe(Effect.catchTag("Kubernetes.ClusterNotFoundError", () => Effect.undefined));

const requestJson = Effect.fn(function* ({
  transport,
  method,
  path,
  body,
  redactions = [],
  omitErrorBody = false,
}: {
  transport: ClusterTransport;
  method: KubernetesRequestMethod;
  path: string;
  body?: Record<string, unknown>;
  /** A rendered hook can contain secrets transformed by arbitrary chart templates. */
  omitErrorBody?: boolean;
  /** Secrets already plaintext in `body` (Helm renders them). */
  redactions?: readonly string[];
}) {
  // Outside the attempt retry: a hung token mint must not be retried as
  // if it were a refused connection.
  const headers = yield* transport.headers.pipe(Effect.timeout(requestTimeout));
  const url = new URL(path, transport.endpoint);
  // JSON.stringify(Redacted) emits the display placeholder. Unwrap only at
  // the wire so plans and state keep the wrapper.
  const prepared = yield* Effect.sync(() => {
    const payload = body === undefined ? undefined : JSON.stringify(unwrapRedacted(body));
    return {
      payload,
      contentLength: payload === undefined ? undefined : Buffer.byteLength(payload),
      ca:
        transport.certificateAuthorityData === undefined
          ? undefined
          : Buffer.from(transport.certificateAuthorityData, "base64").toString("utf8"),
      secrets: [...(body === undefined ? [] : collectRedactedSecrets(body)), ...redactions],
    };
  });

  const response = yield* Effect.callback<
    { readonly statusCode: number; readonly body: string },
    Error
  >((resume, signal) => {
    const request = https.request(
      {
        signal,
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method,
        // Bun may replay requests put on a stale pooled socket. Use a
        // one-shot connection for hooks; only observation may recover a POST.
        ...(method === "POST" ? { agent: false } : {}),
        headers: {
          ...headers,
          Accept: "application/json",
          ...(method === "POST" ? { Connection: "close" } : {}),
          ...(prepared.payload === undefined
            ? {}
            : {
                "Content-Type":
                  method === "PATCH" ? "application/apply-patch+yaml" : "application/json",
                "Content-Length": prepared.contentLength,
              }),
        },
        ...(prepared.ca === undefined ? {} : { ca: prepared.ca }),
        ...(transport.clientCert
          ? {
              cert: transport.clientCert.certificate,
              key: transport.clientCert.key,
            }
          : {}),
        ...(transport.insecureSkipTlsVerify ? { rejectUnauthorized: false } : {}),
      },
      (incoming) => {
        const statusCode = incoming.statusCode ?? 500;
        if (omitErrorBody && !isSuccess(statusCode)) {
          // Rejection headers are definitive even if their error body is cut
          // off. Never read server-provided body text for protected charts.
          resume(Effect.succeed({ statusCode, body: "" }));
          incoming.destroy();
          return;
        }
        const chunks: Uint8Array[] = [];
        incoming.on("data", (chunk: Uint8Array) => {
          chunks.push(chunk);
        });
        incoming.on("error", (error) => {
          resume(Effect.fail(error));
        });
        incoming.on("aborted", () => {
          resume(
            Effect.fail(
              new KubernetesClientOperationFailed({
                message: `Kubernetes ${method} ${path} response aborted`,
              }),
            ),
          );
        });
        incoming.on("end", () => {
          if (incoming.complete === false) {
            resume(
              Effect.fail(
                new KubernetesClientOperationFailed({
                  message: `Kubernetes ${method} ${path} response ended before completion`,
                }),
              ),
            );
            return;
          }
          resume(
            Effect.sync(() => ({
              statusCode,
              body: Buffer.concat(chunks).toString("utf8"),
            })),
          );
        });
      },
    );
    request.on("error", (error) => {
      resume(
        Effect.fail(
          error instanceof Error
            ? error
            : new KubernetesClientOperationFailed({ message: String(error) }),
        ),
      );
    });
    if (prepared.payload !== undefined) request.write(prepared.payload);
    request.end();
    // Bun's TLS client ignores AbortSignal. Destroying the socket releases it.
    // Effect.callback already drops a second resume, and this finalizer runs
    // on the same interrupt that aborts `signal`.
    return Effect.sync(() => {
      request.destroy();
      request.socket?.destroy();
    });
  }).pipe(
    Effect.timeout(isWrite(method) ? writeTimeout : requestTimeout),
    Effect.mapError((error) => {
      if (method === "POST") {
        return new KubernetesHookCreateUncertain({
          message: `Kubernetes POST ${path} did not yield a complete response`,
        });
      }
      return new KubernetesClientOperationFailed({
        message: omitErrorBody
          ? `Failed Kubernetes ${method} ${path}`
          : `Failed Kubernetes ${method} ${path}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }),
    // Transport-level failures (ECONNREFUSED/ECONNRESET/ETIMEDOUT/DNS,
    // the per-attempt deadline) are transient — a fresh managed endpoint's
    // load balancer can refuse connections for a short window after the
    // cluster reports ready. GET/SSA PATCH/DELETE are safe to retry. A
    // hook POST might already have executed and disappeared: never blindly replay it. HTTP status errors are classified
    // below and are not retried here.
    Effect.retry({
      while: () => method !== "POST",
      schedule: Schedule.max([Schedule.spaced("5 seconds"), Schedule.recurs(8)]),
    }),
  );

  if (!isSuccess(response.statusCode)) {
    // Error bodies can echo the request. Scrub only failures —
    // a successful dry-run is the object we compare for drift.
    const responseBody = omitErrorBody
      ? ""
      : yield* Effect.sync(() => redactJson(response.body, prepared.secrets));
    if (response.statusCode === 404) {
      return yield* new KubernetesNotFound({ method, path, body: responseBody });
    }
    return yield* new KubernetesApiError({
      method,
      path,
      statusCode: response.statusCode,
      body: responseBody,
    });
  }

  if (method === "DELETE" && !response.body.trim()) return undefined;
  const decoded = decodeJson(response.body);
  if (Result.isSuccess(decoded)) return decoded.success;
  const message = `Kubernetes ${method} ${path} did not return valid JSON`;
  return yield* method === "POST"
    ? new KubernetesHookCreateUncertain({ message })
    : new KubernetesInvalidResponse({ message });
});

// ─────────────────────────────────────────────────────── kind discovery ──

const decodeApiResourceList = Schema.decodeUnknownResult(
  Schema.Struct({
    resources: Schema.Array(
      Schema.Struct({
        name: Schema.NonEmptyString,
        kind: Schema.NonEmptyString,
        namespaced: Schema.Boolean,
      }),
    ),
  }),
);
// One resolution per (endpoint, apiVersion, kind) per process. Plain cached
// values (no finalizers), so module scope is safe.
const discoveredKinds = new Map<string, KubernetesObjectKindSpec>();

/**
 * Resolve the REST mapping (plural + scope) for an arbitrary kind: static
 * table fast path, then the Kubernetes discovery API (`/apis/{g}/{v}` or
 * `/api/v1`). This is what lets `Kubernetes.Manifest` apply any CRD.
 */
export const resolveKindSpec = Effect.fn(function* ({
  transport,
  input,
}: {
  transport: ClusterTransport;
  input: Pick<KubernetesObjectRef, "apiVersion" | "kind">;
}) {
  const staticSpec = lookupKubernetesKindSpec(input);
  if (staticSpec) return staticSpec;

  const cacheKey = `${transport.endpoint}|${input.apiVersion}|${input.kind}`;
  const cached = discoveredKinds.get(cacheKey);
  if (cached) return cached;

  const discoveryPath = kubernetesDiscoveryPath(input.apiVersion);
  const listed = decodeApiResourceList(
    yield* requestJson({
      transport,
      method: "GET",
      path: discoveryPath,
      omitErrorBody: true,
    }),
  );
  if (Result.isFailure(listed)) {
    return yield* new KubernetesInvalidResponse({
      message: `Kubernetes discovery ${discoveryPath} returned an invalid resource list`,
    });
  }

  const resource = listed.success.resources.find(
    (candidate) => candidate.kind === input.kind && !candidate.name.includes("/"),
  );

  if (!resource?.name) {
    return yield* new KubernetesNotFound({
      method: "GET",
      path: discoveryPath,
      body: `Kind '${input.kind}' not found in API group '${input.apiVersion}'`,
    });
  }

  const spec: KubernetesObjectKindSpec = {
    plural: resource.name,
    scope: resource.namespaced ? "Namespaced" : "Cluster",
    applyRank: DEFAULT_APPLY_RANK,
  };
  discoveredKinds.set(cacheKey, spec);
  return spec;
});

const buildPath = Effect.fn(function* ({
  transport,
  object,
}: {
  transport: ClusterTransport;
  object: KubernetesObjectRef;
}) {
  const spec = yield* resolveKindSpec({ transport, input: object });
  const path = yield* Effect.try({
    try: () => buildKubernetesObjectPathWithSpec(object, spec),
    catch: (error) =>
      new KubernetesObjectPathError({
        message: error instanceof Error ? error.message : String(error),
        cause: error,
      }),
  });
  return { path, ref: spec.scope === "Cluster" ? { ...object, namespace: undefined } : object };
});

// ─────────────────────────────────────────────────────────── object ops ──

export const readObject = Effect.fn(function* ({
  transport,
  object,
  omitErrorBody = false,
}: {
  transport: ClusterTransport;
  object: KubernetesObjectRef;
  omitErrorBody?: boolean;
}) {
  const { path } = yield* buildPath({ transport, object });
  return yield* readPath(transport, path, omitErrorBody);
});

const readPath = (transport: ClusterTransport, path: string, omitErrorBody: boolean) =>
  requestJson({ transport, method: "GET", path, omitErrorBody }).pipe(
    // Drift reads a whole Helm release at once. A 429 is the apiserver
    // asking for a pause, not a failed object.
    Effect.retry({
      while: (error) => error instanceof KubernetesApiError && error.statusCode === 429,
      schedule: Schedule.max([Schedule.spaced("1 second"), Schedule.recurs(4)]),
    }),
  );

export const applyObject = Effect.fn(function* ({
  transport,
  object,
  redactions,
  omitErrorBody = false,
}: {
  transport: ClusterTransport;
  object: KubernetesObjectDefinition;
  /** Plaintext secrets already rendered into `object` (Helm values). */
  redactions?: readonly string[];
  omitErrorBody?: boolean;
}) {
  const { path: basePath } = yield* buildPath({
    transport,
    object: toKubernetesObjectRef(object),
  });
  const path = `${basePath}?fieldManager=${fieldManager}&force=true`;

  // A freshly provisioned cluster's API server briefly 5xxes while warming
  // up, and the creator's bootstrap access can propagate asynchronously
  // (401/403 in the first minute).
  return yield* requestJson({
    transport,
    method: "PATCH",
    path,
    body: object,
    redactions,
    omitErrorBody,
  }).pipe(
    Effect.retry({
      while: (e): boolean =>
        e instanceof KubernetesApiError &&
        (e.statusCode >= 500 ||
          e.statusCode === 429 ||
          e.statusCode === 401 ||
          e.statusCode === 403),
      schedule: Schedule.max([Schedule.spaced("6 seconds"), Schedule.recurs(10)]),
    }),
  );
});

/**
 * Decode a named object's concrete identity, not just its declared fields.
 * Wrong routed identity in a successful reply is an invalid protocol receipt.
 */
export const decodeNamedObject = (raw: unknown, expected: KubernetesObjectRef) => {
  const decoded = decodeObservedObject(raw);
  if (Result.isFailure(decoded)) {
    return Result.fail(
      new KubernetesInvalidResponse({
        reason: "Malformed",
        message: `Kubernetes returned invalid object metadata for ${kubernetesObjectKey(expected)}`,
      }),
    );
  }
  const { apiVersion, kind, metadata } = decoded.success;
  if (
    apiVersion !== expected.apiVersion ||
    kind !== expected.kind ||
    metadata.name !== expected.name ||
    metadata.namespace !== expected.namespace
  ) {
    return Result.fail(
      new KubernetesInvalidResponse({
        reason: "Identity",
        message: `Kubernetes returned an unexpected object identity for ${kubernetesObjectKey(expected)}`,
      }),
    );
  }
  return Result.succeed({ metadata, raw });
};

/** Only an object-level GET 404 proves absence; discovery failures propagate. */
export const observeNamedObject = Effect.fn(function* (
  transport: ClusterTransport,
  object: KubernetesObjectRef,
) {
  const { path, ref } = yield* buildPath({ transport, object });
  return yield* readPath(transport, path, true).pipe(
    Effect.flatMap((raw) => Effect.fromResult(decodeNamedObject(raw, ref))),
    Effect.asSome,
    Effect.catchTag("KubernetesNotFound", () => Effect.succeedNone),
  );
});

/** Create a named object without taking over an existing object (unlike SSA). */
export const createNamedObject = Effect.fn(function* (
  transport: ClusterTransport,
  object: KubernetesObjectDefinition,
) {
  const { path } = yield* buildPath({ transport, object: toKubernetesObjectRef(object) });
  return yield* requestJson({
    transport,
    method: "POST",
    path: `${path.slice(0, path.lastIndexOf("/"))}?fieldManager=${fieldManager}`,
    body: object,
    omitErrorBody: true,
  });
});

export const deleteObject = Effect.fn(function* ({
  transport,
  object,
  uid = object.uid,
  omitErrorBody = false,
  propagationPolicy = "Background",
}: {
  transport: ClusterTransport;
  object: KubernetesObjectRef;
  /** Never delete a replacement with the same name after observing a hook. */
  uid?: string;
  omitErrorBody?: boolean;
  propagationPolicy?: "Foreground" | "Background";
}) {
  const { path } = yield* buildPath({ transport, object });
  yield* requestJson({
    transport,
    method: "DELETE",
    omitErrorBody,
    // batch/v1 Jobs orphan their pods on DELETE unless a propagation
    // policy is set; Background matches kubectl's default.
    path: `${path}?propagationPolicy=${propagationPolicy}`,
    ...(uid === undefined
      ? {}
      : {
          body: {
            apiVersion: "v1",
            kind: "DeleteOptions",
            propagationPolicy,
            preconditions: { uid },
          },
        }),
  }).pipe(Effect.catchTag("KubernetesNotFound", () => Effect.void));
});

/** Finish a UID-conditioned DELETE without treating other HTTP conflicts as success. */
export const deleteObservedObject = Effect.fn(function* (
  transport: ClusterTransport,
  object: KubernetesObjectRef & { uid: string },
  propagationPolicy: "Foreground" | "Background" = "Background",
) {
  return yield* deleteObject({ transport, object, propagationPolicy, omitErrorBody: true }).pipe(
    Effect.as("Deleted" as const),
    Effect.catchIf(isKubernetesConflict, (original) =>
      Effect.gen(function* () {
        const observed = yield* Effect.exit(observeNamedObject(transport, object));
        if (Exit.isFailure(observed)) {
          return yield* Cause.fail(original).pipe(Cause.combine(observed.cause), Effect.failCause);
        }
        if (Option.isNone(observed.value)) return "Absent" as const;
        if (observed.value.value.metadata.uid !== object.uid) return "Replaced" as const;
        return yield* original;
      }),
    ),
  );
});

/** Wait for the installed UID, not for a replacement with the same name. */
export const observeDeletion = (
  transport: ClusterTransport,
  ref: KubernetesObjectRef & { uid: string },
) =>
  observeNamedObject(transport, ref).pipe(
    Effect.repeat({
      while: (item) => Option.isSome(item) && item.value.metadata.uid === ref.uid,
      schedule: Schedule.spaced("500 millis"),
    }),
  );

/** Bound deletion observation as one concurrent batch; report known replacements. */
export const waitForDeletes = (
  transport: ClusterTransport,
  refs: readonly (KubernetesObjectRef & { uid: string })[],
) =>
  Effect.forEach(
    refs,
    (ref) =>
      observeDeletion(transport, ref).pipe(
        Effect.map((item) => (Option.isSome(item) ? ref : undefined)),
      ),
    { concurrency: 8 },
  ).pipe(
    Effect.map((replacements) => replacements.filter((ref) => ref !== undefined)),
    Effect.timeoutOrElse({
      duration: "5 minutes",
      orElse: () =>
        Effect.fail(
          new KubernetesClientOperationFailed({
            message: "Timed out waiting for the installed Kubernetes objects to disappear",
          }),
        ),
    }),
  );

/** State without a recorded UID cannot authorize a delete of a live object. */
export const installedObject = Effect.fn(function* (
  transport: ClusterTransport,
  ref: KubernetesObjectRef,
) {
  if (ref.uid) return { ...ref, uid: ref.uid };
  const live = yield* observeNamedObject(transport, ref);
  if (Option.isNone(live)) return undefined;
  return yield* new KubernetesClientOperationFailed({
    message: `No installed UID for ${kubernetesObjectKey(ref)}; verify ownership and reconcile the chart before removing it`,
  });
});

/** Reconcile a guarded, historically owned name without taking over a different UID. */
const reconcileOwnedObject = Effect.fn(function* (
  transport: ClusterTransport,
  object: KubernetesObjectDefinition,
  uid: string,
  redactions: readonly string[] | undefined,
) {
  const ref = toKubernetesObjectRef(object);
  const current = yield* observeNamedObject(transport, ref);
  if (Option.isNone(current)) {
    // No apply-as-create here: an actor can win the name between GET and the
    // write. A named POST is create-only and must never be replayed.
    return { response: yield* createNamedObject(transport, object), expectedUid: undefined };
  }
  if (current.value.metadata.uid !== uid || current.value.metadata.deletionTimestamp) {
    return yield* new KubernetesClientOperationFailed({
      message: `Managed Kubernetes object ${kubernetesObjectKey(ref)} was replaced or is terminating; refusing to reconcile it`,
    });
  }
  const metadata = { ...object.metadata, uid };
  const response = yield* applyObject({
    transport,
    object: { ...object, metadata },
    redactions,
    omitErrorBody: true,
  });
  return { response, expectedUid: uid };
});

export const reconcileObjects = Effect.fn(function* ({
  transport,
  previousObjects,
  desiredObjects,
  redactions,
  recordUids,
}: {
  transport: ClusterTransport;
  previousObjects: ReadonlyArray<KubernetesObjectRef>;
  desiredObjects: ReadonlyArray<KubernetesObjectDefinition>;
  recordUids?: boolean;
  redactions?: readonly string[];
}) {
  const desiredRefs = desiredObjects.map(toKubernetesObjectRef);
  const key = recordUids ? kubernetesPhysicalObjectKey : kubernetesObjectKey;
  const desiredKeys = new Set(desiredRefs.map(key));
  const previousByIdentity = new Map(previousObjects.map((ref) => [key(ref), ref]));

  const removedObjects = previousObjects.filter((object) => !desiredKeys.has(key(object)));

  const retainedNamespaces = new Set<string>();
  const pendingChildren = new Map<string, (KubernetesObjectRef & { uid: string })[]>(
    removedObjects.filter(isNamespace).map((ref) => [ref.name, []]),
  );
  for (const object of sortRefsForDelete(removedObjects)) {
    if (!recordUids && !object.uid) {
      yield* deleteObject({ transport, object });
      continue;
    }
    if (isNamespace(object)) {
      if (retainedNamespaces.has(object.name)) continue;
      const children = pendingChildren.get(object.name) ?? [];
      if (children.length && (yield* waitForDeletes(transport, children)).length) continue;
    }
    const installed = yield* installedObject(transport, object);
    if (installed) {
      const outcome = yield* deleteObservedObject(transport, installed);
      if (!object.namespace) continue;
      if (outcome === "Replaced") retainedNamespaces.add(object.namespace);
      if (outcome === "Deleted") pendingChildren.get(object.namespace)?.push(installed);
    }
  }

  const baselines = new Map<string, { baselineHash: string; driftMask: unknown; uid?: string }>();
  for (const chunk of chunkByApplyRank(desiredObjects)) {
    const applied = yield* Effect.forEach(
      chunk,
      (object) =>
        Effect.gen(function* () {
          const ref = toKubernetesObjectRef(object);
          const priorUid = recordUids ? previousByIdentity.get(key(ref))?.uid : undefined;
          const { response, expectedUid } =
            priorUid === undefined
              ? {
                  response: yield* applyObject({
                    transport,
                    object,
                    redactions,
                    omitErrorBody: recordUids || !!redactions?.length,
                  }),
                  expectedUid: undefined,
                }
              : yield* reconcileOwnedObject(transport, object, priorUid, redactions);
          const witnessed = isPlainObject(response) ? response : undefined;
          const observed = recordUids
            ? yield* Effect.fromResult(decodeNamedObject(response, ref))
            : undefined;
          if (expectedUid !== undefined && observed?.metadata.uid !== expectedUid) {
            return yield* new KubernetesInvalidResponse({
              message: `Kubernetes returned a different UID while applying ${kubernetesObjectKey(ref)}`,
            });
          }
          return [
            kubernetesObjectKey(ref),
            {
              ...(observed ? { uid: observed.metadata.uid } : {}),
              driftMask: driftMask(object, witnessed),
              baselineHash: yield* hashDriftSelection(object, witnessed ?? object),
            },
          ] as const;
        }),
      { concurrency: recordUids ? 8 : "unbounded" },
    );
    for (const [key, baseline] of applied) baselines.set(key, baseline);
  }

  return desiredRefs.map((ref) => ({
    ...ref,
    ...baselines.get(kubernetesObjectKey(ref)),
  }));
});

export const deleteObjects = Effect.fn(function* ({
  transport,
  objects,
}: {
  transport: ClusterTransport;
  objects: ReadonlyArray<KubernetesObjectRef>;
}) {
  for (const object of sortRefsForDelete(objects)) {
    yield* deleteObject({
      transport,
      object,
    });
  }
});
