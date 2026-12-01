import * as Binding from "alchemy/Binding";
import type { Input } from "alchemy/Input";
import type { ResourceLike } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as rolldown from "rolldown";
import type { AccessGrant } from "./AccessBindings.ts";

/**
 * How a Yandex Cloud binding reaches Yandex Cloud from its host:
 *
 * - the host runs as a Yandex Cloud service account (a Cloud Function):
 *   each role is assigned to that account on the one resource the binding
 *   names, and calls use the IAM token Cloud Functions hands the function;
 * - no host (a script or deploy-time Action): nothing is bound and calls use
 *   the deployer's credentials.
 *
 * Hosts on other clouds (a Cloudflare Worker, a Lambda) are not supported
 * yet: they would need a service account key in their env, since Yandex
 * Cloud IAM can't trust another cloud's workload tokens.
 *
 * Import it as a namespace. A binding resolves its operations with
 * {@link withCredentials} and gets its `bind` from {@link Bind} when its
 * layer is built, then binds behind its own `__ALCHEMY_RUNTIME__` guard:
 *
 * ```ts
 * Effect.gen(function* () {
 *   const putObject = yield* YandexBindings.withCredentials(objectStorage(S3.putObject));
 *   // `objectStorage` runs an S3 operation against Object Storage.
 *   const bind = yield* YandexBindings.Bind;
 *   return Effect.fn(function* (bucket: Bucket) {
 *     if (!globalThis.__ALCHEMY_RUNTIME__) {
 *       yield* bind`YandexCloud.Storage.BucketUploader(${bucket})`({
 *         accessBindings: [
 *           { roleId: "storage.uploader", resource: { type: "storage.bucket", id: bucket.bucketName } },
 *         ],
 *       });
 *     }
 *     return { putObject: (request) => putObject({ ...request, Bucket: … }) };
 *   });
 * })
 * ```
 */

/** What a binding attaches to its host. */
export interface HostBinding {
  /**
   * The roles the binding needs, each on its own resource. They are
   * assigned to the host's service account.
   */
  readonly accessBindings?: Input<AccessGrant>[];
  /** Env vars the binding reads at runtime. */
  readonly env?: Record<string, unknown>;
}

/** The host identity a Yandex Cloud host bundle is built for. */
export const SERVICE_ACCOUNT_HOST_IDENTITY = "YandexCloud.IAM.ServiceAccount";

/**
 * Build options for a bundle that runs as a Yandex Cloud service account
 * (Cloud Functions): defines `__ALCHEMY_HOST_IDENTITY__` so a binding knows
 * its calls carry the function's own IAM token.
 */
export const serviceAccountHostBundle = (input: rolldown.InputOptions): rolldown.InputOptions => ({
  ...input,
  transform: {
    ...input.transform,
    define: {
      ...input.transform?.define,
      "globalThis.__ALCHEMY_HOST_IDENTITY__": JSON.stringify(SERVICE_ACCOUNT_HOST_IDENTITY),
    },
  },
});

/**
 * Whether a host runs its code as a Yandex Cloud service account.
 * Deploy-time only: it reads the host's type.
 */
export const runsAsServiceAccount = (host: ResourceLike): boolean =>
  host.Type === "YandexCloud.Functions.Function";

/** A binding was bound to a host that can't reach Yandex Cloud yet. */
export class UnsupportedBindingHost extends Data.TaggedError("YandexCloud.UnsupportedBindingHost")<{
  readonly message: string;
}> {}

/** Label a grant `Allow(<host>, <label>)`, as `host.bind` records it. */
const allow = (label: TemplateStringsArray): TemplateStringsArray => {
  const strings = ["Allow(", `, ${label[0]}`, ...label.slice(1)];
  strings[strings.length - 1] += ")";
  return Object.assign(strings, { raw: strings }) as unknown as TemplateStringsArray;
};

type BindTarget = {
  bind: (...args: unknown[]) => (data: unknown) => Effect.Effect<void>;
};

/** The signature {@link Bind} yields. */
export type BindHost = (
  label: TemplateStringsArray,
  ...args: unknown[]
) => (data: HostBinding) => Effect.Effect<void>;

/**
 * The `bind` for a binding's layer: yield it while the layer is built, then
 * call it from the returned function, behind a literal
 * `if (!globalThis.__ALCHEMY_RUNTIME__)` so the bundler drops it. It
 * attaches the binding to its host labelled `Allow(<host>, <label>)`; the
 * host's provider assigns the roles to its service account.
 */
export const Bind: Effect.Effect<BindHost> = Effect.gen(function* () {
  // Bindings only bind at deploy.
  if (globalThis.__ALCHEMY_RUNTIME__) return () => () => Effect.void;
  return (label: TemplateStringsArray, ...args: unknown[]) =>
    Effect.fn(function* (data: HostBinding) {
      const host = yield* Binding.Host;
      if (host === undefined) return;
      if (runsAsServiceAccount(host)) {
        return yield* (host as unknown as BindTarget).bind(allow(label), host, ...args)(data);
      }
      return yield* Effect.die(
        new UnsupportedBindingHost({
          message: `Yandex Cloud bindings run in Yandex Cloud Functions; ${host.Type} ${host.LogicalId} is not supported yet.`,
        }),
      );
    });
});

/**
 * Resolve an operation with the host's Yandex Cloud credentials, once when
 * the binding's layer is built: the function's own IAM token in a Cloud
 * Function, the deployer's credentials otherwise. The services the
 * operation needs are captured then, so the returned callable needs none.
 */
export const withCredentials = <I, A, E, R>(operation: (input: I) => Effect.Effect<A, E, R>) =>
  Effect.map(
    Effect.context<R>(),
    (context) =>
      (input: I): Effect.Effect<A, E> =>
        operation(input).pipe(Effect.provideContext(context)),
  );
