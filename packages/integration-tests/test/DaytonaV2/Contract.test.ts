import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { makeSandboxClient } from "@alchemy.run/daytona-v2/SandboxClient";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Credentials from "@distilled.cloud/daytona-v2/Credentials";
import { adopt } from "alchemy/AdoptPolicy";
import { AuthProvidersLive } from "alchemy/Auth/AuthProvider";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Output from "alchemy/Output";
import { retain } from "alchemy/RemovalPolicy";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { type ContractServer, startContractServer } from "./contractServer.ts";

let activeServer: ContractServer | undefined;
const getServer = (): ContractServer => {
  if (activeServer === undefined) {
    throw new Error("Contract server not started");
  }
  return activeServer;
};

const TEST_USER_JWT = "eyJhbGciOiJSUzI1NiJ9.local.contract";
const TEST_PROJECT_ID = "prj_local_0001";
const TEST_ORG_ID = "org_local_0001";

/**
 * Recursively collect every `_tag` found anywhere in an Effect `Cause`
 * (including nested `.cause` / `.error` wrappers from the Alchemy engine).
 */
const collectErrorTags = (value: unknown, seen = new Set<unknown>()): string[] => {
  if (value === null || value === undefined || typeof value !== "object" || seen.has(value)) {
    return [];
  }
  seen.add(value);
  const tags: string[] = [];
  const rec = value as Record<string, unknown>;
  if (typeof rec._tag === "string") {
    tags.push(rec._tag);
  }
  if (Array.isArray(rec.reasons)) {
    for (const reason of rec.reasons) {
      tags.push(...collectErrorTags(reason, seen));
    }
  }
  for (const key of ["error", "defect", "cause", "errors"]) {
    const child = rec[key];
    if (Array.isArray(child)) {
      for (const item of child) tags.push(...collectErrorTags(item, seen));
    } else if (child !== undefined) {
      tags.push(...collectErrorTags(child, seen));
    }
  }
  return tags;
};

const expectFailureTag = (exit: Exit.Exit<unknown, unknown>, expectedTag: string) => {
  expect(exit._tag).toBe("Failure");
  if (exit._tag === "Failure") {
    const tags = collectErrorTags(exit.cause);
    expect(tags).toContain(expectedTag);
  }
};

/**
 * Production auth wiring (`DaytonaV2.fromAuthProvider()` + `DaytonaV2Auth`)
 * driven by per-test environment variables pointing at the local contract server.
 */
const makeProductionAuthLayer = (getEnv: () => Record<string, string>) =>
  Layer.unwrap(
    Effect.sync(() => {
      const configLayer = ConfigProvider.layer(ConfigProvider.fromEnv({ env: getEnv() }));
      return DaytonaV2.fromAuthProvider().pipe(
        Layer.provideMerge(FetchHttpClient.layer),
        Layer.provideMerge(DaytonaV2.DaytonaV2Auth),
        Layer.provideMerge(AuthProvidersLive),
        Layer.provideMerge(ProfileStoreLive),
        Layer.provideMerge(CredentialsStoreLive),
        Layer.provideMerge(configLayer),
        Layer.provideMerge(PlatformServices),
        Layer.orDie,
      );
    }),
  );

const jwtAuthLayer = makeProductionAuthLayer(() => {
  const server = getServer();
  return {
    DAYTONA_JWT_TOKEN: TEST_USER_JWT,
    DAYTONA_PROJECT_ID: TEST_PROJECT_ID,
    DAYTONA_ORGANIZATION_ID: TEST_ORG_ID,
    DAYTONA_V2_API_URL: server.url,
    DAYTONA_TOOLBOX_URL: server.toolboxUrl,
    DAYTONA_REGION: "earth",
  };
});

const apiKeyAuthLayer = makeProductionAuthLayer(() => {
  const server = getServer();
  return {
    DAYTONA_V2_API_KEY: "dtn_pk_local_contract_key",
    DAYTONA_V2_API_URL: server.url,
    DAYTONA_TOOLBOX_URL: server.toolboxUrl,
    DAYTONA_REGION: "earth",
  };
});

const orgKeyAuthLayer = makeProductionAuthLayer(() => {
  const server = getServer();
  return {
    DAYTONA_V2_API_KEY: "dtno_local_org_key",
    DAYTONA_ORGANIZATION_ID: TEST_ORG_ID,
    DAYTONA_V2_API_URL: server.url,
    DAYTONA_TOOLBOX_URL: server.toolboxUrl,
    DAYTONA_REGION: "earth",
  };
});

const providers = DaytonaV2.bareProviders().pipe(Layer.provideMerge(jwtAuthLayer), Layer.orDie);
const apiKeyProviders = DaytonaV2.bareProviders().pipe(
  Layer.provideMerge(apiKeyAuthLayer),
  Layer.orDie,
);
const orgKeyProviders = DaytonaV2.bareProviders().pipe(
  Layer.provideMerge(orgKeyAuthLayer),
  Layer.orDie,
);

const { test, beforeAll, afterAll } = Test.make({ providers });

const tags = ["local", "provider:daytona-v2"];

describe("DaytonaV2 contract", { tags }, () => {
  beforeAll(
    Effect.sync(() => {
      activeServer = startContractServer();
    }),
  );

  afterAll(
    Effect.sync(() => {
      activeServer?.close();
      activeServer = undefined;
    }),
  );
  test.provider(
    "Volume, Secret, Registry: create, no-op redeploy, update/replace, lookup, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const first = yield* stack.deploy(
          Effect.gen(function* () {
            const vol = yield* DaytonaV2.Volume("Data", { sizeGib: 10 });
            const sec = yield* DaytonaV2.Secret("ApiToken", {
              value: Redacted.make("secret-v1"),
              description: "initial token",
              allowedDomains: ["api.github.com"],
            });
            const reg = yield* DaytonaV2.Registry("Ghcr", {
              host: "ghcr.io",
              username: "octocat",
              password: Redacted.make("ghp_v1"),
            });
            return { vol, sec, reg };
          }),
        );

        expect(first.vol.status).toBe("ready");
        expect(first.vol.sizeGib).toBe(10);
        expect(first.sec.allowedDomains).toEqual(["api.github.com"]);
        expect(first.sec.valueHash.length).toBe(64);
        expect(first.reg.host).toBe("ghcr.io");
        expect(first.reg.username).toBe("octocat");

        // No-op redeploy preserves IDs
        const again = yield* stack.deploy(
          Effect.gen(function* () {
            const vol = yield* DaytonaV2.Volume("Data", { sizeGib: 10 });
            const sec = yield* DaytonaV2.Secret("ApiToken", {
              value: Redacted.make("secret-v1"),
              description: "initial token",
              allowedDomains: ["api.github.com"],
            });
            const reg = yield* DaytonaV2.Registry("Ghcr", {
              host: "ghcr.io",
              username: "octocat",
              password: Redacted.make("ghp_v1"),
            });
            return { vol, sec, reg };
          }),
        );
        expect(again.vol.volumeId).toBe(first.vol.volumeId);
        expect(again.sec.name).toBe(first.sec.name);

        // Update Secret & Registry in place; replace Volume on rename
        const updated = yield* stack.deploy(
          Effect.gen(function* () {
            const vol = yield* DaytonaV2.Volume("Data", {
              name: `${first.vol.name}-v2`,
              sizeGib: 20,
            });
            const sec = yield* DaytonaV2.Secret("ApiToken", {
              value: Redacted.make("secret-v2"),
              description: "rotated token",
              allowedDomains: ["api.github.com", "uploads.github.com"],
            });
            const reg = yield* DaytonaV2.Registry("Ghcr", {
              host: "ghcr.io",
              username: "octocat-bot",
              password: Redacted.make("ghp_v2"),
            });
            return { vol, sec, reg };
          }),
        );
        expect(updated.vol.volumeId).not.toBe(first.vol.volumeId);
        expect(updated.vol.sizeGib).toBe(20);
        expect(updated.sec.name).toBe(first.sec.name);
        expect(updated.sec.valueHash).not.toBe(first.sec.valueHash);
        expect(updated.sec.allowedDomains).toEqual(["api.github.com", "uploads.github.com"]);
        expect(updated.reg.username).toBe("octocat-bot");

        // Rotating a secret referenced by a bucket Volume must NOT replace the volume
        const bucketFirst = yield* stack.deploy(
          Effect.gen(function* () {
            const accessKey = yield* DaytonaV2.Secret("S3Access", {
              value: Redacted.make("AKIA_V1"),
              allowedDomains: ["s3.amazonaws.com"],
            });
            const secretKey = yield* DaytonaV2.Secret("S3Secret", {
              value: Redacted.make("SECRET_V1"),
              allowedDomains: ["s3.amazonaws.com"],
            });
            const bvol = yield* DaytonaV2.Volume("BucketVol", {
              type: "bucket",
              bucket: {
                name: "acme-datasets",
                region: "us-east-1",
                credentials: {
                  accessKeySecret: accessKey,
                  secretKeySecret: secretKey,
                },
              },
            });
            return { accessKey, secretKey, bvol };
          }),
        );

        const bucketRotated = yield* stack.deploy(
          Effect.gen(function* () {
            const accessKey = yield* DaytonaV2.Secret("S3Access", {
              value: Redacted.make("AKIA_V2"),
              allowedDomains: ["s3.amazonaws.com"],
            });
            const secretKey = yield* DaytonaV2.Secret("S3Secret", {
              value: Redacted.make("SECRET_V2"),
              allowedDomains: ["s3.amazonaws.com"],
            });
            const bvol = yield* DaytonaV2.Volume("BucketVol", {
              type: "bucket",
              bucket: {
                name: "acme-datasets",
                region: "us-east-1",
                credentials: {
                  accessKeySecret: accessKey,
                  secretKeySecret: secretKey,
                },
              },
            });
            return { accessKey, secretKey, bvol };
          }),
        );
        expect(bucketRotated.bvol.volumeId).toBe(bucketFirst.bvol.volumeId);
        expect(bucketRotated.accessKey.valueHash).not.toBe(bucketFirst.accessKey.valueHash);

        // Pre-existing foreign secret must fail with OwnedBySomeoneElse without issuing PUT
        const server = getServer();
        server.seedSecret("raced-secret", "original-foreign-value", ["api.example.com"]);
        const reqCountBeforeSecretProbe = server.stats.requests.length;
        const foreignSecStack = Core.scratchStack({ providers }, "DaytonaV2ForeignSecret");
        const foreignSecExit = yield* Effect.exit(
          foreignSecStack.deploy(
            DaytonaV2.Secret("Raced", {
              name: "raced-secret",
              value: Redacted.make("attempted-overwrite"),
              allowedDomains: ["evil.test"],
            }),
          ),
        );
        expectFailureTag(foreignSecExit, "OwnedBySomeoneElse");
        expect(
          server.stats.requests
            .slice(reqCountBeforeSecretProbe)
            .some((r) => r.method === "PUT" && r.path === "/secrets/raced-secret"),
        ).toBe(false);
        expect(server.getSecretValue("raced-secret")).toBe("original-foreign-value");

        // Declarative greenfield create-only race (when secret appears after read) must fail
        // with SecretAlreadyExists via If-None-Match: * and leave the foreign value untouched.
        const raceExit = yield* Effect.exit(
          DaytonaV2.ensureSecret({
            name: "raced-secret",
            value: Redacted.make("raced-overwrite"),
            allowedDomains: ["evil.test"],
            createOnly: true,
          }).pipe(Effect.provide(jwtAuthLayer)),
        );
        expectFailureTag(raceExit, "SecretAlreadyExists");
        expect(server.getSecretValue("raced-secret")).toBe("original-foreign-value");

        // Same-name Volume replacement must wait past intermediate `deleting` status before creating
        const delPollsBefore = server.stats.deletingVolumePolls;
        const replaceVolStack = Core.scratchStack({ providers }, "DaytonaV2SameNameReplaceVol");
        const v1 = yield* replaceVolStack.deploy(
          DaytonaV2.Volume("SameNameVol", { name: "recreated-vol", sizeGib: 10 }),
        );
        const v2 = yield* replaceVolStack.deploy(
          DaytonaV2.Volume("SameNameVol", { name: "recreated-vol", sizeGib: 20 }),
        );
        expect(v2.volumeId).not.toBe(v1.volumeId);
        expect(v2.sizeGib).toBe(20);
        expect(server.stats.deletingVolumePolls).toBeGreaterThan(delPollsBefore);
        yield* replaceVolStack.destroy();

        yield* stack.destroy();
      }),
    { tags, timeout: 60_000 },
  );

  test.provider(
    "Image (registry + Dockerfile with build context presigned upload) and Snapshot lifecycle",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const server = getServer();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "daytona-v2-ctx-" });
        yield* fs.writeFileString(
          path.join(tmpDir, "Dockerfile"),
          "FROM node:22-slim\nCOPY hello.txt /\n",
        );
        yield* fs.writeFileString(path.join(tmpDir, "hello.txt"), "hello from build context\n");

        const beforeBytes = server.stats.presignedPutBytes;
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const regImg = yield* DaytonaV2.Image("BaseImg", {
              image: "node:22-slim",
            });
            const ctxImg = yield* DaytonaV2.Image("CtxImg", {
              context: tmpDir,
            });
            const box = yield* DaytonaV2.Sandbox("SourceBox", {
              image: regImg,
            });
            const snap = yield* DaytonaV2.Snapshot("SourceSnap", {
              sandbox: box,
            });
            return { regImg, ctxImg, box, snap };
          }),
        );

        expect(deployed.regImg.status).toBe("ready");
        expect(deployed.ctxImg.status).toBe("ready");
        expect(server.stats.presignedPutBytes).toBeGreaterThan(beforeBytes);
        expect(deployed.snap.status).toBe("ready");
        expect(deployed.snap.sourceSandboxId).toBe(deployed.box.sandboxId);

        yield* stack.destroy();
      }).pipe(Effect.scoped, Effect.provide(PlatformServices)),
    { tags, timeout: 60_000 },
  );

  test.provider(
    "Sandbox with ETag retries (network policy + secrets), lifecycle transitions, SandboxPort, Reservation",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const server = getServer();
        const beforeNetRetries = server.stats.networkPolicyStaleRetries;
        const beforeSecRetries = server.stats.secretsStaleRetries;

        const first = yield* stack.deploy(
          Effect.gen(function* () {
            const vol = yield* DaytonaV2.Volume("WorkVol", { sizeGib: 10 });
            const sec = yield* DaytonaV2.Secret("BoxSecret", {
              value: Redacted.make("tok_123"),
              allowedDomains: ["api.openai.com"],
            });
            const box = yield* DaytonaV2.Sandbox("AppBox", {
              image: "node:22-slim",
              persistent: true,
              mounts: [{ volume: vol, path: "/workspace/data" }],
              labels: { tier: "api" },
              networkPolicy: {
                blockAll: true,
                allowDomains: ["api.openai.com"],
              },
              secrets: { OPENAI_API_KEY: sec },
              lifecyclePolicy: {
                idleExpiry: "15 minutes",
                onIdleTimeout: "stop",
                wakeOnRequest: true,
              },
              ports: [{ port: 3000, public: false }],
              state: "running",
            });
            const extraPort = yield* DaytonaV2.SandboxPort("MetricsPort", {
              sandbox: box,
              port: 9090,
              public: true,
            });
            const rsv = yield* DaytonaV2.Reservation("MacPool", {
              regionId: "reg_earth_0001",
              model: "m4-10c-16g",
              autoRenew: false,
            });
            return { vol, sec, box, extraPort, rsv };
          }),
        );

        expect(first.box.status).toBe("running");
        expect(first.box.labels).toMatchObject({ tier: "api" });
        expect(first.extraPort.port).toBe(9090);
        expect(first.extraPort.public).toBe(true);
        expect(first.rsv.status).toBe("active");
        // Verify the 412 STALE_SECRETS_REVISION ETag retry fired and succeeded on create.
        expect(server.stats.secretsStaleRetries).toBeGreaterThan(beforeSecRetries);

        // Update Sandbox in place: labels, network policy (triggers 412 ETag retry), lifecycle, state -> paused, SandboxPort stays intact!
        const paused = yield* stack.deploy(
          Effect.gen(function* () {
            const vol = yield* DaytonaV2.Volume("WorkVol", { sizeGib: 10 });
            const sec = yield* DaytonaV2.Secret("BoxSecret", {
              value: Redacted.make("tok_123"),
              allowedDomains: ["api.openai.com"],
            });
            const box = yield* DaytonaV2.Sandbox("AppBox", {
              image: "node:22-slim",
              persistent: true,
              mounts: [{ volume: vol, path: "/workspace/data" }],
              labels: { tier: "worker" },
              networkPolicy: {
                blockAll: true,
                allowDomains: ["api.openai.com", "api.github.com"],
              },
              secrets: { OPENAI_API_KEY: sec },
              lifecyclePolicy: {
                idleExpiry: "30 minutes",
                onIdleTimeout: "pause",
                wakeOnRequest: false,
              },
              ports: [{ port: 3000, public: true }],
              state: "paused",
            });
            const extraPort = yield* DaytonaV2.SandboxPort("MetricsPort", {
              sandbox: box,
              port: 9090,
              public: true,
            });
            const rsv = yield* DaytonaV2.Reservation("MacPool", {
              regionId: "reg_earth_0001",
              model: "m4-10c-16g",
              autoRenew: true,
            });
            return { vol, sec, box, extraPort, rsv };
          }),
        );

        expect(paused.box.sandboxId).toBe(first.box.sandboxId);
        expect(paused.box.status).toBe("paused");
        expect(paused.box.labels).toMatchObject({ tier: "worker" });
        expect(paused.extraPort.public).toBe(true);
        // Standalone SandboxPort 9090 must NOT have been deleted by Sandbox.syncPorts!
        expect(server.getSandboxPorts(first.box.sandboxId).some((p) => p.port === 9090)).toBe(true);
        expect(server.stats.networkPolicyStaleRetries).toBeGreaterThan(beforeNetRetries);

        // Removing previously declared lifecycle policy fields sends explicit `null` in PATCH
        yield* stack.deploy(
          Effect.gen(function* () {
            const vol = yield* DaytonaV2.Volume("WorkVol", { sizeGib: 10 });
            const sec = yield* DaytonaV2.Secret("BoxSecret", {
              value: Redacted.make("tok_123"),
              allowedDomains: ["api.openai.com"],
            });
            const box = yield* DaytonaV2.Sandbox("AppBox", {
              image: "node:22-slim",
              persistent: true,
              mounts: [{ volume: vol, path: "/workspace/data" }],
              labels: { tier: "worker" },
              networkPolicy: {
                blockAll: true,
                allowDomains: ["api.openai.com", "api.github.com"],
              },
              secrets: { OPENAI_API_KEY: sec },
              lifecyclePolicy: {
                idleExpiry: "30 minutes",
              },
              ports: [{ port: 3000, public: true }],
              state: "paused",
            });
            const extraPort = yield* DaytonaV2.SandboxPort("MetricsPort", {
              sandbox: box,
              port: 9090,
              public: true,
            });
            const rsv = yield* DaytonaV2.Reservation("MacPool", {
              regionId: "reg_earth_0001",
              model: "m4-10c-16g",
              autoRenew: true,
            });
            return { vol, sec, box, extraPort, rsv };
          }),
        );
        expect(server.stats.lastLifecyclePatch).toMatchObject({
          on_idle_timeout: null,
          wake_on_request: null,
        });

        // Exercise SandboxClient directly against the sandbox using a project API key
        const credsLayer = Layer.mergeAll(
          Credentials.fromApiKey({
            apiKey: Redacted.make("dtn_pk_local_contract_key"),
            apiBaseUrl: server.url,
            toolboxBaseUrl: server.toolboxUrl,
          }),
          FetchHttpClient.layer,
        ).pipe(Layer.orDie);
        const client = makeSandboxClient(
          {
            id: first.box.sandboxId,
            name: first.box.name,
            regionId: first.box.regionId,
            toolboxProxyUrl: first.box.toolboxProxyUrl,
          },
          (eff) => eff.pipe(Effect.provide(credsLayer)),
        );

        const execRes = yield* client.exec("echo hello-daytona-v2");
        expect(execRes.exitCode).toBe(0);
        expect(execRes.stdout).toContain("hello-daytona-v2");

        // Non-terminal process exercises chunked waitProcess polling (timed_out -> exited)
        const waitPollsBefore = server.stats.waitPolls;
        const slowRes = yield* client.exec("slow-exit");
        expect(slowRes.exitCode).toBe(0);
        expect(server.stats.waitPolls).toBeGreaterThanOrEqual(waitPollsBefore + 2);

        // Timed-out command must fail with ProcessTimedOut and send SIGKILL, never coerce null exitCode to 0!
        const signalsBefore = server.stats.processSignals;
        const timedOutExit = yield* Effect.exit(
          client.exec("timeout-me", { timeout: "50 millis" }),
        );
        expectFailureTag(timedOutExit, "DaytonaV2.ProcessTimedOut");
        expect(server.stats.processSignals).toBeGreaterThan(signalsBefore);

        // Non-persistent sandbox requesting state: "stopped" must fail cleanly before calling API
        const reqBeforeBadState = server.stats.requests.length;
        const badStateExit = yield* Effect.exit(
          stack.deploy(
            DaytonaV2.Sandbox("EphemeralStop", {
              image: "node:22-slim",
              persistent: false,
              state: "stopped",
            }),
          ),
        );
        expectFailureTag(badStateExit, "DaytonaV2.NonPersistentStateUnsupported");
        expect(
          server.stats.requests
            .slice(reqBeforeBadState)
            .some((r) => r.method === "POST" && r.path.startsWith("/sandboxes")),
        ).toBe(false);

        // Snapshot restore with unsupported props (persistent, image, class: "macos") must fail before calling API
        const reqBeforeBadSnap = server.stats.requests.length;
        const badSnapExit = yield* Effect.exit(
          stack.deploy(
            DaytonaV2.Sandbox("BadSnapRestore", {
              snapshot: "snp_does_not_matter",
              image: "node:22-slim",
              class: "macos",
              persistent: true,
            }),
          ),
        );
        expectFailureTag(badSnapExit, "DaytonaV2.SnapshotRestoreUnsupportedProps");
        expect(
          server.stats.requests
            .slice(reqBeforeBadSnap)
            .some((r) => r.method === "POST" && r.path === "/sandboxes/from-snapshot"),
        ).toBe(false);

        // Snapshot restore preserves inherited source secrets when `secrets` prop is omitted
        const snapStack = Core.scratchStack({ providers }, "DaytonaV2SnapSecrets");
        const snapRes = yield* snapStack.deploy(
          Effect.gen(function* () {
            const sec = yield* DaytonaV2.Secret("InheritedSec", {
              value: Redacted.make("inherited-val"),
              allowedDomains: ["api.example.com"],
            });
            const src = yield* DaytonaV2.Sandbox("SnapSource", {
              image: "node:22-slim",
              secrets: { INHERITED_KEY: sec },
            });
            const snap = yield* DaytonaV2.Snapshot("SnapWithSec", { sandbox: src });
            const restored = yield* DaytonaV2.Sandbox("SnapRestored", { snapshot: snap });
            return { src, snap, restored };
          }),
        );
        expect(server.getSandboxSecrets(snapRes.restored.sandboxId)).toEqual([
          { name: expect.any(String), env: "INHERITED_KEY" },
        ]);
        yield* snapStack.destroy();

        // Cold `--adopt` of an existing sandbox with already-exposed ports must succeed without PortAlreadyExposed
        const adoptBoxId = server.seedForeignSandbox("adopt-with-ports", {
          ports: [{ port: 8080, public: true }],
        });
        const adoptStack = Core.scratchStack({ providers }, "DaytonaV2AdoptPorts");
        const adoptedBox = yield* adoptStack.deploy(
          DaytonaV2.Sandbox("AdoptedBox", {
            name: "adopt-with-ports",
            image: "node:22-slim",
            ports: [{ port: 8080, public: true }],
          }).pipe(adopt(true)),
        );
        expect(adoptedBox.sandboxId).toBe(adoptBoxId);
        expect(adoptedBox.managedPorts).toEqual([8080]);
        yield* adoptStack.destroy();

        // Updating a Sandbox to claim a port already exposed by a standalone SandboxPort must fail
        // with PortAlreadyExposed and send ZERO port mutations.
        const reqBeforePortCollision = server.stats.requests.length;
        const portCollisionExit = yield* Effect.exit(
          stack.deploy(
            Effect.gen(function* () {
              const vol = yield* DaytonaV2.Volume("WorkVol", { sizeGib: 10 });
              const sec = yield* DaytonaV2.Secret("BoxSecret", {
                value: Redacted.make("tok_123"),
                allowedDomains: ["api.openai.com"],
              });
              const box = yield* DaytonaV2.Sandbox("AppBox", {
                image: "node:22-slim",
                persistent: true,
                mounts: [{ volume: vol, path: "/workspace/data" }],
                labels: { tier: "worker" },
                ports: [
                  { port: 3000, public: true },
                  { port: 9090, public: false },
                ],
                state: "paused",
              });
              const extraPort = yield* DaytonaV2.SandboxPort("MetricsPort", {
                sandbox: box,
                port: 9090,
                public: true,
              });
              const rsv = yield* DaytonaV2.Reservation("MacPool", {
                regionId: "reg_earth_0001",
                model: "m4-10c-16g",
                autoRenew: true,
              });
              return { vol, sec, box, extraPort, rsv };
            }),
          ),
        );
        expectFailureTag(portCollisionExit, "DaytonaV2.PortAlreadyExposed");
        expect(
          server.stats.requests
            .slice(reqBeforePortCollision)
            .some((r) => r.method === "PUT" && r.path.includes("/ports/9090")),
        ).toBe(false);

        yield* client.files.write("/workspace/note.txt", "contract-ok");
        const content = yield* client.files.readText("/workspace/note.txt");
        expect(content).toBe("contract-ok");
        const listed = yield* client.files.list("/workspace");
        expect(listed.some((e) => e.name === "note.txt")).toBe(true);
        yield* client.files.remove("/workspace/note.txt");

        const tcpPort = yield* client.getTcpPort(3000);
        const previewRes = yield* tcpPort.fetch(HttpClientRequest.get("/health"));
        const previewJson = (yield* previewRes.json) as {
          sandboxId: string;
          port: number;
          path: string;
        };
        expect(previewJson.sandboxId).toBe(first.box.sandboxId);
        expect(previewJson.port).toBe(3000);
        expect(previewJson.path).toBe("/health");

        yield* stack.destroy();
      }),
    { tags, timeout: 60_000 },
  );

  test.provider(
    "Organization, Project, Roles, ServiceAccounts, API Keys, OTel, Webhooks, Regions & Tokens",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const org = yield* DaytonaV2.Organization("AcmeOrg", {
              name: "Acme Local",
              previewWarningDisabled: true,
            });
            const role = yield* DaytonaV2.OrganizationRole("SandboxDev", {
              organization: org,
              name: "Sandbox Dev",
              description: "Manage sandboxes",
              organizationPermissions: [],
              projectPermissions: ["read:sandboxes", "write:sandboxes"],
            });
            const sa = yield* DaytonaV2.ServiceAccount("CiBot", {
              organization: org,
              name: "ci-bot",
              description: "CI deployer",
              roles: [role.roleId],
            });
            const inv = yield* DaytonaV2.OrganizationInvitation("AliceInvite", {
              organization: org,
              email: "alice@example.com",
              roles: [role.roleId],
            });
            const otel = yield* DaytonaV2.OrganizationOtelConfig("Otel", {
              organization: org,
              endpoint: "https://otel.example.com/v1/traces",
              headers: { authorization: "Bearer test" },
            });
            const hooks = yield* DaytonaV2.Webhooks("Hooks", {
              organization: org,
            });
            const orgKey = yield* DaytonaV2.OrgApiKey("AuditKey", {
              organization: org,
              permissions: ["read:audit"],
            });
            const proj = yield* DaytonaV2.Project("Staging", {
              organization: org,
              name: "staging",
            });
            const projSa = yield* DaytonaV2.ProjectServiceAccount("StagingBot", {
              project: proj,
              serviceAccount: sa,
            });
            const projKey = yield* DaytonaV2.ProjectApiKey("StagingKey", {
              project: proj,
              permissions: ["read:sandboxes", "write:sandboxes"],
              syncToV0: true,
            });
            const region = yield* DaytonaV2.Region("PrivateUs", {
              organization: org,
              name: "private-us",
              parentRegionId: "reg_earth_0001",
            });
            const regTok = yield* DaytonaV2.RegionRegistrationToken("RunnerReg", {
              organization: org,
              region,
            });
            const proxyTok = yield* DaytonaV2.RegionProxyToken("ProxyTok", {
              organization: org,
              region,
            });
            return {
              org,
              role,
              sa,
              inv,
              otel,
              hooks,
              orgKey,
              proj,
              projSa,
              projKey,
              region,
              regTok,
              proxyTok,
            };
          }),
        );

        expect(deployed.org.name).toBe("Acme Local");
        expect(deployed.role.projectPermissions).toEqual(["read:sandboxes", "write:sandboxes"]);
        expect(deployed.sa.name).toBe("ci-bot");
        expect(deployed.inv.email).toBe("alice@example.com");
        expect(deployed.inv.roles).toEqual([deployed.role.roleId]);
        expect(deployed.otel.endpoint).toBe("https://otel.example.com/v1/traces");
        expect(deployed.otel.headerNames).toEqual(["authorization"]);
        expect(deployed.hooks.initialized).toBe(true);
        expect(deployed.hooks.orgId).toBe(deployed.org.orgId);
        expect(deployed.orgKey.permissions).toEqual(["read:audit"]);
        expect(Redacted.value(deployed.orgKey.token)).toContain("dtno_");
        expect(deployed.proj.name).toBe("staging");
        expect(deployed.projSa.serviceAccountId).toBe(deployed.sa.serviceAccountId);
        expect(deployed.projSa.name).toBe("ci-bot");
        expect(deployed.projKey.syncToV0).toBe(true);
        expect(deployed.projKey.permissions).toEqual(["read:sandboxes", "write:sandboxes"]);
        expect(Redacted.value(deployed.projKey.token)).toContain("dtn_pk_");
        expect(deployed.region.name).toBe("private-us");
        expect(Redacted.value(deployed.regTok.token)).toContain("regtok_");
        expect(Redacted.value(deployed.proxyTok.token)).toContain("prxtok_");

        // Declaring an existing foreign Organization without --adopt must fail with OwnedBySomeoneElse
        // and send zero mutating requests against the organization.
        const server = getServer();
        const reqBeforeForeign = server.stats.requests.length;
        const foreignProbe = Core.scratchStack({ providers }, "DaytonaV2ForeignOrgProbe");
        const foreignExit = yield* Effect.exit(
          foreignProbe.deploy(
            DaytonaV2.Organization("Foreign", {
              name: "Existing Foreign Org",
            }),
          ),
        );
        expectFailureTag(foreignExit, "OwnedBySomeoneElse");
        expect(
          server.stats.requests
            .slice(reqBeforeForeign)
            .some(
              (r) =>
                (r.method === "POST" && r.path === "/orgs") ||
                (r.method === "PATCH" && r.path === "/orgs/org_foreign_0001"),
            ),
        ).toBe(false);

        // API-key profiles can deploy data-plane resources (e.g. Volume) while failing fast with
        // UserSessionRequired on user_jwt-only control-plane resources (e.g. Organization).
        const apiKeyDataStack = Core.scratchStack(
          { providers: apiKeyProviders },
          "DaytonaV2ApiKeyDataPlane",
        );
        const apiKeyVol = yield* apiKeyDataStack.deploy(
          DaytonaV2.Volume("ApiKeyVol", { sizeGib: 5 }),
        );
        expect(apiKeyVol.status).toBe("ready");
        yield* apiKeyDataStack.destroy();

        const reqBeforeApiKeyOrg = server.stats.requests.length;
        const apiKeyOrgStack = Core.scratchStack(
          { providers: apiKeyProviders },
          "DaytonaV2ApiKeyControlPlane",
        );
        const apiKeyOrgExit = yield* Effect.exit(
          apiKeyOrgStack.deploy(
            DaytonaV2.Organization("BlockedOrg", {
              name: "Should Fail Fast",
            }),
          ),
        );
        expectFailureTag(apiKeyOrgExit, "DaytonaV2.UserSessionRequired");
        expect(
          server.stats.requests
            .slice(reqBeforeApiKeyOrg)
            .some((r) => r.method === "POST" && r.path === "/orgs"),
        ).toBe(false);

        // Vanished saved-ID Project update must NOT adopt or mutate a foreign same-name project
        const vanishProjStack = Core.scratchStack({ providers }, "DaytonaV2VanishedProj");
        const origProj = yield* vanishProjStack.deploy(
          DaytonaV2.Project("NamedProj", {
            organization: { orgId: deployed.org.orgId },
            name: "shared-explicit-project",
          }),
        );
        // Simulate external deletion + foreign replacement with the same name
        server.deleteProjectById(origProj.projectId);
        const foreignProjId = server.seedForeignProject(
          deployed.org.orgId,
          "shared-explicit-project",
        );
        const reqBeforeVanish = server.stats.requests.length;
        const vanishExit = yield* Effect.exit(
          vanishProjStack.deploy(
            DaytonaV2.Project("NamedProj", {
              organization: { orgId: deployed.org.orgId },
              name: "shared-explicit-project",
              monthlyBudgetCents: 99999,
            }),
          ),
        );
        expectFailureTag(vanishExit, "Conflict");
        expect(
          server.stats.requests
            .slice(reqBeforeVanish)
            .some(
              (r) =>
                (r.method === "PATCH" || r.method === "PUT") &&
                r.path.includes(`/projects/${foreignProjId}`),
            ),
        ).toBe(false);

        // Control-plane ProjectApiKey management under JWT must NOT require a data-plane token exchange
        const exchangesBeforeKey = server.stats.tokenExchanges;
        const keyOnlyStack = Core.scratchStack({ providers }, "DaytonaV2KeyNoExchange");
        const mintedStandalone = yield* keyOnlyStack.deploy(
          DaytonaV2.ProjectApiKey("NoExchangeKey", {
            project: { projectId: deployed.proj.projectId },
            permissions: ["read:sandboxes"],
            syncToV0: false,
          }),
        );
        expect(Redacted.value(mintedStandalone.token)).toContain("dtn_pk_");
        expect(server.stats.tokenExchanges).toBe(exchangesBeforeKey);
        yield* keyOnlyStack.destroy();

        // Organization API key (`dtn_ok_...`) with DAYTONA_ORGANIZATION_ID can manage Regions and Region tokens
        // without calling project-key-only GET /api-keys/current.
        const reqBeforeOrgKey = server.stats.requests.length;
        const orgKeyStack = Core.scratchStack({ providers: orgKeyProviders }, "DaytonaV2OrgKey");
        const orgKeyDeployed = yield* orgKeyStack.deploy(
          Effect.gen(function* () {
            const reg = yield* DaytonaV2.Region("OrgKeyRegion", {
              name: "org-key-region",
              parentRegionId: "reg_earth_0001",
            });
            const regTok = yield* DaytonaV2.RegionRegistrationToken("OrgKeyRegTok", {
              region: reg,
            });
            const proxyTok = yield* DaytonaV2.RegionProxyToken("OrgKeyProxyTok", {
              region: reg,
            });
            return { reg, regTok, proxyTok };
          }),
        );
        expect(orgKeyDeployed.reg.name).toBe("org-key-region");
        expect(Redacted.value(orgKeyDeployed.regTok.token)).toContain("regtok_");
        expect(Redacted.value(orgKeyDeployed.proxyTok.token)).toContain("prxtok_");
        expect(
          server.stats.requests.slice(reqBeforeOrgKey).some((r) => r.path === "/api-keys/current"),
        ).toBe(false);
        yield* orgKeyStack.destroy();

        // OrganizationMember captures prior roles, refuses upgrading to removeOnDestroy without adopt(true),
        // and restores original roles on destroy.
        const memStack = Core.scratchStack({ providers }, "DaytonaV2MemberRestore");
        const managedMem = yield* memStack.deploy(
          DaytonaV2.OrganizationMember("Alice", {
            userId: "usr_alice",
            roles: ["developer"],
          }),
        );
        expect(managedMem.roles).toEqual(["developer"]);
        expect(server.getOrgMemberRoles("org_local_0001", "usr_alice")).toEqual(["developer"]);
        const escalateExit = yield* Effect.exit(
          memStack.deploy(
            DaytonaV2.OrganizationMember("Alice", {
              userId: "usr_alice",
              roles: ["developer"],
              removeOnDestroy: true,
            }),
          ),
        );
        expectFailureTag(escalateExit, "OwnedBySomeoneElse");
        expect(server.getOrgMemberRoles("org_local_0001", "usr_alice")).toEqual(["developer"]);

        // Fresh restore-only deploy: refusal holds when `roles` is an unresolved upstream Output
        const freshUnresolvedRolesStack = Core.scratchStack(
          { providers },
          "DaytonaV2MemberUnresolvedRoles",
        );
        yield* freshUnresolvedRolesStack.deploy(
          DaytonaV2.OrganizationMember("Alice", {
            userId: "usr_alice",
            roles: ["developer"],
          }),
        );
        const escalateUnresolvedExit = yield* Effect.exit(
          freshUnresolvedRolesStack.deploy(
            Effect.gen(function* () {
              const dynRole = yield* DaytonaV2.OrganizationRole("DynMemberRole", {
                name: "Dyn Member Role",
                projectPermissions: ["read:sandboxes"],
              });
              return yield* DaytonaV2.OrganizationMember("Alice", {
                userId: "usr_alice",
                roles: [dynRole.roleId],
                removeOnDestroy: true,
              });
            }),
          ),
        );
        expectFailureTag(escalateUnresolvedExit, "OwnedBySomeoneElse");
        expect(server.getOrgMemberRoles("org_local_0001", "usr_alice")).toEqual(["developer"]);
        yield* freshUnresolvedRolesStack.destroy();

        // Fresh restore-only deploy: refusal also holds when `removeOnDestroy` itself is an unresolved Output
        const freshUnresolvedFlagStack = Core.scratchStack(
          { providers },
          "DaytonaV2MemberUnresolvedFlag",
        );
        yield* freshUnresolvedFlagStack.deploy(
          DaytonaV2.OrganizationMember("Alice", {
            userId: "usr_alice",
            roles: ["developer"],
          }),
        );
        const escalateFlagExit = yield* Effect.exit(
          freshUnresolvedFlagStack.deploy(
            Effect.gen(function* () {
              const flagRole = yield* DaytonaV2.OrganizationRole("FlagRole", {
                name: "Flag Role",
                projectPermissions: ["read:sandboxes"],
              });
              return yield* DaytonaV2.OrganizationMember("Alice", {
                userId: "usr_alice",
                roles: ["developer"],
                removeOnDestroy: flagRole.roleId.pipe(Output.map(() => true)),
              });
            }),
          ),
        );
        expectFailureTag(escalateFlagExit, "OwnedBySomeoneElse");
        expect(server.getOrgMemberRoles("org_local_0001", "usr_alice")).toEqual(["developer"]);
        yield* freshUnresolvedFlagStack.destroy();

        // Upgrading with resource-scoped `.pipe(adopt(true), retain())` succeeds AND preserves
        // originalRoles ("viewer") even though `retain()` skips delete-first cleanup; switching
        // back to restore-only before destroy restores Alice's original "viewer" role.
        const adoptedMem = yield* memStack.deploy(
          DaytonaV2.OrganizationMember("Alice", {
            userId: "usr_alice",
            roles: ["developer"],
            removeOnDestroy: true,
          }).pipe(adopt(true), retain()),
        );
        expect(adoptedMem.removeOnDestroy).toBe(true);
        expect(adoptedMem.originalRoles).toEqual(["viewer"]);
        expect(server.getOrgMemberRoles("org_local_0001", "usr_alice")).toEqual(["developer"]);

        yield* memStack.deploy(
          DaytonaV2.OrganizationMember("Alice", {
            userId: "usr_alice",
            roles: ["developer"],
            removeOnDestroy: false,
          }),
        );
        yield* memStack.destroy();
        expect(server.getOrgMemberRoles("org_local_0001", "usr_alice")).toEqual(["viewer"]);

        yield* stack.destroy();
      }),
    { tags, timeout: 60_000 },
  );

  test.provider(
    "Resource.lookup resolves Volume, Secret, Registry, Image, Snapshot, Sandbox, Project, Organization",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const vol = yield* DaytonaV2.Volume("LookupVol", { sizeGib: 10 });
            const sec = yield* DaytonaV2.Secret("LookupSec", {
              value: Redacted.make("lookup-secret"),
              allowedDomains: ["example.com"],
            });
            const reg = yield* DaytonaV2.Registry("LookupReg", {
              host: "registry.lookup.test",
              username: "reader",
              password: Redacted.make("pw"),
            });
            const img = yield* DaytonaV2.Image("LookupImg", { image: "alpine:3.20" });
            const box = yield* DaytonaV2.Sandbox("LookupBox", { image: img });
            const snap = yield* DaytonaV2.Snapshot("LookupSnap", { sandbox: box });
            const org = yield* DaytonaV2.Organization("LookupOrg", { name: "Lookup Org" });
            const proj = yield* DaytonaV2.Project("LookupProj", {
              organization: org,
              name: "lookup-proj",
            });
            return { vol, sec, reg, img, box, snap, org, proj };
          }),
        );

        const probe = Core.scratchStack({ providers }, "DaytonaV2LookupProbe");
        const plan = yield* probe.plan(
          Effect.gen(function* () {
            const vol = DaytonaV2.Volume.lookup({ id: deployed.vol.volumeId });
            const sec = DaytonaV2.Secret.lookup({ name: deployed.sec.name });
            const reg = DaytonaV2.Registry.lookup({ host: deployed.reg.host });
            const img = DaytonaV2.Image.lookup({ id: deployed.img.imageId });
            const box = DaytonaV2.Sandbox.lookup({ id: deployed.box.sandboxId });
            const snap = DaytonaV2.Snapshot.lookup({ id: deployed.snap.snapshotId });
            const org = DaytonaV2.Organization.lookup({ id: deployed.org.orgId });
            const proj = DaytonaV2.Project.lookup({ id: deployed.proj.projectId });
            // Wire every looked-up attribute into a planned-only registry password/username so the
            // engine resolves every lookup at plan time without writing anything.
            return yield* DaytonaV2.Registry("Probe", {
              host: "probe.invalid",
              username: Output.interpolate`${vol.volumeId}|${sec.name}|${reg.host}|${img.imageId}|${box.sandboxId}|${snap.snapshotId}|${org.orgId}|${proj.projectId}`,
              password: Redacted.make("probe"),
            });
          }),
        );

        const node = plan.resources["Probe"] as { props: { username: string } };
        expect(node.props.username).toBe(
          [
            deployed.vol.volumeId,
            deployed.sec.name,
            deployed.reg.host,
            deployed.img.imageId,
            deployed.box.sandboxId,
            deployed.snap.snapshotId,
            deployed.org.orgId,
            deployed.proj.projectId,
          ].join("|"),
        );

        yield* stack.destroy();
      }),
    { tags, timeout: 60_000 },
  );

  test.provider(
    "Runtime bindings mint scoped ProjectApiKey/OrgApiKey and execute against Daytona v2 API",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const capturedBindings = new Map<string, Output.Output<unknown>>();
        const runtimeEnv = new Map<string, unknown>();

        const hostContext = RuntimeContext.of({
          Type: "TestHost",
          id: "TestWorker",
          env: {},
          set: (key, output) =>
            Effect.sync(() => {
              capturedBindings.set(key, output);
              return key;
            }),
          get: <T>(key: string) => Effect.sync(() => runtimeEnv.get(key) as T | undefined),
        });

        const hostLayer = Layer.succeed(RuntimeContext, hostContext);

        const bindingsLayer = Layer.mergeAll(
          DaytonaV2.CreateVolumeHttp,
          DaytonaV2.CreateSecretHttp,
          DaytonaV2.CreateImageHttp,
          DaytonaV2.CreateSnapshotHttp,
          DaytonaV2.CreateSandboxHttp,
          DaytonaV2.ConnectSandboxHttp,
          DaytonaV2.ReadOrganizationHttp,
          DaytonaV2.ReadUsageHttp,
          DaytonaV2.MigrateV0Http,
        );

        let clients:
          | {
              vol: DaytonaV2.CreateVolumeClient;
              sec: DaytonaV2.CreateSecretClient;
              img: DaytonaV2.CreateImageClient;
              snap: DaytonaV2.CreateSnapshotClient;
              sbx: DaytonaV2.CreateSandboxClient;
              conn: DaytonaV2.ConnectedSandbox;
              org: DaytonaV2.ReadOrganizationClient;
              usage: DaytonaV2.ReadUsageClient;
              migrate: DaytonaV2.MigrateV0Client;
            }
          | undefined;

        const server = getServer();
        const keysBefore = new Set(server.getProjectApiKeys().map((k) => k.id));

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const targetBox = yield* DaytonaV2.Sandbox("TargetBox", { image: "node:22-slim" });
            const vol = yield* DaytonaV2.CreateVolume({ prefix: "rt-" });
            const sec = yield* DaytonaV2.CreateSecret({ prefix: "rt-" });
            const img = yield* DaytonaV2.CreateImage({ prefix: "rt-" });
            const snap = yield* DaytonaV2.CreateSnapshot({ prefix: "rt-" });
            const sbx = yield* DaytonaV2.CreateSandbox(undefined, { prefix: "rt-" });
            const conn = yield* DaytonaV2.ConnectSandbox(targetBox);
            const org = yield* DaytonaV2.ReadOrganization();
            const usage = yield* DaytonaV2.ReadUsage();
            const migrate = yield* DaytonaV2.MigrateV0();
            clients = { vol, sec, img, snap, sbx, conn, org, usage, migrate };
            return {
              targetBox,
              env: Object.fromEntries(capturedBindings.entries()),
            };
          }).pipe(Effect.provide(bindingsLayer), Effect.provide(hostLayer)),
        );

        // Every runtime-binding-minted ProjectApiKey must explicitly opt out of v0 sync (`syncToV0: false`)
        // and carry explicit scoped permissions.
        const mintedKeys = server.getProjectApiKeys().filter((k) => !keysBefore.has(k.id));
        expect(mintedKeys.length).toBeGreaterThan(0);
        for (const key of mintedKeys) {
          expect(key.sync_to_v0).toBe(false);
          expect(key.project_permissions.length).toBeGreaterThan(0);
        }

        for (const [k, v] of Object.entries(deployed.env)) {
          runtimeEnv.set(k, v);
        }

        // Now execute every bound runtime client using only the minted keys in RuntimeContext!
        const runRuntime = <A, E>(eff: Effect.Effect<A, E, RuntimeContext>) =>
          eff.pipe(Effect.provideService(RuntimeContext, hostContext));

        const rtVol = yield* runRuntime(clients!.vol.getOrCreate({ name: "rt-cache", sizeGib: 5 }));
        expect(rtVol.name).toBe("rt-cache");
        // Verify 410 Gone fallback to /volumes/search works for list()
        const rtVolList = yield* runRuntime(clients!.vol.list());
        expect(rtVolList.some((v) => v.volumeId === rtVol.volumeId)).toBe(true);
        yield* runRuntime(clients!.vol.delete(rtVol.volumeId));

        // Verify prefix guard rejects out-of-prefix names with NameOutsidePrefix on create, delete, and buildLogsUrl
        const badVolExit = yield* Effect.exit(
          runRuntime(clients!.vol.getOrCreate({ name: "outside-prefix" })),
        );
        expectFailureTag(badVolExit, "DaytonaV2.NameOutsidePrefix");
        const badDelSecExit = yield* Effect.exit(runRuntime(clients!.sec.delete("outside-prefix")));
        expectFailureTag(badDelSecExit, "DaytonaV2.NameOutsidePrefix");

        const rtSec = yield* runRuntime(
          clients!.sec.set({
            name: "rt-token",
            value: Redacted.make("runtime-secret"),
            allowedDomains: ["api.example.com"],
          }),
        );
        expect(rtSec.name).toBe("rt-token");
        // Verify 410 Gone fallback to /secrets/search works for list()
        const rtSecList = yield* runRuntime(clients!.sec.list());
        expect(rtSecList.some((s) => s.name === "rt-token")).toBe(true);
        yield* runRuntime(clients!.sec.delete("rt-token"));

        const rtImg = yield* runRuntime(
          clients!.img.create({ name: "rt-alpine", image: "alpine:3.20" }),
        );
        expect(rtImg.name).toBe("rt-alpine");
        // Verify 410 Gone fallback to /images/search works for list()
        const rtImgList = yield* runRuntime(clients!.img.list());
        expect(rtImgList.some((i) => i.imageId === rtImg.imageId)).toBe(true);
        const badLogsExit = yield* Effect.exit(
          runRuntime(clients!.img.buildLogsUrl("outside-image")),
        );
        expectFailureTag(badLogsExit, "DaytonaV2.NameOutsidePrefix");
        yield* runRuntime(clients!.img.delete(rtImg.imageId));

        const rtBox = yield* runRuntime(
          clients!.sbx.create({ name: "rt-worker", image: "node:22-slim" }),
        );
        // Prefix-scoped sandbox handle must also enforce prefix on forkSandbox()
        const badForkExit = yield* Effect.exit(
          runRuntime(rtBox.forkSandbox({ body: { name: "outside-prefix-fork" } })),
        );
        expectFailureTag(badForkExit, "DaytonaV2.NameOutsidePrefix");
        const rtExec = yield* runRuntime(rtBox.exec("echo runtime-sbx-ok"));
        expect(rtExec.stdout).toContain("runtime-sbx-ok");
        const listedBoxes = yield* runRuntime(clients!.sbx.list());
        expect(listedBoxes.some((b) => b.id === rtBox.sandboxId)).toBe(true);
        expect(listedBoxes.some((b) => b.id === deployed.targetBox.sandboxId)).toBe(false);
        const badGetBoxExit = yield* Effect.exit(
          runRuntime(clients!.sbx.get(deployed.targetBox.sandboxId)),
        );
        expectFailureTag(badGetBoxExit, "DaytonaV2.NameOutsidePrefix");
        const badDelBoxExit = yield* Effect.exit(
          runRuntime(clients!.sbx.delete(deployed.targetBox.sandboxId)),
        );
        expectFailureTag(badDelBoxExit, "DaytonaV2.NameOutsidePrefix");
        const badEventsExit = yield* Effect.exit(
          runRuntime(
            Effect.scoped(
              clients!.sbx.connectEvents({
                initialSubscriptions: [{ id: deployed.targetBox.sandboxId }],
              }),
            ),
          ),
        );
        expectFailureTag(badEventsExit, "DaytonaV2.NameOutsidePrefix");
        const rtSnap = yield* runRuntime(
          clients!.snap.capture({ sandboxId: rtBox.sandboxId, name: "rt-checkpoint" }),
        );
        expect(rtSnap.name).toBe("rt-checkpoint");
        // Verify 410 Gone fallback to /snapshots/search works for list()
        const rtSnapList = yield* runRuntime(clients!.snap.list());
        expect(rtSnapList.some((s) => s.snapshotId === rtSnap.snapshotId)).toBe(true);
        yield* runRuntime(clients!.snap.delete(rtSnap.snapshotId));
        yield* runRuntime(clients!.sbx.delete(rtBox.sandboxId));

        const connExec = yield* runRuntime(clients!.conn.exec("echo connected-ok"));
        expect(connExec.stdout).toContain("connected-ok");

        // ReadOrganization uses an org_key and calls org_key-supported endpoints
        const auditLogs = yield* runRuntime(clients!.org.listAuditLogs({ limit: 10 }));
        expect(auditLogs.audit_logs.length).toBeGreaterThan(0);
        const orgRegions = yield* runRuntime(clients!.org.listOrganizationRegions());
        expect(Array.isArray(orgRegions.regions)).toBe(true);

        // ReadUsage uses an api_key and calls api_key-supported endpoints
        const budget = yield* runRuntime(clients!.usage.getUsageBudget());
        expect(budget.monthly_limit_cents).toBe(50000);
        const publicRegions = yield* runRuntime(clients!.usage.listRegions());
        expect(publicRegions.regions.length).toBeGreaterThan(0);

        const migSummary = yield* runRuntime(clients!.migrate.getV0MigrationSummary());
        expect(migSummary.sandboxes_imported).toBe(3);

        // Verify strict wire protocol invariants across the whole contract run:
        // 1. JWT profile exchanged user_jwt for a platform_token via POST /auth/token.
        // 2. JWT profile never hit api_key-only GET /api-keys/current.
        // 3. Nothing ever called the retired GET /sandboxes endpoint (410 Gone).
        expect(server.stats.tokenExchanges).toBeGreaterThan(0);
        expect(
          server.stats.requests.some(
            (r) => r.path === "/api-keys/current" && r.tokenKind !== "api_key",
          ),
        ).toBe(false);
        expect(
          server.stats.requests.some((r) => r.method === "GET" && r.path === "/sandboxes"),
        ).toBe(false);

        yield* stack.destroy();
      }),
    { tags, timeout: 60_000 },
  );
});
