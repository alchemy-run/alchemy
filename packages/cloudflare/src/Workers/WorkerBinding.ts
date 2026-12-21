import type * as workers from "@distilled.cloud/cloudflare/workers";
import { Debug as DistilledDebug } from "@distilled.cloud/core/telemetry";
import type * as Output from "alchemy/Output";
import type { Rpc } from "alchemy/Rpc";
import { isYieldableEffectLike } from "alchemy/Util/effect";
import { reveal, revealDeep } from "alchemy/Util/Redaction";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Json } from "effect/Schema";
import type { Gateway as AiGateway } from "../AI/Gateway.ts";
import type { SearchInstance } from "../AI/SearchInstance.ts";
import type { SearchNamespace } from "../AI/SearchNamespace.ts";
import { Dataset } from "../AnalyticsEngine/Dataset.ts";
import type { Namespace as ArtifactsNamespace } from "../Artifacts/Namespace.ts";
import type { Container } from "../Containers/Container.ts";
import type { Database as D1Database } from "../D1/Database.ts";
import { SendEmail } from "../Email/SendEmail.ts";
import type { App as FlagshipApp } from "../Flagship/App.ts";
import type { Connection as Hyperdrive } from "../Hyperdrive/Connection.ts";
import type { ImagesBinding } from "../Images/ImagesBinding.ts";
import type { Stream as K2Stream } from "../K2/Stream.ts";
import type { InstantNamespace } from "../KV/InstantNamespace.ts";
import type { Namespace } from "../KV/Namespace.ts";
import type { MtlsCertificate } from "../MtlsCertificate/MtlsCertificate.ts";
import type { LegacyPipeline } from "../Pipelines/LegacyPipeline.ts";
import type { Stream as PipelinesStream } from "../Pipelines/Stream.ts";
import type { Queue } from "../Queues/Queue.ts";
import type { Bucket } from "../R2/Bucket.ts";
import type { S3Credentials } from "../R2/S3Credentials.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import type { MediaBinding } from "../Stream/MediaBinding.ts";
import type { StreamBinding } from "../Stream/StreamBinding.ts";
import type { Index as VectorizeIndex } from "../Vectorize/VectorizeIndex.ts";
import type { VpcService } from "../VpcService/VpcService.ts";
import type { DispatchNamespace } from "../WorkersForPlatforms/DispatchNamespace.ts";
import type { AnyDispatchBinding } from "../WorkersForPlatforms/Get.ts";
import type { WorkflowLike, WorkflowLookup } from "../Workflows/Workflow.ts";
import type { AIBinding } from "./AIBinding.ts";
import type { Assets } from "./Assets.ts";
import type { AnyBindingEffect } from "./Binding.ts";
import type { BrowserBinding } from "./BrowserBinding.ts";
import cloudflare_workers from "./cloudflare_workers.ts";
import type { DurableObjectLike } from "./DurableObject.ts";
import type { FederatedCredentialBinding } from "./FederatedCredential.ts";
import { declareServiceBinding } from "./internal/ServiceBinding.ts";
import type { RateLimitBinding } from "./RateLimitBinding.ts";
import { makeRpcStub } from "./Rpc.ts";
import type { SecretKeyBinding } from "./SecretKeyBinding.ts";
import type { VersionMetadataBinding } from "./VersionMetadataBinding.ts";
import type { URLEffect } from "./Worker.ts";
import { Worker, WorkerEnvironment } from "./Worker.ts";
import type { WorkerEntrypointBinding, WorkerEntrypointOptions } from "./WorkerEntrypoint.ts";
import type { WorkerLoader } from "./WorkerLoader.ts";
import { isEventHandlerMethod, type RpcMethods } from "./WorkerRuntime.ts";

type DistilledWorkerBinding = workers.PutScriptBinding;

/**
 * The `durable_object_namespace` metadata binding extended with alchemy-only
 * transfer metadata. `transferredFrom` names the Worker(s) — by logical id in
 * this stack + stage, or by physical script name — that previously hosted the
 * class, so the provider can drive Cloudflare's data-preserving
 * `transferred_classes` migration. It is stripped from the binding before the
 * script upload — Cloudflare never sees it.
 */
export type DurableObjectNamespaceWorkerBinding = Extract<
  DistilledWorkerBinding,
  { type: "durable_object_namespace" }
> & {
  transferredFrom?: string | string[];
  /**
   * The class this one was called before on the same Worker, for a
   * data-preserving `renamed_classes` migration; alchemy-only, never uploaded.
   */
  renamedFrom?: string;
  /** The class's declared storage backend; alchemy-only, never uploaded. */
  storage?: "sqlite" | "legacy-kv";
  /**
   * For a cross-script binding, the namespace id the host Worker has for
   * this class. Orders this Worker's deploy after a host that adds the
   * class; alchemy-only, never uploaded.
   */
  hostNamespace?: string;
};

/**
 * Alchemy-only binding: the host Worker's own public URL (`Worker.URL`). The
 * provider resolves the URL the Worker will be served at (first custom domain,
 * else its `workers.dev` URL) and lowers this into a `plain_text` binding
 * before the script upload — Cloudflare never sees this type.
 */
export interface SelfUrlWorkerBinding {
  type: "self_url";
  name: string;
}

/**
 * Alchemy-only binding: a service binding that points at the host Worker
 * ITSELF (`Worker.Self`). The provider lowers this into a
 * `service` binding targeting the Worker's own physical name just before
 * the script upload — Cloudflare never sees this type. In local dev it
 * lowers to the runtime's in-process self service (bypassing the assets
 * middleware), matching production semantics.
 *
 * The canonical consumer is OpenNext's `WORKER_SELF_REFERENCE` (the ISR
 * revalidation queue re-fetches the worker through it).
 */
export interface SelfServiceWorkerBinding {
  type: "self_service";
  name: string;
  /** Named `WorkerEntrypoint` class to target; omitted → default export. */
  entrypoint?: string;
  /** `ctx.props` delivered to the entrypoint. */
  props?: Record<string, unknown>;
}

/**
 * Alchemy-only, dev-only binding: R2 S3 credentials for a locally-emulated
 * (`dev:`) bucket (`Cloudflare.R2.S3Credentials`). The local runtime lowers
 * it into a text binding holding the credentials JSON for the Worker's local
 * S3 endpoint (`{worker url}/cdn-cgi/local/r2/s3`) and serves the bucket on
 * that endpoint. Deployed Workers receive a `secret_text` binding instead —
 * Cloudflare never sees this type.
 */
export interface R2S3CredentialsWorkerBinding {
  type: "r2_s3_credentials";
  name: string;
  bucketName: string;
}

/**
 * The `queue` metadata binding extended with the alchemy-only `queueId`.
 * The local worker provider uses it to discriminate a locally-emulated
 * queue (`dev:` id → local broker) from an `Alchemy.remote()` queue in dev
 * (real id → remote-proxied producer). Stripped from the binding before
 * the script upload — Cloudflare never sees it.
 */
export type QueueWorkerBinding = Extract<DistilledWorkerBinding, { type: "queue" }> & {
  queueId?: string;
  /**
   * Alchemy-only (stripped before upload): dev-mode remote-producer shim
   * for an `Alchemy.remote()` queue. Cloudflare preview sessions reject
   * queue bindings, so a local worker produces to the live queue through
   * this deployed shim worker instead (see `Queues/QueueShim.ts`).
   */
  shim?: {
    /** The shim worker's workers.dev URL. */
    url: string | undefined;
    /** Bearer token the shim requires. */
    token: Redacted.Redacted<string>;
  };
};

/**
 * The `k2` metadata binding: produce-only access to a K2 stream, by stream
 * id (`Cloudflare.K2.WriteStreamBinding`, or a `K2.Stream` in `env`).
 */
export type K2WorkerBinding = Extract<DistilledWorkerBinding, { type: "k2" }>;

/**
 * The `service` metadata binding extended with workerd's `ctx.props`.
 * `props` is what a `Cloudflare.WorkerEntrypoint(worker, { props })` env
 * entry lowers to; the local runtime delivers it to the target entrypoint.
 * The Cloudflare API's binding schema does not carry the field yet, so on
 * live uploads it is dropped at encode until the distilled `workers`
 * service adds it.
 */
export type ServiceWorkerBinding = Extract<DistilledWorkerBinding, { type: "service" }> & {
  props?: Record<string, unknown>;
};

type SecretKeyWireBinding = Extract<DistilledWorkerBinding, { type: "secret_key" }>;

/** Worker state retains the redaction marker; older state may contain plain material. */
type SecretKeyWorkerBinding = Omit<SecretKeyWireBinding, "keyBase64"> & {
  keyBase64?: string | Redacted.Redacted<string>;
};

/** Reveal key material only for a Cloudflare upload or workerd configuration. */
export const revealSecretKey = (binding: SecretKeyWorkerBinding): SecretKeyWireBinding => ({
  ...binding,
  keyBase64: reveal(binding.keyBase64),
  keyJwk: revealDeep(binding.keyJwk),
});

/**
 * The wire-shape binding union the Cloudflare API accepts — {@link WorkerBinding}
 * minus the alchemy-only members that must be lowered before upload.
 */
export type WireWorkerBinding =
  | Exclude<
      WorkerBinding,
      | SelfUrlWorkerBinding
      | SelfServiceWorkerBinding
      | R2S3CredentialsWorkerBinding
      | SecretTextWorkerBinding
      | SecretKeyWorkerBinding
    >
  | WireSecretTextWorkerBinding
  | SecretKeyWireBinding;

/** The `secret_text` binding as the Cloudflare API takes it: the value in plain text. */
export type WireSecretTextWorkerBinding = Extract<DistilledWorkerBinding, { type: "secret_text" }>;

/**
 * The `secret_text` metadata binding, with its value kept `Redacted`. Binding
 * data is persisted in the Worker's state record, and a `StateEncryption`
 * seals only `Redacted` values, so the secret stays `Redacted` until
 * {@link toUploadBindings} reveals it for the script upload.
 */
export type SecretTextWorkerBinding = Omit<WireSecretTextWorkerBinding, "text"> & {
  text: Redacted.Redacted<string>;
};

export type WorkerBinding =
  | Exclude<
      DistilledWorkerBinding,
      | { type: "durable_object_namespace" }
      | { type: "queue" }
      | { type: "service" }
      | { type: "secret_text" }
      | { type: "secret_key" }
    >
  | SecretTextWorkerBinding
  | SecretKeyWorkerBinding
  | DurableObjectNamespaceWorkerBinding
  | QueueWorkerBinding
  | ServiceWorkerBinding
  | SelfUrlWorkerBinding
  | SelfServiceWorkerBinding
  | R2S3CredentialsWorkerBinding;

/**
 * Prepare a Worker's binding data for a live upload: drop dev-only binding
 * sentinels ({@link R2S3CredentialsWorkerBinding}), which only Workers running
 * locally carry, and reveal `secret_text` and `secret_key` only on the wire.
 * Their binding data stays redacted in Worker state.
 */
export const toUploadBindings = (bindings: ReadonlyArray<WorkerBinding>): Array<UploadBinding> =>
  bindings.flatMap((binding): Array<UploadBinding> =>
    binding.type === "r2_s3_credentials"
      ? []
      : binding.type === "secret_text"
        ? [{ ...binding, text: reveal(binding.text) }]
        : binding.type === "secret_key"
          ? [revealSecretKey(binding)]
          : [binding],
  );

/**
 * The SDK's debug hooks can log upload metadata before serialization.
 * Its secret_key wire schema does not mark the key material sensitive.
 * Keep normal operation tracing but omit SDK debug hooks for these uploads.
 */
export const withoutSecretKeyUploadDebug =
  (bindings: ReadonlyArray<{ readonly type: string }> | undefined) =>
  <A, E, R>(upload: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    bindings?.some((binding) => binding.type === "secret_key")
      ? Effect.provideService(upload, DistilledDebug, undefined)
      : upload;

/** A Worker binding as {@link toUploadBindings} prepares it for a live upload. */
export type UploadBinding =
  | Exclude<
      WorkerBinding,
      R2S3CredentialsWorkerBinding | SecretTextWorkerBinding | SecretKeyWorkerBinding
    >
  | WireSecretTextWorkerBinding
  | SecretKeyWireBinding;

export type WorkerSettingsBinding = workers.BindingItemOutput;

export type WorkerBindingResource =
  // Config values
  | Json
  | Redacted.Redacted<Json>
  | Config.Config<Json>
  // Outputs that resolve to a plain env value (e.g. `Alchemy.makeRandom`,
  // `Output.literal`), classified by their resolved value at deploy time.
  // Whole-resource Outputs (`Output.of(bucket)`) cannot be excluded here:
  // `Input<T>` wraps this whole union in `Output<T>`, so any Output whose
  // A is structurally Json (most resource attribute shapes) is admitted
  // upstream regardless of this arm. `bindWorkerAsyncBindings` rejects
  // them at deploy time instead.
  | Output.Output<Json | Redacted.Redacted<Json>, unknown>
  // CF resources
  | Assets
  | Bucket
  | S3Credentials
  | D1Database
  | Namespace
  | InstantNamespace
  | Queue
  | AiGateway
  | AIBinding
  | SearchInstance
  | SearchNamespace
  | Dataset
  | SendEmail
  | ArtifactsNamespace
  | RateLimitBinding
  | FederatedCredentialBinding
  | SecretKeyBinding
  | BrowserBinding
  | FlagshipApp
  | ImagesBinding
  | StreamBinding
  | MediaBinding
  | PipelinesStream
  | LegacyPipeline
  | K2Stream
  | Hyperdrive
  | VectorizeIndex
  | Secret
  | Worker
  | WorkerEntrypointBinding<any>
  | WorkerLoader
  | VersionMetadataBinding
  // The Worker's own URL (`Worker.URL`).
  | URLEffect
  // A Worker-only binding lifted by `.pipe(Alchemy.remote())`.
  | AnyBindingEffect
  | DispatchNamespace
  | AnyDispatchBinding
  | DurableObjectLike<any>
  | WorkflowLike<any>
  | WorkflowLookup<any>
  | VpcService
  // An account-level mTLS certificate becomes an `mtls_certificate` binding.
  | MtlsCertificate
  // A Container bound directly in `env` declares a container-backed Durable
  // Object class (DO namespace binding + ContainerApplication in one).
  | Container.Decl.Any;

export type WorkerBindings = {
  [bindingName in string]: WorkerBindingResource;
};

/**
 * Whether `target` names the Worker being constructed. A Worker class only
 * carries its static `LogicalId` (one logical id is one resource within a
 * stack); a resolved resource carries its full `FQN`, so a `Worker.ref` to
 * the same logical id in another stack or stage is not the host.
 */
const isHostWorker = (target: unknown, host: Worker): boolean => {
  if (typeof target !== "function" && (typeof target !== "object" || target === null)) {
    return false;
  }
  if ("FQN" in target) return target.FQN === host.FQN;
  return "LogicalId" in target && target.LogicalId === host.LogicalId;
};

/**
 * Bind another Worker (or this Worker) from an Effect Worker's construction
 * and get a typed RPC client. Each method returns an Effect.
 *
 * Without options the client calls the target's default entrypoint and is
 * typed from the target's RPC shape. With `entrypoint` it calls the named
 * `WorkerEntrypoint` class the target exports; pass that entrypoint's
 * Effect-shaped interface as the type argument. Each entrypoint is its own
 * service binding (`env.<LogicalId>_<entrypoint>`), so one Worker can bind
 * several entrypoints of the same target.
 */
export interface BindWorker {
  <Shape, Req = never>(
    worker: (Worker & Rpc<Shape>) | Effect.Effect<Worker & Rpc<Shape>, never, Req>,
  ): Effect.Effect<RpcMethods<Shape>, never, Worker | Req>;
  <Shape, Req = never>(
    worker: Worker | Effect.Effect<Worker, never, Req>,
    options: WorkerEntrypointOptions & { readonly entrypoint: string },
  ): Effect.Effect<Shape, never, Worker | Req>;
}

/**
 * @internal Bind an entrypoint of `workerEff` and return an Effect of its
 * native stub: workerd's `ctx.exports` loopback when the Worker is the one
 * being constructed (callable with `{ props }`), its service binding otherwise.
 */
export const bindWorkerSource = Effect.fn(function* <Req = never>(
  workerEff: Worker | Effect.Effect<Worker, never, Req>,
  entrypoint: string,
  binding?: { name: string; props: Record<string, unknown> },
) {
  const self = yield* Worker;
  if (isHostWorker(workerEff, self)) {
    return cloudflare_workers.pipe(
      Effect.map(({ exports }) => {
        const loopback = (exports as Record<string, unknown>)[entrypoint];
        return binding === undefined
          ? loopback
          : (loopback as (options: { props: unknown }) => unknown)({ props: binding.props });
      }),
    );
  }
  const worker = isYieldableEffectLike(workerEff)
    ? yield* workerEff as Effect.Effect<Worker, never, Req>
    : workerEff;
  const name = yield* declareServiceBinding(
    self,
    worker,
    { entrypoint, props: binding?.props },
    binding?.name,
  );
  return WorkerEnvironment.pipe(Effect.map((env) => (env as Record<string, unknown>)[name]));
});

export const bindWorker: BindWorker = Effect.fn(function* <Shape, Req = never>(
  workerEff: Worker | Effect.Effect<Worker, never, Req>,
  options?: WorkerEntrypointOptions,
) {
  const self = yield* Worker;
  const entrypoint = options?.entrypoint;
  if (isHostWorker(workerEff, self)) {
    // A Worker binding itself. Yielding its own class here would wait on
    // its own construction, and a service binding naming its own script is
    // unnecessary: workerd's `ctx.exports.<name>` is a loopback to this
    // Worker's entrypoint, so nothing is deployed for the binding.
    return workerRpcStub<Shape>(
      entrypoint,
      cloudflare_workers.pipe(
        Effect.map(({ exports }) => {
          const loopback = (exports as Record<string, unknown>)[entrypoint ?? "default"];
          return options?.props === undefined || typeof loopback !== "function"
            ? loopback
            : (loopback as (options: { props: unknown }) => unknown)({ props: options.props });
        }),
      ),
    );
  }
  // Worker classes and regular Effects are both yieldable here.
  const worker = isYieldableEffectLike(workerEff)
    ? yield* workerEff as Effect.Effect<Worker, never, Req>
    : workerEff;
  const name = yield* declareServiceBinding(self, worker, options);

  // `bindWorker` runs at *init* phase (both at plantime and at runtime
  // cold-start). `WorkerEnvironment` only exists at exec phase on the
  // deployed worker, so we hand `makeRpcStub` an `Effect<stub>` that
  // resolves the binding lazily on each method call.
  const stubEff = WorkerEnvironment.pipe(
    Effect.map((env) => (env as Record<string, unknown>)[name]),
  );
  return workerRpcStub<Shape>(entrypoint, stubEff);
}) as BindWorker;

/**
 * A Worker's RPC stub. Bound without an `entrypoint`, its event handlers
 * (`scheduled`, `email`, `queue`, …) handle the Worker's events and are not
 * RPC methods, so they are hidden. With an `entrypoint`, the stub is typed by
 * the caller's interface and every method on it stays RPC.
 */
const workerRpcStub = <Shape>(entrypoint: string | undefined, stubSource: unknown) => {
  const stub = makeRpcStub<object>(stubSource);
  if (entrypoint !== undefined) return stub as Shape;
  return new Proxy(stub, {
    get: (target, prop) =>
      typeof prop === "string" && isEventHandlerMethod(prop)
        ? undefined
        : (target as Record<PropertyKey, unknown>)[prop],
  }) as RpcMethods<Shape>;
};
