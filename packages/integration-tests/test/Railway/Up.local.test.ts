import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import * as Railway from "@alchemy.run/railway";
import { DeployUploadFailed, uploadDeployTarball } from "@alchemy.run/railway/Up";
import { describe, expect, it } from "@alchemy.run/test";
import { CredentialsFromToken, type TokenKind } from "@distilled.cloud/railway";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

const withLocalServer = (handler: (req: IncomingMessage, res: ServerResponse) => void) =>
  Effect.acquireRelease(
    Effect.callback<{ server: ReturnType<typeof createServer>; url: string }>((resume) => {
      const server = createServer(handler);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as { port: number };
        resume(Effect.succeed({ server, url: `http://127.0.0.1:${port}` }));
      });
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  );

const upload = (
  apiBaseUrl: string,
  token: string,
  tokenKind: TokenKind,
  opts?: { tarball?: Uint8Array; message?: string },
) =>
  uploadDeployTarball({
    projectId: "p1",
    environmentId: "e1",
    serviceId: "s1",
    tarball: opts?.tarball ?? new Uint8Array([1]),
    ...(opts?.message === undefined ? {} : { message: opts.message }),
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeHttpClient.layerNodeHttpOptions({ keepAlive: false }),
        CredentialsFromToken({ token: Redacted.make(token), tokenKind, apiBaseUrl }),
      ),
    ),
  );

const assertScrubbed = (error: DeployUploadFailed, token: string, header: string) => {
  expect(error).toBeInstanceOf(Railway.DeployUploadFailed);
  expect(error._tag).toBe("Railway.DeployUploadFailed");
  const json = JSON.stringify(error);
  expect(json).not.toContain(token);
  expect(json.toLowerCase()).not.toContain(header);
  expect(String(error)).not.toContain(token);
};

describe("Railway /up deploy uploads", { tags: ["unit", "provider:railway", "local"] }, () => {
  it.effect("trims account and project tokens and sends /up query params", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const seen: Array<Record<string, string | string[] | undefined>> = [];
        const { url } = yield* withLocalServer((req, res) => {
          seen.push({
            url: req.url,
            authorization: req.headers.authorization,
            projectToken: req.headers["project-access-token"],
            contentType: req.headers["content-type"],
          });
          req.resume();
          req.on("end", () => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ deploymentId: `dep-${seen.length}` }));
          });
        });

        const accountRes = yield* upload(`${url}/`, "  dummy-account-secret \n", "account", {
          message: "alchemy web abc123",
        });
        expect(accountRes.deploymentId).toBe("dep-1");
        expect(seen[0]).toEqual({
          url: "/project/p1/environment/e1/up?serviceId=s1&message=alchemy+web+abc123",
          authorization: "Bearer dummy-account-secret",
          projectToken: undefined,
          contentType: "application/gzip",
        });

        const projectRes = yield* upload(url, "\tdummy-project-secret  ", "project");
        expect(projectRes.deploymentId).toBe("dep-2");
        expect(seen[1]).toEqual({
          url: "/project/p1/environment/e1/up?serviceId=s1",
          authorization: undefined,
          projectToken: "dummy-project-secret",
          contentType: "application/gzip",
        });
      }),
    ),
  );

  it.effect("scrubs auth headers from socket drop, bad JSON, and HTTP 5xx failures", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let mode: "drop" | "bad-json" | "status-502" = "drop";
        const { url } = yield* withLocalServer((req, res) => {
          if (mode === "drop") return void req.socket.destroy();
          req.resume();
          req.on("end", () => {
            res.writeHead(mode === "bad-json" ? 200 : 502, {
              "content-type": mode === "bad-json" ? "application/json" : "text/plain",
            });
            res.end(mode === "bad-json" ? "not-json" : "upstream overloaded");
          });
        });

        const cases = [
          ["drop", "dummy-bearer-sentinel-value", "account", "authorization", undefined],
          ["drop", "dummy-project-sentinel-value", "project", "project-access-token", undefined],
          ["bad-json", "dummy-project-sentinel-value", "project", "project-access-token", 200],
          ["status-502", "dummy-bearer-sentinel-value", "account", "authorization", 502],
        ] as const;

        for (const [nextMode, token, kind, header, status] of cases) {
          mode = nextMode;
          const error = yield* upload(url, token, kind).pipe(Effect.flip);
          expect(error.status).toBe(status);
          if (nextMode === "status-502") expect(error.message).toBe("upstream overloaded");
          assertScrubbed(error, token, header);
        }
      }),
    ),
  );

  it.effect("scales the /up timeout from a 90 s floor by 1 s per 256 KiB", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { url } = yield* withLocalServer((req) => void req.resume());
        const token = "dummy-timeout-token";
        const expectTimeout = (bytes: number, beforeSeconds: number, expected: string) =>
          Effect.gen(function* () {
            const fiber = yield* upload(url, token, "account", {
              tarball: new Uint8Array(bytes),
            }).pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
            yield* TestClock.adjust(`${beforeSeconds} seconds`);
            expect(fiber.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust("1 second");
            const error = yield* Fiber.join(fiber);
            expect(error.status).toBeUndefined();
            expect(error.message).toBe(`Railway /up did not answer within ${expected}`);
            assertScrubbed(error, token, "authorization");
          });

        yield* expectTimeout(0, 89, "1m 30s");
        yield* expectTimeout(512 * 1024 + 1, 92, "1m 33s");
      }),
    ),
  );
});
