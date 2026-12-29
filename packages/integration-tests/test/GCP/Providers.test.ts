import { createServer } from "node:http";
import * as GCP from "@alchemy.run/gcp";
import { stateEnvironment } from "@alchemy.run/gcp/StateStore/State";
import { expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as pubsub from "@distilled.cloud/gcp/pubsub_v1";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Alchemy from "alchemy";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { ArtifactStore, createArtifactStore } from "alchemy/Artifacts";
import { AuthProvidersLive } from "alchemy/Auth/AuthProvider";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStore, ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Interaction from "alchemy/Interaction";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServer from "effect/http/HttpServer";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";

const PROJECT = "metadata-project";
/** Never created: every write under it is refused anyway. */
const ALCHEMY_HOME = "/nonexistent/gcp-provided-credentials/.alchemy";

class WriteRefused extends Data.TaggedError("WriteRefused")<{ readonly path: string }> {}

/**
 * A file system that records and refuses every write, like a CI runner with a
 * read-only home: the profile path's migration lock under `~/.alchemy/lock/`
 * fails on it.
 */
const readOnlyFileSystem = (writes: string[]) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const refuse = (path: string) => {
        writes.push(path);
        return Effect.die(new WriteRefused({ path }));
      };
      return {
        ...fs,
        writeFile: (path: string) => refuse(path),
        writeFileString: (path: string) => refuse(path),
        makeDirectory: (path: string) => refuse(path),
        open: (path: string) => refuse(path),
        rename: (_from: string, to: string) => refuse(to),
        remove: (path: string) => refuse(path),
      } as FileSystem.FileSystem;
    }),
  ).pipe(Layer.provide(NodeServices.layer));

const context = (writes: string[]) =>
  Layer.mergeAll(
    AuthProvidersLive,
    Layer.succeed(Stage, "test"),
    Layer.succeed(Stack, {
      name: "test",
      stage: "test",
      resources: {},
      bindings: {},
      actions: {},
    }),
    Layer.succeed(AlchemyContext, { dev: false, adopt: false, dotAlchemy: ".alchemy" }),
    Layer.succeed(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        ALCHEMY_HOME,
        ALCHEMY_PROFILE: "gcp-provided-credentials-missing",
      }),
    ),
    Layer.sync(ArtifactStore, createArtifactStore),
    // `GCP.state()` names the CLI's profile store as a requirement; any use
    // of this one would fail the test.
    Layer.succeed(
      ProfileStore,
      new Proxy({} as ProfileStore["Service"], {
        get: (_, key) => Effect.die(`profile store used: ${String(key)}`),
      }),
    ),
    FetchHttpClient.layer,
    Interaction.layerNonInteractive(),
  ).pipe(
    Layer.provideMerge(SecureRandom.layerWebCrypto),
    // `Layer.merge`'s second layer wins: every service sees the read-only one.
    Layer.provideMerge(Layer.merge(NodeServices.layer, readOnlyFileSystem(writes))),
  );

/**
 * A GCE metadata server on a free local port, like the GKE metadata server a
 * Workload Identity pod sees. Every token request mints the next token from
 * `mint`. The layer points `GCE_METADATA_HOST` at it for whatever it is
 * provided to.
 */
const metadataServer = <R>(options: {
  readonly mint: Effect.Effect<{ readonly token: string; readonly expiresIn: number }, never, R>;
  readonly project: Effect.Effect<string, never, R>;
}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const server = yield* HttpServer.HttpServer;
      yield* server.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest;
          if (request.headers["metadata-flavor"] !== "Google") {
            return HttpServerResponse.text("Missing Metadata-Flavor:Google header.", {
              status: 403,
            });
          }
          switch (request.url) {
            case "/computeMetadata/v1/instance/service-accounts/default/token": {
              const { token, expiresIn } = yield* options.mint;
              return yield* HttpServerResponse.json({
                access_token: token,
                expires_in: expiresIn,
                token_type: "Bearer",
              });
            }
            case "/computeMetadata/v1/project/project-id":
              return HttpServerResponse.text(yield* options.project);
            default:
              // GKE's metadata server has no `instance/region`.
              return HttpServerResponse.text("Not Found", { status: 404 });
          }
        }).pipe(Effect.orDie),
      );
      const address = server.address;
      if (address._tag === "UnixPathAddress") {
        return yield* Effect.die(new Error("metadata server is not listening on TCP"));
      }
      const ambient = yield* ConfigProvider.ConfigProvider;
      return ConfigProvider.layer(
        ConfigProvider.orElse(
          ConfigProvider.fromUnknown({ GCE_METADATA_HOST: `127.0.0.1:${address.port}` }),
          ambient,
        ),
      );
    }),
  ).pipe(
    Layer.provide(NodeHttpServer.layerServer(createServer, { host: "127.0.0.1", port: 0 })),
    Layer.orDie,
  );

it.live(
  "GCP providers use metadata-server credentials, refresh them, and never touch the profile",
  () => {
    const writes: string[] = [];
    return Effect.gen(function* () {
      const minted = yield* Ref.make(0);
      const providers = yield* Layer.build(
        GCP.providers().pipe(
          Layer.provide(
            GCP.fromMetadataServer().pipe(
              Layer.provide(
                metadataServer({
                  // Expires inside the refresh window, so every use mints anew.
                  mint: Ref.updateAndGet(minted, (n) => n + 1).pipe(
                    Effect.map((n) => ({ token: `metadata-token-${n}`, expiresIn: 60 })),
                  ),
                  project: Effect.succeed(PROJECT),
                }),
              ),
            ),
          ),
          Layer.provideMerge(GCP.region("europe-west1")),
        ),
      );

      const environment = Context.get(providers, GCP.GcpEnvironment);
      const first = yield* environment;
      expect(first.project).toBe(PROJECT);
      expect(first.region).toBe("europe-west1");
      expect(Redacted.value(first.accessToken)).toBe("metadata-token-1");

      // A token near expiry is minted again instead of failing the deploy.
      const second = yield* environment;
      expect(Redacted.value(second.accessToken)).toBe("metadata-token-2");

      expect(writes).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(context(writes)));
  },
  { tags: ["unit", "provider:gcp", "local"] },
);

it.live(
  "GCP state uses provided credentials without reading the profile or writing files",
  () => {
    const writes: string[] = [];
    return Effect.gen(function* () {
      const credentials = GCP.fromAccessToken({
        accessToken: Redacted.make("provided-token"),
        project: PROJECT,
      });
      const environment = yield* GCP.GcpEnvironment.current.pipe(
        Effect.provide(stateEnvironment().pipe(Layer.provide(credentials))),
      );
      expect(environment.project).toBe(PROJECT);
      expect(Redacted.value(environment.accessToken)).toBe("provided-token");

      // What the store resolved stays inside it: a stack hands everything its
      // state layer outputs to the providers, which take it for their own.
      const state = yield* Layer.build(GCP.state().pipe(Layer.provide(credentials)));
      expect(Option.isNone(Context.getOption(state, GCP.GcpEnvironment))).toBe(true);
      expect(Option.isNone(Context.getOption(state, GCP.Credentials))).toBe(true);
      expect(writes).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(context(writes)));
  },
  { tags: ["unit", "provider:gcp", "local"] },
);

// https://github.com/alchemy-run/alchemy/issues/4788
it.live(
  "a stack's GCP providers keep their own region and project next to GCP.state()",
  () => {
    const credentials = (project: string) =>
      GCP.fromAccessToken({ accessToken: Redacted.make(`${project}-token`), project });
    return Effect.gen(function* () {
      const { output } = yield* Alchemy.Stack(
        "StateEnvironment",
        {
          providers: GCP.providers().pipe(
            Layer.provide(credentials(PROJECT)),
            Layer.provideMerge(GCP.region("europe-west1")),
          ),
          state: GCP.state().pipe(Layer.provide(credentials("state-project"))),
        },
        Effect.gen(function* () {
          const { project, region } = yield* GCP.GcpEnvironment.current.pipe(Effect.orDie);
          return { project, region };
        }),
      );
      expect(output).toEqual({ project: PROJECT, region: "europe-west1" });
    }).pipe(Effect.scoped, Effect.provide(context([])));
  },
  { tags: ["unit", "provider:gcp", "local"] },
);

it.live(
  "GCP providers without provided credentials go through the profile",
  () => {
    const writes: string[] = [];
    return Effect.gen(function* () {
      const providers = yield* Layer.build(GCP.providers());
      return yield* Context.get(providers, GCP.GcpEnvironment);
    }).pipe(
      Effect.scoped,
      Effect.sandbox,
      Effect.result,
      Effect.map((result) => {
        // The profile path writes under the Alchemy home, which a read-only
        // CI runner refuses.
        expect(Result.isFailure(result)).toBe(true);
        expect(writes.length).toBeGreaterThan(0);
        expect(writes.every((path) => path.startsWith(ALCHEMY_HOME))).toBe(true);
      }),
      Effect.provide(context(writes)),
    );
  },
  { tags: ["unit", "provider:gcp", "local"] },
);

/**
 * The testing profile's access token, served by a local metadata server the
 * way GKE serves a Workload Identity pod's: every GCP call of the stack below
 * authenticates through `GCP.fromMetadataServer()`, not through the
 * providers' own profile resolution.
 */
const minted = Ref.makeUnsafe(0);
const profileCredentials = Effect.gen(function* () {
  return yield* yield* GCP.Credentials;
}).pipe(
  Effect.provide(
    GCP.fromAuthProvider().pipe(
      Layer.provide(GCP.GcpAuth),
      Layer.provide(Layer.merge(ProfileStoreLive, CredentialsStoreLive)),
    ),
  ),
  Effect.orDie,
);
const metadataCredentials = GCP.fromMetadataServer().pipe(
  Layer.provide(
    metadataServer({
      mint: Effect.gen(function* () {
        yield* Ref.update(minted, (n) => n + 1);
        const { accessToken } = yield* profileCredentials;
        return { token: Redacted.value(accessToken), expiresIn: 3599 };
      }),
      project: profileCredentials.pipe(Effect.map(({ project }) => project ?? "")),
    }),
  ),
);

const live = Test.make({
  providers: GCP.providers().pipe(Layer.provide(metadataCredentials)),
});

live.test.provider(
  "deploys with Workload Identity from the metadata server",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const topic = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.PubSub.Topic("Events", { labels: { auth: "metadata" } });
        }),
      );
      expect(yield* Ref.get(minted)).toBeGreaterThan(0);

      const observed = yield* pubsub.getProjectsTopics({ topic: topic.name });
      expect(observed.labels?.auth).toEqual("metadata");

      yield* stack.destroy();

      const status = yield* pubsub.getProjectsTopics({ topic: topic.name }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          until: (s) => s === "gone",
          times: 10,
        }),
      );
      expect(status).toEqual("gone");
    }),
  { tags: ["provider:gcp", "live"], timeout: 180_000 },
);
