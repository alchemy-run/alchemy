import * as crypto from "node:crypto";
import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import {
  DAYTONA_V2_AUTH_PROVIDER_NAME,
  DaytonaV2Auth,
  type DaytonaV2AuthConfig,
  type DaytonaV2ResolvedCredentials,
} from "@alchemy.run/daytona-v2/AuthProvider";
import { checkRuntimeDockerfile } from "@alchemy.run/daytona-v2/Image";
import type { InferEnv } from "@alchemy.run/daytona-v2/InferEnv";
import {
  definedLabels,
  toLabelKey,
  toLabels,
  userLabels,
} from "@alchemy.run/daytona-v2/internal/Labels";
import { tar } from "@alchemy.run/daytona-v2/internal/Tar";
import { describe, expect, it } from "@alchemy.run/test";
import { AuthProvidersLive, getAuthProvider } from "alchemy/Auth/AuthProvider";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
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
          DAYTONA_TOOLBOX_URL: "https://toolbox.staging.daytona.example",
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

    it.effect("falls back to DAYTONA_API_KEY and defaults apiBaseUrl", () =>
      withEnv(
        {
          DAYTONA_V2_API_KEY: undefined,
          DAYTONA_API_KEY: "dtn_shared_key",
          DAYTONA_JWT_TOKEN: undefined,
          DAYTONA_V2_API_URL: undefined,
          DAYTONA_API_URL: undefined,
          DAYTONA_V2_TOOLBOX_URL: undefined,
          DAYTONA_TOOLBOX_URL: undefined,
          DAYTONA_REGION: undefined,
        },
        Effect.gen(function* () {
          const provider = yield* getProvider;
          const creds = yield* provider.readEnvironment!;
          expect(creds.type).toBe("apiKey");
          if (creds.type === "apiKey") {
            expect(Redacted.value(creds.apiKey)).toBe("dtn_shared_key");
            expect(creds.apiBaseUrl).toBe("https://api.daytona.com");
            expect(creds.toolboxBaseUrl).toBeUndefined();
          }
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

  describe("Webhooks Svix signature verification", () => {
    it.effect("verifies a valid Svix HMAC-SHA256 webhook signature and rejects tampering", () =>
      Effect.gen(function* () {
        const rawKey = crypto.randomBytes(24);
        const secret = `whsec_${rawKey.toString("base64")}`;
        const msgId = "msg_test_01";
        const now = yield* Clock.currentTimeMillis;
        const timestamp = String(Math.floor(now / 1000));
        const iso = new Date(now).toISOString();
        const body = JSON.stringify({
          type: "v2.sandbox.created",
          timestamp: iso,
          occurred_at: iso,
          organization_id: "org_1",
          project_id: "prj_1",
          sandbox: {
            id: "sbx_123",
            name: "demo",
            status: "running",
            class: "linux",
            region_id: "reg_1",
            labels: {},
            created_at: iso,
          },
        });
        const sig = crypto
          .createHmac("sha256", rawKey)
          .update(`${msgId}.${timestamp}.${body}`)
          .digest("base64");

        const event = yield* DaytonaV2.constructEvent({
          payload: body,
          headers: {
            "svix-id": msgId,
            "svix-timestamp": timestamp,
            "svix-signature": `v1,${sig}`,
          },
          secret,
        });
        expect(Option.isSome(event)).toBe(true);
        if (Option.isSome(event)) {
          expect(event.value.type).toBe("v2.sandbox.created");
        }

        const badExit = yield* Effect.exit(
          DaytonaV2.constructEvent({
            payload: `${body} `,
            headers: {
              "svix-id": msgId,
              "svix-timestamp": timestamp,
              "svix-signature": `v1,${sig}`,
            },
            secret,
          }),
        );
        expect(Exit.isFailure(badExit)).toBe(true);
      }),
    );
  });

  describe("Exports & InferEnv", () => {
    it("exposes providers() and all DaytonaV2 resource and binding namespaces", () => {
      expect(typeof DaytonaV2.providers).toBe("function");
      expect(DaytonaV2.Sandbox).toBeDefined();
      expect(DaytonaV2.SandboxPort).toBeDefined();
      expect(DaytonaV2.Image).toBeDefined();
      expect(DaytonaV2.Snapshot).toBeDefined();
      expect(DaytonaV2.Volume).toBeDefined();
      expect(DaytonaV2.Secret).toBeDefined();
      expect(DaytonaV2.Registry).toBeDefined();
      expect(DaytonaV2.Reservation).toBeDefined();
      expect(DaytonaV2.Project).toBeDefined();
      expect(DaytonaV2.ProjectMember).toBeDefined();
      expect(DaytonaV2.ProjectServiceAccount).toBeDefined();
      expect(DaytonaV2.ProjectApiKey).toBeDefined();
      expect(DaytonaV2.OrgApiKey).toBeDefined();
      expect(DaytonaV2.ServiceAccount).toBeDefined();
      expect(DaytonaV2.Organization).toBeDefined();
      expect(DaytonaV2.OrganizationRole).toBeDefined();
      expect(DaytonaV2.OrganizationMember).toBeDefined();
      expect(DaytonaV2.OrganizationInvitation).toBeDefined();
      expect(DaytonaV2.OrganizationOtelConfig).toBeDefined();
      expect(DaytonaV2.Webhooks).toBeDefined();
      expect(DaytonaV2.Region).toBeDefined();
      expect(DaytonaV2.RegionRegistrationToken).toBeDefined();
      expect(DaytonaV2.RegionProxyToken).toBeDefined();
      // Runtime bindings
      expect(DaytonaV2.MountVolume).toBeDefined();
      expect(DaytonaV2.ConnectSandbox).toBeDefined();
      expect(DaytonaV2.CreateSandbox).toBeDefined();
      expect(DaytonaV2.CreateImage).toBeDefined();
      expect(DaytonaV2.CreateSnapshot).toBeDefined();
      expect(DaytonaV2.CreateVolume).toBeDefined();
      expect(DaytonaV2.CreateSecret).toBeDefined();
      expect(DaytonaV2.ReadOrganization).toBeDefined();
      expect(DaytonaV2.ReadUsage).toBeDefined();
      expect(DaytonaV2.MigrateV0).toBeDefined();

      // Compile-time check for InferEnv
      type TestEnv = InferEnv<{ readonly API_URL: string }>;
      const envCheck: TestEnv = { API_URL: "https://example.com" };
      expect(envCheck.API_URL).toBe("https://example.com");
    });
  });
});
