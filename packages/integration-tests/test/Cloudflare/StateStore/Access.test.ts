import { Access, AccessError, AccessLive } from "@alchemy.run/cloudflare/Access";
import { STATE_STORE_VERSION } from "@alchemy.run/cloudflare/StateStore/Api";
import { CREDENTIALS_FILE } from "@alchemy.run/cloudflare/StateStore/CredentialsFile";
import {
  checkCloudflareStateStoreAuth,
  checkStateStoreVersion,
  state as cloudflareState,
} from "@alchemy.run/cloudflare/StateStore/State";
import { describe, expect, it } from "@alchemy.run/test";
import { apiTokenCredentials, Credentials } from "@distilled.cloud/cloudflare/Credentials";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthProvidersLive } from "alchemy/Auth/AuthProvider";
import { profileStateStoresDirPath, rootDir } from "alchemy/Auth/Paths";
import * as Interaction from "alchemy/Interaction";
import { State } from "alchemy/State/State";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

type FetchStub = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const ACCESS_REDIRECT_URL =
  "https://team.cloudflareaccess.com/cdn-cgi/access/login/state.example.com";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const accessRedirect = () =>
  new Response(null, {
    status: 302,
    headers: { location: ACCESS_REDIRECT_URL },
  });

const stubCredentials = Layer.succeed(
  Credentials,
  Effect.succeed(apiTokenCredentials({ apiToken: Redacted.make("test-api-token") })),
);

const stubHttpClient = (stub: FetchStub) =>
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, stub as typeof globalThis.fetch)),
  );

const fakeSpawner = (
  chunks: ReadonlyArray<Uint8Array>,
  onSpawn?: (command: ChildProcess.Command) => void,
) =>
  ChildProcessSpawner.make((command) => {
    onSpawn?.(command);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1234),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(0),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: Stream.fromIterable(chunks),
        stderr: Stream.empty,
        all: Stream.fromIterable(chunks),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      }),
    );
  });

const unusedSpawner = ChildProcessSpawner.make(() =>
  Effect.die(new Error("cloudflared should not have been spawned")),
);

describe(
  "AccessLive",
  { tags: ["unit", "provider:cloudflare", "provider:cloudflare:statestore", "local"] },
  () => {
    it.effect(
      "returns service-token headers when the domain redirects to cloudflareaccess.com",
      () => {
        let probes = 0;
        let seenRedirect: RequestRedirect | undefined;
        const stub: FetchStub = (input, init) => {
          probes++;
          seenRedirect = init?.redirect;
          expect(String(input)).toBe("https://state.example.com");
          return Promise.resolve(accessRedirect());
        };
        return Effect.gen(function* () {
          const access = yield* Access;
          const first = yield* access.getAccessHeaders("state.example.com");
          const second = yield* access.getAccessHeaders("state.example.com");
          expect(first).toEqual({
            "CF-Access-Client-Id": "client-id-123",
            "CF-Access-Client-Secret": "client-secret-456",
          });
          expect(second).toEqual(first);
          expect(seenRedirect).toBe("manual");
          expect(probes).toBe(1);
        }).pipe(
          Effect.provide(AccessLive),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, unusedSpawner),
          Effect.provideService(FetchHttpClient.Fetch, stub as typeof globalThis.fetch),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({
                CLOUDFLARE_ACCESS_CLIENT_ID: "client-id-123",
                CLOUDFLARE_ACCESS_CLIENT_SECRET: "client-secret-456",
              }),
            ),
          ),
        );
      },
    );

    it.effect(
      "decodes multi-chunk UTF-8 stdout from cloudflared access login into CF_Authorization cookie",
      () => {
        const encoder = new TextEncoder();
        const token = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.signature";
        const chunks = [
          encoder.encode("A browser window should have opened.\nSuccessfully fetched "),
          encoder.encode("your token:\n\neyJhbGciOiJSUzI1NiJ9."),
          encoder.encode("eyJzdWIiOiJ0ZXN0In0.signature\n"),
        ];
        const spawned: Array<{ command: string; args: ReadonlyArray<unknown> }> = [];
        const spawner = fakeSpawner(chunks, (cmd) => {
          if (cmd._tag === "StandardCommand") {
            spawned.push({ command: cmd.command, args: cmd.args });
          }
        });
        const stub: FetchStub = () => Promise.resolve(accessRedirect());

        return Effect.gen(function* () {
          const access = yield* Access;
          const headers = yield* access.getAccessHeaders("state.example.com");
          expect(headers).toEqual({ Cookie: `CF_Authorization=${token}` });
          expect(spawned).toEqual([
            { command: "cloudflared", args: ["access", "login", "state.example.com"] },
          ]);
        }).pipe(
          Effect.provide(AccessLive),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FetchHttpClient.Fetch, stub as typeof globalThis.fetch),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
        );
      },
    );

    it.effect("trims CRLF and surrounding whitespace from cloudflared token output", () => {
      const encoder = new TextEncoder();
      const spawner = fakeSpawner([
        encoder.encode("Successfully fetched your token:\r\n\r\neyJhbGci.crlf.token  \r\n"),
      ]);
      const stub: FetchStub = () => Promise.resolve(accessRedirect());

      return Effect.gen(function* () {
        const access = yield* Access;
        const headers = yield* access.getAccessHeaders("state.example.com");
        expect(headers).toEqual({ Cookie: "CF_Authorization=eyJhbGci.crlf.token" });
      }).pipe(
        Effect.provide(AccessLive),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FetchHttpClient.Fetch, stub as typeof globalThis.fetch),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
      );
    });

    it.effect("fails with AccessError when cloudflared output contains no token", () => {
      const encoder = new TextEncoder();
      const spawner = fakeSpawner([encoder.encode("browser login cancelled\n")]);
      const stub: FetchStub = () => Promise.resolve(accessRedirect());

      return Effect.gen(function* () {
        const access = yield* Access;
        const error = yield* access.getAccessHeaders("state.example.com").pipe(Effect.flip);
        expect(error._tag).toBe("AccessError");
        expect(error.message).toContain("Failed to authenticate with Cloudflare Access");
      }).pipe(
        Effect.provide(AccessLive),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FetchHttpClient.Fetch, stub as typeof globalThis.fetch),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
      );
    });

    it.effect(
      "returns empty headers when the domain does not redirect to Cloudflare Access",
      () => {
        const stub: FetchStub = (input) => {
          const host = new URL(String(input)).host;
          if (host === "open.example.com") {
            return Promise.resolve(new Response("ok", { status: 200 }));
          }
          if (host === "other-redirect.example.com") {
            return Promise.resolve(
              new Response(null, {
                status: 302,
                headers: { location: "https://login.example.com" },
              }),
            );
          }
          return Promise.reject(new TypeError("fetch failed"));
        };

        return Effect.gen(function* () {
          const access = yield* Access;
          expect(yield* access.getAccessHeaders("open.example.com")).toEqual({});
          expect(yield* access.getAccessHeaders("other-redirect.example.com")).toEqual({});
          expect(yield* access.getAccessHeaders("unreachable.example.com")).toEqual({});
        }).pipe(
          Effect.provide(AccessLive),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, unusedSpawner),
          Effect.provideService(FetchHttpClient.Fetch, stub as typeof globalThis.fetch),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
        );
      },
    );
  },
);

describe(
  "Cloudflare StateStore Access headers",
  { tags: ["unit", "provider:cloudflare", "provider:cloudflare:statestore", "local"] },
  () => {
    it.effect("checkStateStoreVersion attaches Access headers on GET /version", () => {
      const seenDomains: Array<string> = [];
      let receivedHeaders: Headers | undefined;
      let receivedPath: string | undefined;

      const stub: FetchStub = (input, init) => {
        const request = new Request(input, init);
        receivedPath = new URL(request.url).pathname;
        receivedHeaders = request.headers;
        if (
          request.headers.get("cf-access-client-id") !== "svc-id" ||
          request.headers.get("cf-access-client-secret") !== "svc-secret"
        ) {
          return Promise.resolve(accessRedirect());
        }
        return Promise.resolve(json({ version: STATE_STORE_VERSION }));
      };

      const accessStub = Access.of({
        getAccessHeaders: (domain) =>
          Effect.sync(() => {
            seenDomains.push(domain);
            return {
              "CF-Access-Client-Id": "svc-id",
              "CF-Access-Client-Secret": "svc-secret",
            };
          }),
      });

      return Effect.gen(function* () {
        const result = yield* checkStateStoreVersion(
          "https://state.example.com",
          "alchemy-state-store",
          ACCOUNT_ID,
        );
        expect(result).toEqual({
          matches: true,
          expected: STATE_STORE_VERSION,
          observed: STATE_STORE_VERSION,
        });
        expect(seenDomains).toEqual(["state.example.com"]);
        expect(receivedPath).toBe("/version");
        expect(receivedHeaders?.get("cf-access-client-id")).toBe("svc-id");
        expect(receivedHeaders?.get("cf-access-client-secret")).toBe("svc-secret");
      }).pipe(
        Effect.provide(stubHttpClient(stub)),
        Effect.provide(stubCredentials),
        Effect.provideService(Access, accessStub),
      );
    });

    it.effect(
      "checkCloudflareStateStoreAuth attaches Access headers alongside Bearer token on GET /state/stacks",
      () => {
        const seenDomains: Array<string> = [];
        let receivedHeaders: Headers | undefined;
        let receivedPath: string | undefined;

        const stub: FetchStub = (input, init) => {
          const request = new Request(input, init);
          receivedPath = new URL(request.url).pathname;
          receivedHeaders = request.headers;
          if (request.headers.get("cookie") !== "CF_Authorization=jwt-token") {
            return Promise.resolve(accessRedirect());
          }
          if (request.headers.get("authorization") !== "Bearer state-token") {
            return Promise.resolve(new Response(null, { status: 401 }));
          }
          return Promise.resolve(json([]));
        };

        const accessStub = Access.of({
          getAccessHeaders: (domain) =>
            Effect.sync(() => {
              seenDomains.push(domain);
              return { Cookie: "CF_Authorization=jwt-token" };
            }),
        });

        return Effect.gen(function* () {
          const isAuthed = yield* checkCloudflareStateStoreAuth(
            { url: "https://state.example.com", authToken: "state-token" },
            { retry: false },
          );
          expect(isAuthed).toBe(true);
          expect(seenDomains).toEqual(["state.example.com"]);
          expect(receivedPath).toBe("/state/stacks");
          expect(receivedHeaders?.get("authorization")).toBe("Bearer state-token");
          expect(receivedHeaders?.get("cookie")).toBe("CF_Authorization=jwt-token");
        }).pipe(Effect.provide(stubHttpClient(stub)), Effect.provideService(Access, accessStub));
      },
    );

    it.effect("propagates AccessError without contacting the state store", () => {
      let fetchCalls = 0;
      const stub: FetchStub = () => {
        fetchCalls++;
        return Promise.resolve(json({}));
      };
      const failingAccess = Access.of({
        getAccessHeaders: () => Effect.fail(AccessError.make({ message: "cloudflared missing" })),
      });

      return Effect.gen(function* () {
        const versionError = yield* checkStateStoreVersion(
          "https://state.example.com",
          "alchemy-state-store",
          ACCOUNT_ID,
        ).pipe(Effect.flip);
        const authError = yield* checkCloudflareStateStoreAuth(
          { url: "https://state.example.com", authToken: "state-token" },
          { retry: false },
        ).pipe(Effect.flip);
        expect(versionError._tag).toBe("AccessError");
        expect(authError._tag).toBe("AccessError");
        expect(fetchCalls).toBe(0);
      }).pipe(
        Effect.provide(stubHttpClient(stub)),
        Effect.provide(stubCredentials),
        Effect.provideService(Access, failingAccess),
      );
    });

    it.effect(
      "Cloudflare.state() sends Access headers on both /version and /state/stacks during init",
      () => {
        const stateRequests: Array<{
          pathname: string;
          authorization: string | null;
          clientId: string | null;
          clientSecret: string | null;
        }> = [];
        const cachedCredentialsPath = `${profileStateStoresDirPath("default")}/${CREDENTIALS_FILE}.json`;
        const cachedCredentials = JSON.stringify({
          stores: {
            "alchemy-state-store": {
              url: "https://state.example.com",
              authToken: "cached-bearer-token",
              accountId: ACCOUNT_ID,
            },
          },
        });

        const stub: FetchStub = (input, init) => {
          const request = new Request(input, init);
          const url = new URL(request.url);

          if (url.hostname === "api.cloudflare.com") {
            if (url.pathname === `/client/v4/accounts/${ACCOUNT_ID}/workers/subdomain`) {
              return Promise.resolve(json({ success: true, result: { subdomain: "acme" } }));
            }
            if (url.pathname === `/client/v4/accounts/${ACCOUNT_ID}/workers/domains`) {
              return Promise.resolve(
                json({
                  success: true,
                  result: [
                    {
                      hostname: "state.example.com",
                      service: "alchemy-state-store",
                      zone_id: "zone-1",
                    },
                  ],
                }),
              );
            }
            if (
              url.pathname ===
              `/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/alchemy-state-store/settings`
            ) {
              // Unrecorded version forces observeServedVersion to probe GET /version.
              return Promise.resolve(json({ success: true, result: { bindings: [] } }));
            }
            return Promise.resolve(
              new Response(`unexpected api call: ${url.pathname}`, { status: 404 }),
            );
          }

          if (url.hostname === "state.example.com") {
            if (url.pathname === "/" && init?.redirect === "manual") {
              return Promise.resolve(accessRedirect());
            }

            const clientId = request.headers.get("cf-access-client-id");
            const clientSecret = request.headers.get("cf-access-client-secret");
            const authorization = request.headers.get("authorization");
            stateRequests.push({
              pathname: url.pathname,
              authorization,
              clientId,
              clientSecret,
            });

            if (clientId !== "svc-id" || clientSecret !== "svc-secret") {
              return Promise.resolve(accessRedirect());
            }
            if (url.pathname === "/version") {
              return Promise.resolve(json({ version: STATE_STORE_VERSION }));
            }
            if (url.pathname === "/state/stacks") {
              if (authorization !== "Bearer cached-bearer-token") {
                return Promise.resolve(new Response(null, { status: 401 }));
              }
              return Promise.resolve(json(["demo-stack"]));
            }
          }

          return Promise.resolve(
            new Response(`unexpected request: ${request.url}`, { status: 404 }),
          );
        };

        const fsLayer = Layer.effect(
          FileSystem.FileSystem,
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-access-test-" });
            const home = rootDir();
            const remap = (filePath: string) =>
              filePath.startsWith(home) ? `${tmp}${filePath.slice(home.length)}` : filePath;
            const remappedCreds = remap(cachedCredentialsPath);
            yield* fs.makeDirectory(path.dirname(remappedCreds), { recursive: true });
            yield* fs.writeFileString(remappedCreds, cachedCredentials);
            return FileSystem.make({
              ...fs,
              access: (p, opts) => fs.access(remap(p), opts),
              chmod: (p, mode) => fs.chmod(remap(p), mode),
              makeDirectory: (p, opts) => fs.makeDirectory(remap(p), opts),
              open: (p, opts) => fs.open(remap(p), opts),
              readDirectory: (p, opts) => fs.readDirectory(remap(p), opts),
              readFile: (p) => fs.readFile(remap(p)),
              remove: (p, opts) => fs.remove(remap(p), opts),
              rename: (from, to) => fs.rename(remap(from), remap(to)),
              stat: (p) => fs.stat(remap(p)),
              writeFile: (p, data, opts) => fs.writeFile(remap(p), data, opts),
            });
          }),
        ).pipe(Layer.provide(NodeServices.layer));

        const baseLayer = Layer.mergeAll(
          stubHttpClient(stub),
          Layer.succeed(FetchHttpClient.Fetch, stub as typeof globalThis.fetch),
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, unusedSpawner),
          AuthProvidersLive,
          fsLayer,
          Path.layer,
          SecureRandom.layerWebCrypto,
          Interaction.layerNonInteractive(),
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              CI: "true",
              NO_TRACK: "true",
              CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
              CLOUDFLARE_API_TOKEN: "test-api-token",
              CLOUDFLARE_ACCESS_CLIENT_ID: "svc-id",
              CLOUDFLARE_ACCESS_CLIENT_SECRET: "svc-secret",
            }),
          ),
        );

        return Effect.gen(function* () {
          const store = yield* yield* State;
          const stacks = yield* store.listStacks();
          expect(stacks).toEqual(["demo-stack"]);

          const versionRequests = stateRequests.filter((r) => r.pathname === "/version");
          const authAndStoreRequests = stateRequests.filter((r) => r.pathname === "/state/stacks");
          expect(versionRequests.length).toBe(1);
          expect(versionRequests[0]).toMatchObject({
            pathname: "/version",
            clientId: "svc-id",
            clientSecret: "svc-secret",
          });
          // Once during authorized() auth check, once for store.listStacks().
          expect(authAndStoreRequests.length).toBe(2);
          for (const req of authAndStoreRequests) {
            expect(req).toEqual({
              pathname: "/state/stacks",
              authorization: "Bearer cached-bearer-token",
              clientId: "svc-id",
              clientSecret: "svc-secret",
            });
          }
        }).pipe(
          Effect.provide(cloudflareState({ accountId: ACCOUNT_ID, domain: "state.example.com" })),
          Effect.provide(baseLayer),
        );
      },
    );
  },
);
