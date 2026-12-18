import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import * as Railway from "@alchemy.run/railway";
import {
  DeployUploadFailed,
  queuedUploadOf,
  uploadDeployTarball,
  uploadMessage,
} from "@alchemy.run/railway/Up";
import { describe, expect, it } from "@alchemy.run/test";
import { CredentialsFromToken, type TokenKind } from "@distilled.cloud/railway";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

const unitTags = ["unit", "provider:railway", "local"] as const;

const withLocalServer = (handler: (req: IncomingMessage, res: ServerResponse) => void) =>
  Effect.acquireRelease(
    Effect.callback<{ server: ReturnType<typeof createServer>; url: string }>((resume) => {
      const server = createServer(handler);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resume(Effect.succeed({ server, url: `http://127.0.0.1:${port}` }));
      });
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  );

const uploadLayer = (apiBaseUrl: string, token: string, tokenKind: TokenKind) =>
  Layer.mergeAll(
    NodeHttpClient.layerNodeHttpOptions({ keepAlive: false }),
    CredentialsFromToken({
      token: Redacted.make(token),
      tokenKind,
      apiBaseUrl,
    }),
  );

describe("Railway /up deploy uploads", { tags: unitTags }, () => {
  it("exports DeployUploadFailed from @alchemy.run/railway and matches queued uploads cleanly", () => {
    expect(Railway.DeployUploadFailed).toBe(DeployUploadFailed);

    const message = uploadMessage("web", "abc123");
    expect(message).toBe("alchemy web abc123");

    for (const status of [
      "QUEUED",
      "WAITING",
      "NEEDS_APPROVAL",
      "INITIALIZING",
      "BUILDING",
      "DEPLOYING",
      "SUCCESS",
      "SLEEPING",
    ]) {
      expect(
        queuedUploadOf({ id: `dep-${status}`, status, meta: { cliMessage: message } }, message),
      ).toBe(`dep-${status}`);
    }

    for (const status of ["FAILED", "CRASHED", "REMOVED", "SKIPPED", null, undefined]) {
      expect(
        queuedUploadOf({ id: "dep-terminal", status, meta: { cliMessage: message } }, message),
      ).toBeUndefined();
    }

    expect(
      queuedUploadOf(
        { id: "dep-other", status: "BUILDING", meta: { cliMessage: "other" } },
        message,
      ),
    ).toBeUndefined();
    expect(
      queuedUploadOf({ id: "dep-num", status: "BUILDING", meta: { cliMessage: 123 } }, message),
    ).toBeUndefined();
    expect(
      queuedUploadOf({ id: "dep-empty-meta", status: "BUILDING", meta: {} }, message),
    ).toBeUndefined();
    expect(
      queuedUploadOf({ id: "dep-null-meta", status: "BUILDING", meta: null }, message),
    ).toBeUndefined();
    expect(
      queuedUploadOf({ id: "dep-str-meta", status: "BUILDING", meta: message }, message),
    ).toBeUndefined();
    expect(queuedUploadOf(null, message)).toBeUndefined();
    expect(queuedUploadOf(undefined, message)).toBeUndefined();
  });

  it.effect("trims account and project tokens and parses /up responses", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const seen: Array<{
          url: string | undefined;
          authorization: string | undefined;
          projectToken: string | undefined;
          contentType: string | undefined;
        }> = [];
        const { url } = yield* withLocalServer((req, res) => {
          seen.push({
            url: req.url,
            authorization: req.headers.authorization,
            projectToken:
              typeof req.headers["project-access-token"] === "string"
                ? req.headers["project-access-token"]
                : undefined,
            contentType: req.headers["content-type"],
          });
          req.resume();
          req.on("end", () => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify(
                seen.length === 1
                  ? {
                      deploymentId: "dep-account",
                      url: "https://example.invalid/deploy",
                      logsUrl: "https://example.invalid/logs",
                      deploymentDomain: "web.up.railway.app",
                    }
                  : { deploymentId: "dep-project" },
              ),
            );
          });
        });

        const accountRes = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array([1, 2, 3]),
          message: uploadMessage("web", "abc123"),
        }).pipe(Effect.provide(uploadLayer(`${url}/`, "  dummy-account-secret \n", "account")));

        expect(accountRes).toEqual({
          deploymentId: "dep-account",
          url: "https://example.invalid/deploy",
          logsUrl: "https://example.invalid/logs",
          deploymentDomain: "web.up.railway.app",
        });
        expect(seen[0]).toEqual({
          url: "/project/p1/environment/e1/up?serviceId=s1&message=alchemy+web+abc123",
          authorization: "Bearer dummy-account-secret",
          projectToken: undefined,
          contentType: "application/gzip",
        });

        const projectRes = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array([4, 5]),
        }).pipe(Effect.provide(uploadLayer(url, "\tdummy-project-secret  ", "project")));

        expect(projectRes).toEqual({
          deploymentId: "dep-project",
          url: "",
          logsUrl: "",
          deploymentDomain: "",
        });
        expect(seen[1]).toEqual({
          url: "/project/p1/environment/e1/up?serviceId=s1",
          authorization: undefined,
          projectToken: "dummy-project-secret",
          contentType: "application/gzip",
        });
      }),
    ),
  );

  it.effect("scrubs Authorization and Project-Access-Token headers from upload failures", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let mode: "drop" | "bad-json" | "missing-id" | "status-body" | "status-empty" = "drop";
        const { url } = yield* withLocalServer((req, res) => {
          if (mode === "drop") {
            req.socket.destroy();
            return;
          }
          req.resume();
          req.on("end", () => {
            if (mode === "bad-json") {
              res.writeHead(200, { "content-type": "application/json" });
              res.end("not-json");
            } else if (mode === "missing-id") {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ url: "https://example.invalid" }));
            } else if (mode === "status-body") {
              res.writeHead(502, { "content-type": "text/plain" });
              res.end("upstream overloaded");
            } else {
              res.writeHead(500);
              res.end();
            }
          });
        });

        const accountToken = "dummy-bearer-sentinel-value";
        const projectToken = "dummy-project-sentinel-value";

        mode = "drop";
        const bearerDrop = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array([1]),
        }).pipe(Effect.provide(uploadLayer(url, accountToken, "account")), Effect.flip);
        expect(bearerDrop._tag).toBe("Railway.DeployUploadFailed");
        expect(bearerDrop.status).toBeUndefined();
        expect(JSON.stringify(bearerDrop)).not.toContain(accountToken);
        expect(JSON.stringify(bearerDrop).toLowerCase()).not.toContain("authorization");
        expect(String(bearerDrop)).not.toContain(accountToken);

        const projectDrop = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array([1]),
        }).pipe(Effect.provide(uploadLayer(url, projectToken, "project")), Effect.flip);
        expect(projectDrop._tag).toBe("Railway.DeployUploadFailed");
        expect(projectDrop.status).toBeUndefined();
        expect(JSON.stringify(projectDrop)).not.toContain(projectToken);
        expect(JSON.stringify(projectDrop).toLowerCase()).not.toContain("project-access-token");
        expect(String(projectDrop)).not.toContain(projectToken);

        mode = "bad-json";
        const badJson = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array([1]),
        }).pipe(Effect.provide(uploadLayer(url, projectToken, "project")), Effect.flip);
        expect(badJson._tag).toBe("Railway.DeployUploadFailed");
        expect(badJson.status).toBe(200);
        expect(JSON.stringify(badJson)).not.toContain(projectToken);

        mode = "missing-id";
        const missingId = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array([1]),
        }).pipe(Effect.provide(uploadLayer(url, accountToken, "account")), Effect.flip);
        expect(missingId._tag).toBe("Railway.DeployUploadFailed");
        expect(missingId.status).toBe(200);
        expect(missingId.message).toBe("Railway /up did not return a deploymentId");

        mode = "status-body";
        const statusBody = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array([1]),
        }).pipe(Effect.provide(uploadLayer(url, accountToken, "account")), Effect.flip);
        expect(statusBody._tag).toBe("Railway.DeployUploadFailed");
        expect(statusBody.status).toBe(502);
        expect(statusBody.message).toBe("upstream overloaded");

        mode = "status-empty";
        const statusEmpty = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array([1]),
        }).pipe(Effect.provide(uploadLayer(url, accountToken, "account")), Effect.flip);
        expect(statusEmpty._tag).toBe("Railway.DeployUploadFailed");
        expect(statusEmpty.status).toBe(500);
        expect(statusEmpty.message).toBe("Failed to upload code with status 500");
      }),
    ),
  );

  it.effect("scales the /up timeout from a 90 s floor by 1 s per 256 KiB", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { url } = yield* withLocalServer((req) => {
          req.resume();
        });

        const zeroByteFiber = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array(0),
        }).pipe(
          Effect.provide(uploadLayer(url, "dummy-timeout-token", "account")),
          Effect.flip,
          Effect.forkChild({ startImmediately: true }),
        );

        yield* TestClock.adjust("89 seconds");
        expect(zeroByteFiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 second");
        const zeroByteError = yield* Fiber.join(zeroByteFiber);
        expect(zeroByteError._tag).toBe("Railway.DeployUploadFailed");
        expect(zeroByteError.status).toBeUndefined();
        expect(zeroByteError.message).toBe("Railway /up did not answer within 1m 30s");

        const scaledFiber = yield* uploadDeployTarball({
          projectId: "p1",
          environmentId: "e1",
          serviceId: "s1",
          tarball: new Uint8Array(512 * 1024 + 1),
        }).pipe(
          Effect.provide(uploadLayer(url, "dummy-timeout-token", "account")),
          Effect.flip,
          Effect.forkChild({ startImmediately: true }),
        );

        yield* TestClock.adjust("92 seconds");
        expect(scaledFiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 second");
        const scaledError = yield* Fiber.join(scaledFiber);
        expect(scaledError._tag).toBe("Railway.DeployUploadFailed");
        expect(scaledError.status).toBeUndefined();
        expect(scaledError.message).toBe("Railway /up did not answer within 1m 33s");
      }),
    ),
  );
});
