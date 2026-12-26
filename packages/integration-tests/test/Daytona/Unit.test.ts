import * as Daytona from "@alchemy.run/daytona";
import {
  DAYTONA_AUTH_PROVIDER_NAME,
  DaytonaAuth,
  type DaytonaAuthConfig,
  type DaytonaResolvedCredentials,
} from "@alchemy.run/daytona/AuthProvider";
import { installCommandsOf, pickImageRegion } from "@alchemy.run/daytona/internal/Derived";
import { checkRuntimeDockerfile } from "@alchemy.run/daytona/internal/Images";
import {
  definedLabels,
  toLabelKey,
  toLabels,
  userLabels,
} from "@alchemy.run/daytona/internal/Labels";
import { OAUTH_CLIENT_ID } from "@alchemy.run/daytona/internal/OAuthClient";
import { tar } from "@alchemy.run/daytona/internal/Tar";
import { describe, expect, it } from "@alchemy.run/test";
import { AuthProvidersLive, getAuthProvider } from "alchemy/Auth/AuthProvider";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const getProvider = getAuthProvider<DaytonaAuthConfig, DaytonaResolvedCredentials>(
  DAYTONA_AUTH_PROVIDER_NAME,
).pipe(
  Effect.provide(DaytonaAuth.pipe(Layer.provideMerge(AuthProvidersLive))),
  Effect.provide(PlatformServices),
);

const withEnv = <A, E, R>(
  overrides: Record<string, string | undefined>,
  effect: Effect.Effect<A, E, R>,
) => {
  const entries: Record<string, string> = {};
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) entries[k] = v;
  }
  return effect.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: entries }))),
  );
};

describe("Daytona unit", { tags: ["unit", "provider:daytona"] }, () => {
  describe("AuthProvider", () => {
    it.effect("resolves API key credentials from environment", () =>
      withEnv(
        {
          DAYTONA_API_KEY: "dtn_test_key",
          DAYTONA_JWT_TOKEN: undefined,
          DAYTONA_API_URL: "https://api.staging.daytona.example",
          DAYTONA_TOOLBOX_URL: "https://toolbox.staging.daytona.example",
          DAYTONA_REGION: "us-east",
        },
        Effect.gen(function* () {
          const provider = yield* getProvider;
          const creds = yield* provider.readEnvironment!;
          expect(creds.type).toBe("apiKey");
          if (creds.type === "apiKey") {
            expect(Redacted.value(creds.apiKey)).toBe("dtn_test_key");
            expect(creds.apiBaseUrl).toBe("https://api.staging.daytona.example");
            expect(creds.toolboxBaseUrl).toBe("https://toolbox.staging.daytona.example");
            expect(creds.region).toBe("us-east");
          }
        }),
      ),
    );

    it.effect("defaults the API root and leaves the toolbox root unset", () =>
      withEnv(
        {
          DAYTONA_API_KEY: "dtn_test_key",
          DAYTONA_JWT_TOKEN: undefined,
          DAYTONA_API_URL: undefined,
          DAYTONA_TOOLBOX_URL: undefined,
          DAYTONA_REGION: undefined,
        },
        Effect.gen(function* () {
          const provider = yield* getProvider;
          const creds = yield* provider.readEnvironment!;
          expect(creds.apiBaseUrl).toBe("https://api.daytona.com");
          expect(creds.toolboxBaseUrl).toBeUndefined();
        }),
      ),
    );

    it.effect("refuses a DAYTONA_API_URL on Daytona's v0 API", () =>
      withEnv(
        {
          DAYTONA_API_KEY: "dtn_test_key",
          DAYTONA_JWT_TOKEN: undefined,
          DAYTONA_API_URL: "https://app.daytona.io/api",
        },
        Effect.gen(function* () {
          const provider = yield* getProvider;
          const error = yield* Effect.flip(provider.readEnvironment!);
          expect(String(error)).toContain("DAYTONA_API_URL is https://app.daytona.io/api");
        }),
      ),
    );

    it.live("refuses a stored profile whose apiBaseUrl is on Daytona's v0 API", () =>
      Effect.gen(function* () {
        const provider = yield* getProvider;
        const error = yield* Effect.flip(
          provider.read(
            "v0-profile",
            Effect.succeed({
              method: "stored" as const,
              apiKey: "dtn_test_key",
              apiBaseUrl: "https://app.daytona.io/api",
            }),
          ),
        );
        expect(String(error)).toContain("alchemy profile edit --add Daytona");
      }),
    );

    it.live("refuses an OAuth profile on Daytona's v0 API before refreshing it", () =>
      Effect.gen(function* () {
        const provider = yield* getProvider;
        // Refresh tokens are single-use: refusing the profile must not spend one.
        let requests = 0;
        const fetch: typeof globalThis.fetch = Object.assign(
          async () => {
            requests++;
            return Response.json({ error: "invalid_grant" }, { status: 400 });
          },
          { preconnect: globalThis.fetch.preconnect },
        );
        const error = yield* Effect.flip(
          provider
            .read(
              "v0-oauth-profile",
              Effect.succeed({
                method: "oauth" as const,
                projectId: "prj_123",
                orgId: "org_123",
                clientId: OAUTH_CLIENT_ID,
                access: "expired-access-token",
                refresh: "single-use-refresh-token",
                expires: 0,
                scopes: [],
                apiBaseUrl: "https://app.daytona.io/api",
              }),
            )
            .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
        );
        expect(String(error)).toContain("alchemy profile edit --add Daytona");
        expect(requests).toBe(0);
      }),
    );

    it.effect("refuses DAYTONA_API_KEY and DAYTONA_JWT_TOKEN together", () =>
      withEnv(
        {
          DAYTONA_API_KEY: "dtn_test_key",
          DAYTONA_JWT_TOKEN: "eyJhbGciOiJSUzI1NiJ9.payload.sig",
          DAYTONA_PROJECT_ID: "prj_123",
        },
        Effect.gen(function* () {
          const provider = yield* getProvider;
          const exit = yield* Effect.exit(provider.readEnvironment!);
          expect(Exit.isFailure(exit)).toBe(true);
        }),
      ),
    );

    it.effect(
      "resolves JWT credentials when DAYTONA_JWT_TOKEN and DAYTONA_PROJECT_ID are set",
      () =>
        withEnv(
          {
            DAYTONA_API_KEY: undefined,
            DAYTONA_JWT_TOKEN: "eyJhbGciOiJSUzI1NiJ9.payload.sig",
            DAYTONA_PROJECT_ID: "prj_123",
            DAYTONA_ORGANIZATION_ID: "org_456",
            DAYTONA_API_URL: "https://api.daytona.com",
          },
          Effect.gen(function* () {
            const provider = yield* getProvider;
            const creds = yield* provider.readEnvironment!;
            expect(creds.type).toBe("jwt");
            if (creds.type === "jwt") {
              expect(Redacted.value(creds.jwtToken)).toBe("eyJhbGciOiJSUzI1NiJ9.payload.sig");
              expect(creds.projectId).toBe("prj_123");
              expect(creds.orgId).toBe("org_456");
            }
          }),
        ),
    );

    it.effect("fails when neither API key nor JWT is set", () =>
      withEnv(
        {
          DAYTONA_API_KEY: undefined,
          DAYTONA_JWT_TOKEN: undefined,
          DAYTONA_PROJECT_ID: undefined,
        },
        Effect.gen(function* () {
          const provider = yield* getProvider;
          const exit = yield* Effect.exit(provider.readEnvironment!);
          expect(Exit.isFailure(exit)).toBe(true);
        }),
      ),
    );
  });

  describe("Errors", () => {
    // `getOrCreate` fails with these when the sandbox is slow or failed: callers
    // narrow them by class from the package, not by tag string.
    type GetOrCreateError = Effect.Error<ReturnType<Daytona.CreateSandboxClient["getOrCreate"]>>;
    const classify = (error: GetOrCreateError) =>
      Effect.fail(error).pipe(
        Effect.catchTag("Daytona.StateTimeout", (e) => Effect.succeed(`slow ${e.last}`)),
        Effect.catchIf(
          (e): e is Daytona.StateFailed => e instanceof Daytona.StateFailed,
          (e) => Effect.succeed(`failed ${e.status}`),
        ),
        Effect.orElseSucceed(() => "other"),
      );

    it.effect("tells a slow sandbox from a failed one", () =>
      Effect.gen(function* () {
        const timeout = new Daytona.StateTimeout({
          kind: "sandbox",
          id: "sb",
          want: ["running"],
          last: "starting",
        });
        const failed = new Daytona.StateFailed({
          kind: "sandbox",
          id: "sb",
          status: "failed",
          reason: undefined,
        });
        expect(yield* classify(timeout)).toBe("slow starting");
        expect(yield* classify(failed)).toBe("failed failed");
      }),
    );
  });

  describe("CreateSandbox", () => {
    // A bound image whose name never reached the host must not create a
    // sandbox: Daytona would boot its default image instead.
    it.live(
      "fails with BootSourceNameMissing, sending nothing, when the bound image's name is missing",
      () => {
        const env: Record<string, Output.Output> = {};
        const imageName = Output.asOutput("base-image");
        const runtime = {
          Type: "Test.Host",
          id: "Host",
          env,
          set: (id: string, output: Output.Output) =>
            Effect.sync(() => {
              const key = id.replaceAll(/[^a-zA-Z0-9]/g, "_");
              // The host deployed without the image's name.
              if (output !== imageName) env[key] = output;
              return key;
            }),
          get: <T>(key: string): Effect.Effect<T> =>
            env[key] === undefined
              ? Effect.succeed(undefined as T)
              : (Output.evaluate(env[key], {}) as Effect.Effect<T>),
        };
        const base = {
          Type: "Daytona.Images.Image",
          LogicalId: "Base",
          FQN: "Base",
          name: imageName,
        } as unknown as Daytona.Image;
        let requests = 0;
        const fetch: typeof globalThis.fetch = Object.assign(
          async () => {
            requests++;
            return Response.json({}, { status: 500 });
          },
          { preconnect: globalThis.fetch.preconnect },
        );
        const wasRuntime = globalThis.__ALCHEMY_RUNTIME__;
        globalThis.__ALCHEMY_RUNTIME__ = true;
        return Effect.gen(function* () {
          const sandboxes = yield* Daytona.CreateSandbox(base, {
            apiKey: Redacted.make("dtn_test_key"),
          });
          const created = yield* Effect.flip(sandboxes.create({ wait: false }));
          expect(created).toBeInstanceOf(Daytona.BootSourceNameMissing);
          expect(String(created)).toContain("Base_name");
          const found = yield* Effect.flip(sandboxes.getOrCreate("dev-sam"));
          expect(found._tag).toBe("Daytona.BootSourceNameMissing");
          expect(requests).toBe(0);
        }).pipe(
          Effect.provide(Daytona.CreateSandboxHttp),
          Effect.provide(Layer.succeed(RuntimeContext, runtime as never)),
          // The owner labels name the stack and stage.
          Effect.provideService(Stack, {
            name: "DaytonaUnit",
            stage: "unit",
            resources: {},
            bindings: {},
            actions: {},
          }),
          Effect.provideService(Stage, "unit"),
          Effect.provideService(FetchHttpClient.Fetch, fetch),
          Effect.provide(PlatformServices),
          Effect.ensuring(
            Effect.sync(() => {
              globalThis.__ALCHEMY_RUNTIME__ = wasRuntime;
            }),
          ),
        );
      },
      { exclusive: true },
    );
  });

  describe("Labels", () => {
    it("converts alchemy:: tags to Daytona labels and strips ownership keys", () => {
      expect(toLabelKey("alchemy::stack")).toBe("alchemy.stack");
      expect(toLabelKey("env")).toBe("env");
      const labels = toLabels({
        "alchemy::stack": "my-app",
        "alchemy::stage": "prod",
        "alchemy::id": "Worker",
        env: "production",
      });
      expect(labels).toEqual({
        "alchemy.stack": "my-app",
        "alchemy.stage": "prod",
        "alchemy.id": "Worker",
        env: "production",
      });
      expect(definedLabels({ a: "1", b: undefined })).toEqual({ a: "1" });
      expect(userLabels(labels)).toEqual({ env: "production" });
    });
  });

  describe("Tar builder", () => {
    it("produces a valid 512-byte-aligned ustar tar archive with parent dirs and checksums", () => {
      const archive = tar([
        { path: "Dockerfile", mode: 0o644, bytes: new TextEncoder().encode("FROM alpine:3.20\n") },
        {
          path: "app/hello.txt",
          mode: 0o644,
          bytes: new TextEncoder().encode("hello daytona v2\n"),
        },
      ]);
      // Dockerfile (512+512) + app/ dir (512) + app/hello.txt (512+512) + 1024 end zero blocks = 3584
      expect(archive.byteLength).toBe(3584);
      const dec = new TextDecoder();
      expect(dec.decode(archive.subarray(0, 10))).toBe("Dockerfile");
      expect(dec.decode(archive.subarray(257, 262))).toBe("ustar");
      expect(dec.decode(archive.subarray(512, 529))).toBe("FROM alpine:3.20\n");
      expect(dec.decode(archive.subarray(1024, 1028))).toBe("app/");
      expect(dec.decode(archive.subarray(1536, 1549))).toBe("app/hello.txt");
      // Verify header checksum on block 0
      const storedChecksum = Number.parseInt(dec.decode(archive.subarray(148, 154)).trim(), 8);
      let computed = 0;
      for (let i = 0; i < 512; i++) {
        computed += i >= 148 && i < 156 ? 0x20 : archive[i]!;
      }
      expect(computed).toBe(storedChecksum);
    });

    it("carries a path over the 100-byte name field (long or multibyte) in a PAX header", () => {
      const path = `${"a".repeat(60)}/${"ö".repeat(70)}/${"x".repeat(120)}.txt`;
      const archive = tar([{ path, mode: 0o644, bytes: new TextEncoder().encode("hello") }]);
      const text = new TextDecoder().decode(archive);
      // Typeflag `x` headers precede each long entry, each with the full path record.
      expect(text).toContain(` path=${path}\n`);
      expect(text).toContain(` path=${"a".repeat(60)}/${"ö".repeat(70)}/\n`);
      expect(archive.byteLength % 512).toBe(0);
    });
  });

  describe("Image Dockerfile validation", () => {
    it.effect("accepts self-contained Dockerfiles without build context", () =>
      checkRuntimeDockerfile("FROM node:22-slim\nRUN corepack enable\nWORKDIR /app\n"),
    );

    it.effect("rejects COPY/ADD instructions in runtime builds without context", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          checkRuntimeDockerfile("FROM node:22-slim\nCOPY package.json /app/\n"),
        );
        expect(Exit.isFailure(exit)).toBe(true);
      }),
    );
  });

  describe("Derived image helpers", () => {
    it("narrows broad region groups for derived image builds and preserves leaf regions", () => {
      const regionList = {
        default_region_id: "eu-central-fra-1",
        default_region_pinned: false,
        regions: [
          { id: "earth", name: "Earth", available: true, parent_region_ids: [] },
          { id: "eu", name: "Europe", available: true, parent_region_ids: ["earth"] },
          {
            id: "eu-central-fra-1",
            name: "Frankfurt",
            available: true,
            parent_region_ids: ["earth", "eu"],
          },
          {
            id: "eu-west-lon-1",
            name: "London",
            available: true,
            parent_region_ids: ["earth", "eu"],
          },
          { id: "us", name: "United States", available: true, parent_region_ids: ["earth"] },
          {
            id: "us-east-1",
            name: "US East",
            available: true,
            parent_region_ids: ["earth", "us"],
          },
        ],
      };

      expect(pickImageRegion("eu-west-lon-1", regionList)).toBe("eu-west-lon-1");
      expect(
        pickImageRegion("eu", regionList, {
          region_id: "eu-west-lon-1",
          region_ids: ["eu-west-lon-1"],
        }),
      ).toBe("eu-west-lon-1");
      expect(pickImageRegion("eu", regionList)).toBe("eu-central-fra-1");
      expect(pickImageRegion("us", regionList)).toBe("us-east-1");
      expect(pickImageRegion("earth", regionList)).toBe("eu-central-fra-1");
      expect(pickImageRegion(undefined, regionList, { region_id: "us-east-1" })).toBe("us-east-1");
      expect(pickImageRegion(undefined, { ...regionList, default_region_id: "eu" })).toBe(
        "eu-central-fra-1",
      );
    });

    it.effect("lowers MountCapability install instructions into root capture commands", () =>
      Effect.gen(function* () {
        const commands = yield* installCommandsOf([
          {
            id: "cloudflare-r2",
            install: [
              "ENV RCLONE_CACHE=/tmp/rclone",
              "USER appuser",
              'RUN ["sh", "-c", "apt-get update && apt-get install -y rclone fuse3"]',
              "RUN rclone version",
            ],
            requires: { fuse: true },
          },
        ]);
        expect(commands).toEqual([
          "export RCLONE_CACHE='/tmp/rclone'; 'sh' '-c' 'apt-get update && apt-get install -y rclone fuse3'",
          "export RCLONE_CACHE='/tmp/rclone'; rclone version",
        ]);

        const unsupported = yield* Effect.exit(
          installCommandsOf([
            {
              id: "bad-cap",
              install: ["COPY ./local.bin /usr/local/bin/local.bin"],
            },
          ]),
        );
        expect(Exit.isFailure(unsupported)).toBe(true);
      }),
    );
  });
});
