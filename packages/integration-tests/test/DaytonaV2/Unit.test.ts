import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import {
  DAYTONA_V2_AUTH_PROVIDER_NAME,
  DaytonaV2Auth,
  type DaytonaV2AuthConfig,
  type DaytonaV2ResolvedCredentials,
} from "@alchemy.run/daytona/v2/AuthProvider";
import { checkRuntimeDockerfile } from "@alchemy.run/daytona/v2/internal/Images";
import {
  definedLabels,
  toLabelKey,
  toLabels,
  userLabels,
} from "@alchemy.run/daytona/v2/internal/Labels";
import { tar } from "@alchemy.run/daytona/v2/internal/Tar";
import { describe, expect, it } from "@alchemy.run/test";
import { AuthProvidersLive, getAuthProvider } from "alchemy/Auth/AuthProvider";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const getProvider = getAuthProvider<DaytonaV2AuthConfig, DaytonaV2ResolvedCredentials>(
  DAYTONA_V2_AUTH_PROVIDER_NAME,
).pipe(
  Effect.provide(DaytonaV2Auth.pipe(Layer.provideMerge(AuthProvidersLive))),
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

describe("DaytonaV2 unit", { tags: ["unit", "provider:daytona-v2"] }, () => {
  describe("AuthProvider", () => {
    it.effect("resolves API key credentials from environment", () =>
      withEnv(
        {
          DAYTONA_V2_API_KEY: "dtn_v2_test_key",
          DAYTONA_API_KEY: undefined,
          DAYTONA_JWT_TOKEN: undefined,
          DAYTONA_V2_API_URL: "https://api.staging.daytona.example",
          DAYTONA_V2_TOOLBOX_URL: "https://toolbox.staging.daytona.example",
          DAYTONA_REGION: "us-east",
        },
        Effect.gen(function* () {
          const provider = yield* getProvider;
          const creds = yield* provider.readEnvironment!;
          expect(creds.type).toBe("apiKey");
          if (creds.type === "apiKey") {
            expect(Redacted.value(creds.apiKey)).toBe("dtn_v2_test_key");
            expect(creds.apiBaseUrl).toBe("https://api.staging.daytona.example");
            expect(creds.toolboxBaseUrl).toBe("https://toolbox.staging.daytona.example");
            expect(creds.region).toBe("us-east");
          }
        }),
      ),
    );

    it.effect("ignores v0's DAYTONA_TOOLBOX_URL and defaults apiBaseUrl", () =>
      withEnv(
        {
          DAYTONA_V2_API_KEY: "dtn_v2_test_key",
          DAYTONA_JWT_TOKEN: undefined,
          DAYTONA_V2_API_URL: undefined,
          DAYTONA_API_URL: "https://api.v0.daytona.example",
          DAYTONA_V2_TOOLBOX_URL: undefined,
          DAYTONA_TOOLBOX_URL: "https://toolbox.v0.daytona.example",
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

    it.effect("does not read v0's DAYTONA_API_KEY", () =>
      withEnv(
        {
          DAYTONA_V2_API_KEY: undefined,
          DAYTONA_API_KEY: "dtn_v0_key",
          DAYTONA_JWT_TOKEN: undefined,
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
            DAYTONA_V2_API_KEY: undefined,
            DAYTONA_API_KEY: undefined,
            DAYTONA_JWT_TOKEN: "eyJhbGciOiJSUzI1NiJ9.payload.sig",
            DAYTONA_PROJECT_ID: "prj_123",
            DAYTONA_ORGANIZATION_ID: "org_456",
            DAYTONA_V2_API_URL: "https://api.daytona.com",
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

    it.effect(
      "prefers DAYTONA_JWT_TOKEN over shared DAYTONA_API_KEY when DAYTONA_V2_API_KEY is unset",
      () =>
        withEnv(
          {
            DAYTONA_V2_API_KEY: undefined,
            DAYTONA_API_KEY: "dtn_v0_shared_key",
            DAYTONA_JWT_TOKEN: "eyJhbGciOiJSUzI1NiJ9.payload.sig",
            DAYTONA_PROJECT_ID: "prj_123",
            DAYTONA_ORGANIZATION_ID: "org_456",
            DAYTONA_V2_API_URL: "https://api.daytona.com",
          },
          Effect.gen(function* () {
            const provider = yield* getProvider;
            const creds = yield* provider.readEnvironment!;
            expect(creds.type).toBe("jwt");
            if (creds.type === "jwt") {
              expect(creds.projectId).toBe("prj_123");
              expect(creds.orgId).toBe("org_456");
            }
          }),
        ),
    );

    it.effect("fails when neither API key nor JWT is set", () =>
      withEnv(
        {
          DAYTONA_V2_API_KEY: undefined,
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

  describe("Labels", () => {
    it("converts alchemy:: tags to Daytona v2 labels and strips ownership keys", () => {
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
});
