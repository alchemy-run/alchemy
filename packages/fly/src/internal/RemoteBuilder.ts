import {
  DockerEnvironment,
  type Docker,
  type RegistryCredentials,
} from "@alchemy.run/docker/Docker";
import { Query } from "@distilled.cloud/core/query";
import { Fly } from "@distilled.cloud/fly-io/GraphQL";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

/**
 * Build images on Fly's remote builders, the way `fly deploy` does: Fly's
 * GraphQL API starts a Depot build for the App, Depot hands back a BuildKit
 * machine next to Fly's registry, and `docker buildx` drives it through the
 * `remote` driver. Only the build context leaves this machine; the base
 * image is pulled and the result pushed from the builder.
 */

const DEPOT_API = "https://api.depot.dev/depot.cli.v1.BuildService";
/**
 * Depot builders push `registry.fly.io` images through Fly's internal registry
 * mirror, which takes the same login (`authConfigs` in flyctl's imgsrc).
 */
const FLY_REGISTRY_MIRROR = "_api.internal:5000";
const HEALTH_INTERVAL = Duration.seconds(5);
/** Builders usually go active within ~15s; give up well before the deploy would. */
const MAX_PENDING_POLLS = 240;
/** How often, and how long, to wait for the builder's push to reach `registry.fly.io`. */
const UPSTREAM_POLL = Duration.seconds(2);
const MAX_UPSTREAM_POLLS = 24;
const UPSTREAM_TIMEOUT = Duration.seconds(60);
/** Pushes of one image before giving up on it reaching the registry. */
const MAX_PUSHES = 2;
/**
 * A remote build that prints nothing for this long is stuck: Depot sometimes
 * hands out a BuildKit machine that accepts the build and never progresses.
 */
const BUILD_STALL = Duration.minutes(2);
/** Remote build sessions for one image before giving up. */
const MAX_BUILDS = 3;

const REGISTRY_HTTP_TIMEOUT = Duration.seconds(15);

const OCI_MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

export class RemoteBuilderError extends Data.TaggedError("Fly.RemoteBuilderError")<{
  operation: string;
  message: string;
}> {}

const BuildKitConnection = Schema.Union([
  Schema.Struct({
    active: Schema.Struct({
      endpoint: Schema.String,
      serverName: Schema.String,
      cert: Schema.Struct({ cert: Schema.String, key: Schema.String }),
      caCert: Schema.Struct({ cert: Schema.String }),
    }),
  }),
  Schema.Struct({ pending: Schema.Struct({ waitMs: Schema.optional(Schema.Number) }) }),
]);

const depot = Effect.fn(function* <A>(
  method: string,
  token: Redacted.Redacted<string>,
  body: unknown,
  response: Schema.Codec<A, unknown>,
) {
  const client = yield* HttpClient.HttpClient;
  const fail = (message: string) => new RemoteBuilderError({ operation: method, message });
  const res = yield* client
    .execute(
      HttpClientRequest.post(`${DEPOT_API}/${method}`).pipe(
        HttpClientRequest.bearerToken(Redacted.value(token)),
        HttpClientRequest.bodyJsonUnsafe(body),
      ),
    )
    .pipe(Effect.mapError((cause) => fail(String(cause))));
  if (res.status < 200 || res.status >= 300) {
    const text = yield* res.text.pipe(Effect.orElseSucceed(() => ""));
    return yield* fail(`HTTP ${res.status}: ${text}`);
  }
  return yield* HttpClientResponse.schemaBodyJson(response)(res).pipe(
    Effect.mapError(() => fail("unexpected response body")),
  );
});

const basicAuth = ({ username, password }: RegistryCredentials) =>
  Base64.encode(`${username}:${Redacted.value(password)}`);

const registryAuthHeader = (registry: RegistryCredentials) => `Basic ${basicAuth(registry)}`;

export const formatCodeImageTag = (codeHash: string, internalNumericId?: number): string =>
  internalNumericId !== undefined ? `code-${codeHash}-${internalNumericId}` : `code-${codeHash}`;

export const matchesCodeImageTag = (
  tag: string,
  codeHash: string,
  internalNumericId?: number,
): boolean => {
  if (internalNumericId !== undefined) {
    return tag === formatCodeImageTag(codeHash, internalNumericId);
  }
  const base = formatCodeImageTag(codeHash);
  if (tag === base) return true;
  return tag.startsWith(`${base}-`) && /^\d+$/.test(tag.slice(base.length + 1));
};

const parseRegistryRef = (
  imageRef: string,
  server: string,
): { readonly repo: string; readonly tag: string } | undefined => {
  const prefix = `${server}/`;
  if (!imageRef.startsWith(prefix)) return undefined;
  const rest = imageRef.slice(prefix.length);
  if (rest.includes("@")) return undefined;
  const colon = rest.lastIndexOf(":");
  if (colon <= 0 || colon === rest.length - 1) return undefined;
  return { repo: rest.slice(0, colon), tag: rest.slice(colon + 1) };
};

// Direct HttpClient call to Fly's OCI Distribution Registry v2 endpoint
// (`registry.fly.io`, not part of Fly's Machines or GraphQL APIs).
export const remoteTagExists = (
  imageRef: string,
  registry: RegistryCredentials,
): Effect.Effect<boolean, RemoteBuilderError, HttpClient.HttpClient> => {
  const parsed = parseRegistryRef(imageRef, registry.server);
  if (parsed === undefined) return Effect.succeed(false);
  return Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(
        HttpClientRequest.head(
          `https://${registry.server}/v2/${parsed.repo}/manifests/${parsed.tag}`,
        ).pipe(
          HttpClientRequest.setHeader("Authorization", registryAuthHeader(registry)),
          HttpClientRequest.setHeader("Accept", OCI_MANIFEST_ACCEPT),
        ),
      )
      .pipe(Effect.timeout(REGISTRY_HTTP_TIMEOUT));
    if (response.status === 200) return true;
    if (response.status === 404) return false;
    if (response.status === 401 || response.status === 403) {
      return yield* new RemoteBuilderError({
        operation: "registry",
        message: `${registry.server} rejected credentials for ${imageRef} (HTTP ${response.status})`,
      });
    }
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      return false;
    }
    return yield* new RemoteBuilderError({
      operation: "registry",
      message: `unexpected HTTP ${response.status} checking ${imageRef} on ${registry.server}`,
    });
  }).pipe(Effect.catchTag(["HttpClientError", "TimeoutError"], () => Effect.succeed(false)));
};

const platformOf = (platform: string) =>
  /arm|aarch/.test(platform) ? "BUILDER_PLATFORM_ARM64" : "BUILDER_PLATFORM_AMD64";

/** Poll Depot until the build's BuildKit machine is active. */
const acquireConnection = Effect.fn(function* (
  buildId: string,
  token: Redacted.Redacted<string>,
  platform: string,
) {
  for (let poll = 0; poll < MAX_PENDING_POLLS; poll++) {
    const connection = yield* depot(
      "GetBuildKitConnection",
      token,
      { buildId, platform: platformOf(platform) },
      BuildKitConnection,
    );
    if ("active" in connection) return connection.active;
    yield* Effect.sleep(Duration.millis(connection.pending.waitMs ?? 500));
  }
  return yield* new RemoteBuilderError({
    operation: "GetBuildKitConnection",
    message: `builder for build ${buildId} did not become active`,
  });
});

/** Start (or reuse) a Depot remote builder; `buildToken` is Redacted. */
const ensureDepotRemoteBuilder = (appName: string, builderScope: "organization" | "app") =>
  Query.fn(() => {
    const payload = Fly.ensureDepotRemoteBuilder({
      input: { appName, builderScope },
    });
    return { buildId: payload.buildId, buildToken: payload.buildToken };
  })();

interface RemoteBuildInput {
  docker: Docker["Service"];
  appName: string;
  contextDir: string;
  imageRef: string;
  platform: string;
  registry: RegistryCredentials;
  note?: (message: string) => Effect.Effect<void>;
}

const isRetryableBuildError = (
  error: Effect.Error<ReturnType<typeof buildOnce>>,
): error is RemoteBuilderError =>
  error._tag === "Fly.RemoteBuilderError" && error.operation === "build";

/**
 * Build `imageRef` from `contextDir` on a Fly remote builder and push it to
 * `registry` from there. A build that stalls is abandoned and retried in a
 * new Depot build session.
 */
export const buildOnRemoteBuilder = Effect.fn(function* (input: RemoteBuildInput) {
  const note = input.note ?? ((_message: string) => Effect.void);
  yield* note(`Building ${input.imageRef} on a Fly remote builder...`);
  const attempt = yield* Ref.make(0);
  yield* Ref.getAndUpdate(attempt, (n) => n + 1).pipe(
    Effect.flatMap((n) => buildOnce(input, n === 0 ? "organization" : "app")),
    Effect.tapError((error) =>
      isRetryableBuildError(error)
        ? note(`${error.message}; retrying ${input.imageRef} in a new Depot build session`)
        : Effect.void,
    ),
    Effect.retry({
      while: isRetryableBuildError,
      times: MAX_BUILDS - 1,
    }),
  );
});

const buildOnce = Effect.fn(function* (
  input: RemoteBuildInput,
  builderScope: "organization" | "app",
) {
  const note = input.note ?? ((_message: string) => Effect.void);
  const { buildId, buildToken: token } = yield* ensureDepotRemoteBuilder(
    input.appName,
    builderScope,
  );
  if (buildId === null || token === null) {
    return yield* new RemoteBuilderError({
      operation: "ensureDepotRemoteBuilder",
      message: `Fly returned no remote builder for ${input.appName}`,
    });
  }
  const platform = platformOf(input.platform);

  const finish = (result: object) =>
    depot("FinishBuild", token, { buildId, ...result }, Schema.Unknown).pipe(Effect.ignore);

  return yield* Effect.gen(function* () {
    // Depot reclaims a builder that stops reporting health.
    yield* depot("ReportBuildHealth", token, { buildId, platform }, Schema.Unknown).pipe(
      Effect.ignore,
      Effect.repeat(Schedule.spaced(HEALTH_INTERVAL)),
      Effect.forkScoped,
    );
    const connection = yield* acquireConnection(buildId, token, input.platform);

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-fly-builder-" });
    const file = (name: string, content: string) =>
      fs
        .writeFileString(path.join(dir, name), content, { mode: 0o600 })
        .pipe(Effect.as(path.join(dir, name)));
    const cacert = yield* file("ca.pem", connection.caCert.cert);
    const cert = yield* file("cert.pem", connection.cert.cert);
    const key = yield* file("key.pem", connection.cert.key);

    const builder = `alchemy-fly-${buildId}`.replace(/[^a-zA-Z0-9_-]/g, "-");
    yield* Effect.acquireRelease(
      input.docker.run([
        "buildx",
        "create",
        "--name",
        builder,
        "--driver",
        "remote",
        "--driver-opt",
        `cacert=${cacert},cert=${cert},key=${key},servername=${connection.serverName}`,
        connection.endpoint,
      ]),
      () => input.docker.run(["buildx", "rm", builder]).pipe(Effect.ignore),
    );

    // The builder pushes through its host's registry mirror, which forwards
    // to registry.fly.io. Machines pull from there, so confirm the tag landed
    // (usually within seconds) while the builder is still held. The mirror
    // occasionally drops a push without an error, so a tag that hasn't
    // landed is pushed again: the builder has every layer cached, so a
    // repeat build only re-sends the image.
    // Every line of build output counts as progress.
    const lastOutput = yield* Ref.make(yield* Clock.currentTimeMillis);
    const progress = {
      note: () => Clock.currentTimeMillis.pipe(Effect.flatMap((now) => Ref.set(lastOutput, now))),
    };
    const stalled = Effect.all([Clock.currentTimeMillis, Ref.get(lastOutput)]).pipe(
      Effect.map(([now, last]) => now - last),
      Effect.repeat({
        schedule: Schedule.spaced(Duration.seconds(10)),
        until: (idle) => idle >= Duration.toMillis(BUILD_STALL),
      }),
      Effect.andThen(
        Effect.fail(
          new RemoteBuilderError({
            operation: "build",
            message: `${input.imageRef} printed no build output for ${Duration.format(BUILD_STALL)}`,
          }),
        ),
      ),
    );
    const build = input.docker.image
      .build(
        {
          context: input.contextDir,
          tag: input.imageRef,
          platform: input.platform,
          // Buildx attaches provenance by default, which pushes an image index.
          // The builder's registry mirror never forwards an index to
          // registry.fly.io, so the image would only exist on the builder.
          // flyctl's BuildKit client adds no attestations either.
          args: ["--provenance=false", "--sbom=false"],
        },
        progress,
        input.registry,
      )
      .pipe(
        Effect.provideService(DockerEnvironment, {
          BUILDX_BUILDER: builder,
          DOCKER_AUTH_CONFIG: JSON.stringify({
            auths: { [FLY_REGISTRY_MIRROR]: { auth: basicAuth(input.registry) } },
          }),
        }),
      );
    const landed = Effect.suspend(() => {
      if (parseRegistryRef(input.imageRef, input.registry.server) === undefined) {
        return Effect.fail(
          new RemoteBuilderError({
            operation: "registry",
            message: `invalid registry image ref ${input.imageRef} for ${input.registry.server}`,
          }),
        );
      }
      return remoteTagExists(input.imageRef, input.registry).pipe(
        Effect.repeat({
          schedule: Schedule.min([
            Schedule.exponential("250 millis"),
            Schedule.spaced(UPSTREAM_POLL),
          ]),
          until: (exists) => exists,
          times: MAX_UPSTREAM_POLLS,
        }),
        Effect.timeoutOrElse({
          duration: UPSTREAM_TIMEOUT,
          orElse: () => Effect.succeed(false),
        }),
        Effect.flatMap((exists) =>
          exists
            ? Effect.void
            : Effect.fail(
                new RemoteBuilderError({
                  operation: "upload",
                  message: `${input.imageRef} did not reach ${input.registry.server}`,
                }),
              ),
        ),
      );
    });
    const resetProgress = Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => Ref.set(lastOutput, now)),
    );
    const started = yield* Clock.currentTimeMillis;
    yield* resetProgress.pipe(
      Effect.andThen(Effect.raceFirst(build, stalled)),
      Effect.andThen(landed),
      Effect.tapError((error) =>
        error._tag === "Fly.RemoteBuilderError" && error.operation === "upload"
          ? note(`${input.imageRef} hasn't reached ${input.registry.server} yet`)
          : Effect.void,
      ),
      Effect.retry({
        while: (error) => error._tag === "Fly.RemoteBuilderError" && error.operation === "upload",
        times: MAX_PUSHES - 1,
      }),
      Effect.mapError((error) =>
        error._tag === "Fly.RemoteBuilderError" && error.operation === "upload"
          ? new RemoteBuilderError({
              operation: "upload",
              message: `${input.imageRef} did not reach ${input.registry.server} after ${MAX_PUSHES} pushes`,
            })
          : error,
      ),
    );
    const waited = (yield* Clock.currentTimeMillis) - started;
    yield* note(`${input.imageRef} available on ${input.registry.server} after ${waited}ms`);
  }).pipe(
    Effect.scoped,
    Effect.tapError((error) => finish({ error: { error: String(error) } })),
    Effect.tap(() => finish({ success: {} })),
    Effect.onInterrupt(() => finish({ canceled: {} })),
  );
});
