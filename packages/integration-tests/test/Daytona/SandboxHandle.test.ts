import * as Daytona from "@alchemy.run/daytona";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import HandleHost from "./fixtures/handle/host.ts";
import { HandleTarget, PREVIEW_PORT } from "./fixtures/handle/resources.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Daytona.providers(),
});

/**
 * Run one host scenario: start it once, then poll for its result. A scenario
 * creates and deletes sandboxes, so neither its start nor its test is retried
 * (`retry: 0`); only the wait for a fresh preview URL to serve is. The host
 * also refuses a second start while a run is going.
 */
const runScenario = (base: string, name: string) =>
  Effect.gen(function* () {
    const raw = yield* HttpClient.HttpClient;
    const client = HttpClient.filterStatusOk(raw);
    const at = (path: string) => new URL(path, base).toString();
    yield* client
      .get(base)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }));
    // 202 starts the scenario; 409 means it is already running, so poll that one.
    const start = yield* raw.get(at(`/start/${name}`));
    if (start.status !== 202 && start.status !== 409) {
      return yield* Effect.die(
        new Error(`starting ${name} answered ${start.status}: ${yield* start.text}`),
      );
    }
    const job = (yield* client.get(at(`/result/${name}`)).pipe(
      Effect.flatMap((r) => r.json),
      Effect.repeat({
        schedule: Schedule.spaced("3 seconds"),
        until: (r) => (r as { done?: boolean }).done === true,
        times: 50,
      }),
    )) as { done: boolean; value?: Record<string, unknown>; error?: string };
    if (job.error !== undefined)
      return yield* Effect.die(new Error(`${name} failed:\n${job.error}`));
    if (!job.done) return yield* Effect.die(new Error(`${name} didn't finish in time`));
    return job.value ?? {};
  });

// The host mints its keys at deploy, which needs a signed-in profile.
const Stack = Alchemy.Stack(
  "DaytonaSandboxHandleStack",
  { providers: Daytona.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const target = yield* HandleTarget;
    const host = yield* HandleHost;
    return { url: host.url.as<string>(), targetId: target.sandboxId.as<string>() };
  }),
);

const deployed = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

describe("Daytona sandbox handle", { tags: ["provider:daytona", "live"] }, () => {
  test(
    "previews: a port handle, a token-gated preview URL, an access token, signed links and revoke, a public port",
    Effect.gen(function* () {
      const { url, targetId } = yield* deployed;
      const result = yield* runScenario(url, "previews");
      expect(result).toMatchObject({
        viaPort: "fx-preview /hello?x=1",
        withToken: "fx-preview /raw",
        anonymousServed: false,
        exposedPublic: false,
        exposedUrl: true,
        listed: true,
        accessOperations: [],
        accessPorts: [PREVIEW_PORT],
        accessTokenType: "Bearer",
        withAccessToken: "fx-preview /bearer",
        viaSigned: "fx-preview /",
        signedExpiresInFuture: true,
        signedHostHidesSandboxId: true,
        // A revoked signed link no longer resolves.
        afterRevokeStatus: 404,
        afterRevokeServed: false,
        openedPublic: true,
        viaPublic: "fx-preview /",
        listedAfterDelete: false,
      });
      expect(targetId).toBeTypeOf("string");
    }),
    { timeout: 180_000, retry: 0 },
  );

  test(
    "signed file URL downloads the file; access token, logs, idle reset and network policy read",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      const result = yield* runScenario(url, "handle");
      expect(result).toMatchObject({
        signedMethod: "GET",
        signedPath: "/tmp/fx-handle-signed.txt",
        download: { status: 200 },
        accessOperations: ["toolbox:exec"],
        accessPorts: null,
        accessTokenType: "Bearer",
        logsType: "string",
        consoleLogsType: "string",
        idleId: true,
        idleSource: "api",
        idleActivityAt: "string",
        policyETag: "string",
        policyRevision: "number",
      });
      expect((result.download as { body: string }).body).toMatch(/^signed /);
    }),
    { timeout: 180_000, retry: 0 },
  );

  test(
    "info, system metrics, runtime env and Docker status",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      const result = yield* runScenario(url, "info");
      expect(result.version).toBeTypeOf("string");
      expect(result.workDir).toBeTypeOf("string");
      expect(result.toolboxVersion).toBeTypeOf("string");
      expect(result.cpuCount).toBeGreaterThan(0);
      expect(result.cpuUtilization).toBeGreaterThanOrEqual(0);
      expect(result.cpuUtilization).toBeLessThanOrEqual(1);
      expect(result.memoryTotalBytes).toBeGreaterThan(0);
      expect(result.memoryUsageBytes).toBeGreaterThan(0);
      expect(result.diskTotalBytes).toBeGreaterThan(0);
      expect(Number.isNaN(Date.parse(result.timestamp as string))).toBe(false);
      expect(result.envSet).toMatch(/^env-/);
      expect(result.envUnset).toEqual({ exitCode: 1, stdout: "" });
      expect([
        "not_present",
        "disabled",
        "unmanaged",
        "deferred",
        "starting",
        "ready",
        "failed",
        "unsupported",
      ]).toContain(result.dockerState);
      expect(["none", "daemon", "entrypoint"]).toContain(result.dockerOwner);
    }),
    { timeout: 180_000, retry: 0 },
  );

  test(
    "labels, network policy, lifecycle policy and signing-key rotation on a runtime sandbox",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      const result = yield* runScenario(url, "policies");
      expect(result).toMatchObject({
        setLabels: { fx: "after", extra: "1" },
        labels: { fx: "after", extra: "1" },
        ownerLabelsKept: true,
        p0ETag: "string",
        p1Domains: ["example.com"],
        stale: "StaleNetworkPolicyRevision",
        p2Domains: ["example.com"],
        p2BlockAll: true,
        revisionAdvanced: true,
        updated: { idle: 900, onIdle: "stop", timeout: 1200, onTimeout: "delete" },
        observed: { idle: 900, onIdle: "stop", timeout: 1200, onTimeout: "delete" },
        beforeRotate: "rotate",
        // A file link signed with the rotated-out key is refused.
        afterRotateStatus: 401,
        afterRotateServed: false,
      });
    }),
    { timeout: 180_000, retry: 0 },
  );

  // Daytona answers every process-exit-action call, the read included, with
  // `409 Conflict: sandbox is not running` on a sandbox it reports as running
  // (2026-12-18). Set DAYTONA_TEST_EXIT_ACTION=1 once that's fixed.
  test.skipIf(!process.env.DAYTONA_TEST_EXIT_ACTION)(
    "a process exit action stops the sandbox when its process exits",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      expect(yield* runScenario(url, "exitAction")).toEqual({
        armed: "armed",
        action: "stop",
        pidMatches: true,
        status: "stopped",
      });
    }),
    { timeout: 180_000, retry: 0 },
  );

  test(
    "connectEvents subscribes, unsubscribes, pings and closes, and refuses a sandbox outside the prefix",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      const result = yield* runScenario(url, "events");
      expect(result).toMatchObject({
        pongs: 1,
        resubscribed: true,
        outside: "Daytona.NameOutsidePrefix",
        ended: true,
      });
      expect(result.snapshots).toBeGreaterThanOrEqual(1);
    }),
    { timeout: 180_000, retry: 0 },
  );

  test(
    "stop/start, pause/resume and restart, observed through watchEvents",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      const result = yield* runScenario(url, "power");
      expect(result).toMatchObject({
        marker: "kept",
        resumed: "resumed",
        restartedAt: true,
        afterRestart: "restarted",
      });
      const statuses = result.statuses as ReadonlyArray<string>;
      // The first snapshot is provisional and can still say `pending`.
      expect(statuses.slice(0, statuses.indexOf("stopped"))).toContain("running");
      expect(statuses).toContain("stopped");
      expect(statuses).toContain("paused");
      expect(statuses.indexOf("paused")).toBeGreaterThan(statuses.indexOf("stopped"));
      expect(statuses.at(-1)).toBe("running");
    }),
    { timeout: 180_000, retry: 0 },
  );

  test(
    "forkSandbox copies the source's disk; the fork is deleted with the scenario",
    Effect.gen(function* () {
      const { url } = yield* deployed;
      const result = yield* runScenario(url, "fork");
      expect(result).toMatchObject({
        forkedFrom: true,
        observedForkedFrom: true,
        status: "pending",
        marker: "forked",
        safetyNet: "delete",
      });
      expect(result.name).toMatch(/handle-fork$/);
    }),
    { timeout: 180_000, retry: 0 },
  );
});
