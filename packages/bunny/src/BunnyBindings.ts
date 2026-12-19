import {
  check,
  checkStorage,
  Credentials,
  DEFAULT_BASE_URLS,
  StorageCredentials,
} from "@distilled.cloud/bunny/Credentials";
import * as Binding from "alchemy/Binding";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import { ApiKey, type ApiKeyPermission, type ApiKeyResourceType } from "./Account/ApiKey.ts";

/**
 * How a bunny.net binding reaches bunny.net from its host.
 *
 * bunny.net has no federated path, so every host gets a key:
 *
 * - an account-API binding (purge a pull zone, list videos) adds its
 *   permissions, limited to the bound resource, to one scoped API key per
 *   host (`Bunny.Account.ApiKey`), and the key is bound into the host's env
 *   as a secret;
 * - an Edge Storage binding binds the zone's own password (the read-only one
 *   for a read binding) into the host's env as a secret: the storage API
 *   refuses the account key and scoped keys;
 * - no host (a script or deploy-time Action): nothing is bound and calls use
 *   the deployer's credentials, or the zone's attributes for storage.
 *
 * Why no federation (checked 2026-12-19): the API reference
 * (https://bunny.net/docs/reference/bunnynet-api-overview) accepts one
 * credential, a key in the `AccessKey` header: the account key, a scoped key,
 * a storage zone password or a video library key. There is no OIDC provider
 * to register, no token exchange, no roles and no service accounts to trust
 * another platform's tokens. bunny.net's own compute (Edge Scripts, Magic
 * Containers) gets no platform-signed identity token either: their docs tell
 * a script to read keys from its environment variables and secrets. So a
 * bunny Edge Script is bound the same way as a Cloudflare Worker or a Lambda.
 *
 * Every host is reached through core's `RuntimeContext` (`set` at deploy,
 * `get` at runtime), never through a host's own `bind`.
 *
 * Import it as a namespace. A binding resolves its operations with
 * {@link withCredentials} and gets its `bind` from {@link Bind} when its layer
 * is built, then binds behind its own `__ALCHEMY_RUNTIME__` guard:
 *
 * ```ts
 * Effect.gen(function* () {
 *   const purge = yield* BunnyBindings.withCredentials(core.purgePullZone);
 *   const bind = yield* BunnyBindings.Bind;
 *   return Effect.fn(function* (zone: PullZone) {
 *     if (!globalThis.__ALCHEMY_RUNTIME__) {
 *       yield* bind`Bunny.CDN.PurgePullZone(${zone})`({
 *         permissions: ["PullZone.Purge"],
 *         resources: { pullzone: [zone.pullZoneId] },
 *       });
 *     }
 *     const id = yield* zone.pullZoneId;
 *     return () => Effect.flatMap(id, (id) => purge({ id }));
 *   });
 * })
 * ```
 */

/** What a bunny.net binding attaches to its host. */
export interface HostBinding {
  /**
   * Account-API permissions the binding needs, e.g. `PullZone.Purge`. They
   * are added to the host's scoped API key.
   */
  readonly permissions?: ApiKeyPermission[];
  /**
   * The resources those permissions are limited to, by resource type. Always
   * name the bound resource: a type left out gets every resource of it.
   */
  readonly resources?: Partial<Record<ApiKeyResourceType, Array<Input<string | number>>>>;
  /** Env vars the binding reads at runtime. A `Redacted` value deploys as a secret. */
  readonly env?: Record<string, unknown>;
}

/** Env var holding the scoped API key {@link Bind} creates for a host. */
const KEY_ENV = "ALCHEMY_BUNNY_API_KEY";

/** Label a grant `Allow(<host>, <label>)`, as the key's binding records it. */
const allow = (label: TemplateStringsArray): TemplateStringsArray => {
  const strings = ["Allow(", `, ${label[0]}`, ...label.slice(1)];
  strings[strings.length - 1] += ")";
  return Object.assign(strings, { raw: strings });
};

/** The signature {@link Bind} yields. */
export type BindHost = (
  label: TemplateStringsArray,
  ...args: unknown[]
) => (data: HostBinding) => Effect.Effect<void>;

/**
 * The `bind` for a binding's layer: yield it while the layer is built, then
 * call it from the returned function, behind a literal
 * `if (!globalThis.__ALCHEMY_RUNTIME__)` so the bundler drops it.
 *
 * `permissions` go on one scoped API key per host, labelled
 * `Allow(<host>, <label>)`, and the key is bound into the host's env. `env`
 * is set on the host as it is. With no host it does nothing.
 *
 * bunny.net can't change a key, so a host's first binding, and every binding
 * added or removed later, issues a new key and redeploys the host with it.
 */
export const Bind: Effect.Effect<BindHost> = Effect.gen(function* () {
  // Bindings only bind at deploy, so a host bundle captures nothing here
  // and drops the key resource.
  if (globalThis.__ALCHEMY_RUNTIME__) return () => () => Effect.void;
  const ScopedKey = yield* ApiKey;

  return (label: TemplateStringsArray, ...args: unknown[]) =>
    Effect.fn(function* (data: HostBinding) {
      const host = yield* Binding.Host;
      const runtime = yield* CurrentRuntimeContext;
      if (host === undefined || runtime === undefined) return;

      if (data.permissions !== undefined && data.permissions.length > 0) {
        // One key serves every binding of the host: a second declaration of
        // the same id resolves to the first.
        const key = yield* ScopedKey(`${host.LogicalId}BunnyKey`, {
          description: `Alchemy: bunny.net access for ${host.LogicalId}`,
        });
        yield* key.bind(
          allow(label),
          host,
          ...args,
        )({ permissions: data.permissions, resources: data.resources });
        yield* runtime.set(KEY_ENV, key.key);
      }
      for (const [name, value] of Object.entries(data.env ?? {})) {
        yield* runtime.set(name, Output.isOutput(value) ? value : Output.literal(value));
      }
    });
});

/** The ambient HTTP client, or `fetch` on a host that provides none. */
const httpClient = Effect.map(Effect.serviceOption(HttpClient.HttpClient), (ambient) =>
  Option.isSome(ambient)
    ? Layer.succeed(HttpClient.HttpClient, ambient.value)
    : FetchHttpClient.layer,
);

/**
 * Resolve a distilled account-API operation with the host's credentials,
 * once when the binding's layer is built: with the scoped key {@link Bind}
 * created for this host if there is one, as-is otherwise (the deployer).
 */
export const withCredentials: <Op>(operation: Effect.Effect<Op, never, any>) => Effect.Effect<Op> =
  Effect.fn(function* <Op>(operation: Effect.Effect<Op, never, any>) {
    const runtime = yield* CurrentRuntimeContext;
    const apiKey =
      globalThis.__ALCHEMY_RUNTIME__ && runtime !== undefined
        ? yield* runtime.get<Redacted.Redacted<string>>(KEY_ENV)
        : undefined;
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- any distilled operation: its requirements are the deployer's credentials and HTTP client, provided where the binding layer is built
    if (apiKey === undefined) return yield* operation as Effect.Effect<Op>;
    // The default origins are origins: the check cannot fail.
    const checked = yield* Effect.orDie(check({ apiKey, baseUrls: DEFAULT_BASE_URLS }));
    const http = yield* httpClient;
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- any distilled operation: the layer below provides the two services it requires
    return yield* (operation as Effect.Effect<Op>).pipe(
      Effect.provide(Layer.mergeAll(Layer.succeed(Credentials, Effect.succeed(checked)), http)),
    );
  });

/**
 * How a storage binding reads back the zone it bound: each is read on the
 * first call and kept for the life of the instance.
 */
export interface StorageZoneAccess {
  /** Name of the storage zone, which every storage call is addressed to. */
  readonly name: Effect.Effect<string>;
  /** Code of the zone's main region, which picks the storage host. */
  readonly region: Effect.Effect<string>;
  /** The zone's password, or its read-only password for a read binding. */
  readonly password: Effect.Effect<Redacted.Redacted<string>>;
}

/** A distilled `storage` operation, called directly. */
type StorageOperation<I, A, E> = (
  input: I,
) => Effect.Effect<A, E, StorageCredentials | HttpClient.HttpClient>;

/**
 * Resolve a distilled `storage` operation once when the binding's layer is
 * built. The result takes the bound zone and the operation's input without
 * `storageZoneName` and `region`: those, and a `StorageCredentials` layer
 * from the zone's password, come from the zone.
 *
 * ```ts
 * const list = yield* BunnyBindings.withStorageCredentials(storage.listFiles);
 * // per bound zone
 * const files = yield* list(access, { path: "images/" });
 * ```
 */
export const withStorageCredentials: <I extends { storageZoneName: string }, A, E>(
  operation: StorageOperation<I, A, E>,
) => Effect.Effect<
  (zone: StorageZoneAccess, input: Omit<I, "storageZoneName" | "region">) => Effect.Effect<A, E>
> = Effect.fn(function* <I extends { storageZoneName: string }, A, E>(
  operation: StorageOperation<I, A, E>,
) {
  const http = yield* httpClient;
  return (zone: StorageZoneAccess, input: Omit<I, "storageZoneName" | "region">) =>
    Effect.gen(function* () {
      const storageZoneName = yield* zone.name;
      const region = yield* zone.region;
      const password = yield* zone.password;
      // A zone's region code is a host label: the check cannot fail.
      const checked = yield* Effect.orDie(checkStorage({ password, region }));
      // `input` is `I` without the two members the zone supplies.
      return yield* operation({ ...input, storageZoneName } as I).pipe(
        Effect.provide(
          Layer.mergeAll(Layer.succeed(StorageCredentials, Effect.succeed(checked)), http),
        ),
      );
    });
});

/**
 * Credentials for the distilled `stream` operations of one video library,
 * resolved once when the binding's layer is built. The result takes the
 * library's API key (its read-only key for a read binding), read on the
 * first call, and gives the layer a call is provided with: the stream API
 * takes a library's own key as the `AccessKey`, so the host needs no
 * account-scoped key.
 *
 * ```ts
 * const credentials = yield* BunnyBindings.libraryCredentials;
 * // per bound library
 * const video = yield* stream.getVideo({ libraryId, videoId }).pipe(
 *   Effect.provide(credentials(apiKey)),
 * );
 * ```
 */
export const libraryCredentials: Effect.Effect<
  (
    apiKey: Effect.Effect<Redacted.Redacted<string>>,
  ) => Layer.Layer<Credentials | HttpClient.HttpClient>
> = Effect.map(
  httpClient,
  (http) => (apiKey: Effect.Effect<Redacted.Redacted<string>>) =>
    Layer.mergeAll(
      Layer.succeed(
        Credentials,
        // The default origins are origins: the check cannot fail.
        Effect.flatMap(apiKey, (apiKey) =>
          Effect.orDie(check({ apiKey, baseUrls: DEFAULT_BASE_URLS })),
        ),
      ),
      http,
    ),
);
