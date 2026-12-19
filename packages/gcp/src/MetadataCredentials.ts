import { ConfigError } from "@distilled.cloud/core/errors";
import { Credentials, type Config as CredentialsConfig } from "@distilled.cloud/gcp/Credentials";
import { cacheUntilExpiry } from "alchemy/Auth/CredentialsCache";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";

/**
 * Credentials sourced from the GCE / Cloud Run metadata server — the
 * runtime identity of a deployed Cloud Run Service, Job, or WorkerPool.
 *
 * Kept dependency-light: the generated container bootstraps import this
 * module, so it must not pull in the deploy-time AuthProvider machinery.
 */

/** A resolved token plus the wall-clock time it stops being valid. */
export interface ExpiringCredentials {
  readonly config: CredentialsConfig;
  /** Epoch millis; `undefined` never expires (e.g. a static env token). */
  readonly expiresAt: number | undefined;
}

/**
 * Expiry-aware cache over a credential resolver: callers reuse the cached
 * token until it nears expiry, and concurrent callers share one refresh.
 */
export const cacheCredentials = <E>(resolve: Effect.Effect<ExpiringCredentials, E>) =>
  cacheUntilExpiry(resolve, (resolved) => resolved.expiresAt).pipe(
    Effect.map((cached) => Effect.map(cached, (resolved) => resolved.config)),
  );

/**
 * Host of the metadata server. `GCE_METADATA_HOST` overrides it, as in
 * Google's own client libraries (an emulator, a sidecar proxy).
 */
const metadataRoot = Config.String("GCE_METADATA_HOST").pipe(
  Config.withDefault("metadata.google.internal"),
  Config.map((host) => `http://${host}/computeMetadata/v1`),
);

const metadataGet = (http: HttpClient.HttpClient, path: string) =>
  Effect.gen(function* () {
    const root = yield* metadataRoot.pipe(
      Effect.mapError((cause) =>
        ConfigError.make({ message: `Invalid GCE_METADATA_HOST: ${cause.message}` }),
      ),
    );
    const response = yield* http
      .execute(
        HttpClientRequest.get(`${root}${path}`).pipe(
          HttpClientRequest.setHeader("Metadata-Flavor", "Google"),
        ),
      )
      .pipe(
        Effect.mapError((cause) =>
          ConfigError.make({
            message: `GCE metadata ${path} is unreachable: ${String(cause)}`,
          }),
        ),
      );
    if (response.status !== 200) {
      return yield* ConfigError.make({
        message: `GCE metadata ${path} returned HTTP ${response.status}`,
      });
    }
    return response;
  });

/** Mint an access token for the instance's attached service account. */
export const fetchMetadataToken = (http: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const response = yield* metadataGet(http, "/instance/service-accounts/default/token");
    const body = yield* response.json.pipe(
      Effect.mapError(() =>
        ConfigError.make({
          message: "GCE metadata token endpoint returned invalid JSON",
        }),
      ),
    );
    const record =
      typeof body === "object" && body !== null
        ? (body as { access_token?: unknown; expires_in?: unknown })
        : {};
    if (typeof record.access_token !== "string") {
      return yield* ConfigError.make({
        message: "GCE metadata token endpoint returned no access_token",
      });
    }
    const expiresIn = typeof record.expires_in === "number" ? record.expires_in : 300;
    const now = yield* Clock.currentTimeMillis;
    return {
      accessToken: Redacted.make(record.access_token),
      expiresAt: now + expiresIn * 1000,
    };
  });

/** Project id of the instance, from the metadata server. */
export const fetchMetadataProject = (http: HttpClient.HttpClient) =>
  metadataGet(http, "/project/project-id").pipe(
    Effect.flatMap((response) => response.text),
    Effect.map((text) => text.trim()),
    Effect.mapError(() =>
      ConfigError.make({
        message: "GCE metadata project-id endpoint returned no project",
      }),
    ),
  );

/**
 * Region of the instance (`projects/{n}/regions/{region}` on Cloud Run and
 * Cloud Functions), from the metadata server.
 */
export const fetchMetadataRegion = (http: HttpClient.HttpClient) =>
  metadataGet(http, "/instance/region").pipe(
    Effect.flatMap((response) => response.text),
    Effect.map((text) => text.trim().split("/").pop() || undefined),
    Effect.orElseSucceed(() => undefined),
  );

/**
 * `Credentials` for code running on Cloud Run (or any GCE-backed runtime):
 * the attached service account's token from the metadata server, cached
 * until shortly before expiry. The project comes from
 * `GOOGLE_CLOUD_PROJECT` when set, else from the metadata server once.
 *
 * Provided to `GCP.providers()` / `GCP.state()`, it deploys keylessly with
 * the Workload Identity of a GKE pod, a GCE VM or a Cloud Run job.
 * `GCE_METADATA_HOST` overrides the metadata server's host.
 */
export const fromMetadataServer = (): Layer.Layer<Credentials, never, HttpClient.HttpClient> =>
  Layer.effect(
    Credentials,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      // Read config through the provider this layer is built with, not the
      // one ambient where a token is first needed (#1842).
      const configProvider = yield* ConfigProvider.ConfigProvider;
      const projectCache = yield* Ref.make<string | undefined>(undefined);
      const project = Effect.gen(function* () {
        const cached = yield* Ref.get(projectCache);
        if (cached !== undefined) return cached;
        const fromEnv = yield* Config.option(Config.String("GOOGLE_CLOUD_PROJECT"));
        const resolved = Option.isSome(fromEnv) ? fromEnv.value : yield* fetchMetadataProject(http);
        yield* Ref.set(projectCache, resolved);
        return resolved;
      });
      // The runtime's default region is the region it runs in.
      const regionCache = yield* Ref.make<string | undefined>(undefined);
      const region = Effect.gen(function* () {
        const cached = yield* Ref.get(regionCache);
        if (cached !== undefined) return cached;
        const resolved = yield* fetchMetadataRegion(http);
        if (resolved !== undefined) yield* Ref.set(regionCache, resolved);
        return resolved;
      });
      const cached = yield* cacheCredentials(
        Effect.gen(function* () {
          const token = yield* fetchMetadataToken(http);
          return {
            config: {
              accessToken: token.accessToken,
              project: yield* project,
              region: yield* region,
            },
            expiresAt: token.expiresAt,
          };
        }),
      );
      // Distilled `Credentials` is `Effect<Config>` (error `never`): a
      // runtime without a metadata server cannot call GCP at all.
      return cached.pipe(
        Effect.orDie,
        Effect.provideService(ConfigProvider.ConfigProvider, configProvider),
      );
    }),
  );
