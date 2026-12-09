import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as connectivity from "@distilled.cloud/cloudflare/connectivity";
import * as zeroTrust from "@distilled.cloud/cloudflare/zero-trust";
import * as Provider from "alchemy/Provider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";
import VpcBindingsWorker, { BindingsTunnel } from "./fixtures/vpc-effect-worker.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

test.provider(
  "create, update, delete vpc service",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const { tunnel, service } = yield* stack.deploy(
        Effect.gen(function* () {
          const tunnel = yield* Cloudflare.Tunnel.Tunnel("VpcTunnel", {
            ingress: [{ service: "http://localhost:8080" }],
            adopt: true,
          });
          const service = yield* Cloudflare.VpcService.VpcService("VpcSvc", {
            httpPort: 8080,
            host: { hostname: "localhost", resolverNetwork: { tunnelId: tunnel.tunnelId } },
            adopt: true,
          });
          return { tunnel, service };
        }),
      );

      expect(service.serviceId).toBeDefined();
      expect(service.serviceType).toEqual("http");
      expect(service.httpPort).toEqual(8080);
      expect(service.host).toMatchObject({
        hostname: "localhost",
        resolverNetwork: { tunnelId: tunnel.tunnelId },
      });

      const fetched = yield* connectivity.getDirectoryService({
        accountId,
        serviceId: service.serviceId,
      });
      expect(fetched.serviceId).toEqual(service.serviceId);
      expect(fetched.httpPort).toEqual(8080);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const tunnel = yield* Cloudflare.Tunnel.Tunnel("VpcTunnel", {
            ingress: [{ service: "http://localhost:8080" }],
            adopt: true,
          });
          return yield* Cloudflare.VpcService.VpcService("VpcSvc", {
            httpPort: 3000,
            httpsPort: 3001,
            host: { hostname: "localhost", resolverNetwork: { tunnelId: tunnel.tunnelId } },
            adopt: true,
          });
        }),
      );

      expect(updated.serviceId).toEqual(service.serviceId);
      expect(updated.httpPort).toEqual(3000);
      expect(updated.httpsPort).toEqual(3001);

      const fetchedUpdated = yield* connectivity.getDirectoryService({
        accountId,
        serviceId: service.serviceId,
      });
      expect(fetchedUpdated.httpPort).toEqual(3000);
      expect(fetchedUpdated.httpsPort).toEqual(3001);

      yield* stack.destroy();

      yield* waitForServiceToBeDeleted(service.serviceId, accountId);
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:connectivity",
      "provider:cloudflare:tunnel",
      "provider:cloudflare:vpcservice",
      "live",
    ],
  },
);

test.provider(
  "create vpc service with ipv4 host",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const service = yield* stack.deploy(
        Effect.gen(function* () {
          const tunnel = yield* Cloudflare.Tunnel.Tunnel("Ipv4Tunnel", {
            ingress: [{ service: "http://localhost:8080" }],
            adopt: true,
          });
          return yield* Cloudflare.VpcService.VpcService("Ipv4Svc", {
            httpPort: 8080,
            host: { ipv4: "192.168.1.100", network: { tunnelId: tunnel.tunnelId } },
            adopt: true,
          });
        }),
      );

      expect(service.host).toMatchObject({ ipv4: "192.168.1.100" });
      expect("ipv6" in service.host).toBe(false);

      const fetched = yield* connectivity.getDirectoryService({
        accountId,
        serviceId: service.serviceId,
      });
      expect((fetched.host as { ipv4?: string }).ipv4).toEqual("192.168.1.100");

      yield* stack.destroy();
      yield* waitForServiceToBeDeleted(service.serviceId, accountId);
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:connectivity",
      "provider:cloudflare:tunnel",
      "provider:cloudflare:vpcservice",
      "live",
    ],
  },
);

test.provider(
  "create vpc service with dual-stack host",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const service = yield* stack.deploy(
        Effect.gen(function* () {
          const tunnel = yield* Cloudflare.Tunnel.Tunnel("DualStackTunnel", {
            ingress: [{ service: "http://localhost:8080" }],
            adopt: true,
          });
          return yield* Cloudflare.VpcService.VpcService("DualStackSvc", {
            httpPort: 8080,
            host: {
              ipv4: "192.168.1.101",
              ipv6: "2001:db8::1",
              network: { tunnelId: tunnel.tunnelId },
            },
            adopt: true,
          });
        }),
      );

      expect(service.host).toMatchObject({ ipv4: "192.168.1.101", ipv6: "2001:db8::1" });

      yield* stack.destroy();
      yield* waitForServiceToBeDeleted(service.serviceId, accountId);
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:connectivity",
      "provider:cloudflare:tunnel",
      "provider:cloudflare:vpcservice",
      "live",
    ],
  },
);

test.provider(
  "list enumerates the deployed vpc service",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const service = yield* stack.deploy(
        Effect.gen(function* () {
          const tunnel = yield* Cloudflare.Tunnel.Tunnel("ListTunnel", {
            ingress: [{ service: "http://localhost:8080" }],
            adopt: true,
          });
          return yield* Cloudflare.VpcService.VpcService("ListSvc", {
            httpPort: 8080,
            host: { hostname: "localhost", resolverNetwork: { tunnelId: tunnel.tunnelId } },
            adopt: true,
          });
        }),
      );

      const provider = yield* Provider.findProvider(Cloudflare.VpcService.VpcService);
      const all = yield* provider.list();

      const found = all.find((s) => s.serviceId === service.serviceId);
      expect(found).toBeDefined();
      expect(found?.serviceName).toEqual(service.serviceName);
      expect(found?.accountId).toEqual(accountId);

      yield* stack.destroy();
      yield* waitForServiceToBeDeleted(service.serviceId, accountId);
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:connectivity",
      "provider:cloudflare:tunnel",
      "provider:cloudflare:vpcservice",
      "live",
    ],
  },
);

const waitForServiceToBeDeleted = Effect.fn(function* (serviceId: string, accountId: string) {
  yield* connectivity.getDirectoryService({ accountId, serviceId }).pipe(
    Effect.flatMap(() => Effect.fail(new VpcServiceStillExists())),
    Effect.retry({
      while: (e): e is VpcServiceStillExists => e instanceof VpcServiceStillExists,
      schedule: Schedule.exponential(100),
    }),
    Effect.catch(() => Effect.void),
  );
});

class VpcServiceStillExists extends Data.TaggedError("VpcServiceStillExists") {}

const cloudflaredBin = Bun.which("cloudflared");

class TunnelNotHealthy extends Data.TaggedError("TunnelNotHealthy")<{ status: string }> {}
class NotYetThrough extends Data.TaggedError("NotYetThrough")<{ body: unknown }> {}

/** `cloudflared` running the tunnel on this machine until the scope closes, once healthy. */
const tunnelConnector = (accountId: string, tunnelId: string, token: string) =>
  Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.spawn([cloudflaredBin!, "tunnel", "run", "--token", token], {
          stdout: "ignore",
          stderr: "ignore",
        }),
      ),
      (proc) =>
        Effect.promise(async () => {
          proc.kill();
          await proc.exited;
        }),
    );
    yield* zeroTrust.getTunnelCloudflared({ accountId, tunnelId }).pipe(
      Effect.flatMap((tunnel) =>
        tunnel.status === "healthy"
          ? Effect.void
          : Effect.fail(new TunnelNotHealthy({ status: String(tunnel.status) })),
      ),
      Effect.retry({
        while: (e) => e._tag === "TunnelNotHealthy",
        schedule: Schedule.spaced("2 seconds"),
        times: 30,
      }),
    );
  });

/**
 * GET a Worker route until it answers `{ status: 200, body }` with `expected`
 * in the body: the connector, the edge and the new Worker take a while to line
 * up after a deploy.
 */
const getThrough = (url: string, expected: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((res) => res.json),
    Effect.timeout("20 seconds"),
    Effect.flatMap((body) => {
      const result = body as { status?: number; body?: string };
      return result.status === 200 && result.body?.includes(expected)
        ? Effect.succeed(result.body)
        : Effect.fail(new NotYetThrough({ body }));
    }),
    Effect.tapError((error) => Effect.logWarning(`${url}: ${JSON.stringify(error)}`)),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 15 }),
  );

test.provider.skipIf(!cloudflaredBin)(
  "Workers reach a private network through VpcService.Fetch and Tunnel.Network",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      yield* stack.destroy();

      yield* Effect.scoped(
        Effect.gen(function* () {
          // A private origin on this machine, on a port the OS picks: only the
          // tunnel's connector, running here too, can reach it.
          const origin = yield* Effect.acquireRelease(
            Effect.sync(() =>
              Bun.serve({
                port: 0,
                hostname: "127.0.0.1",
                fetch: (req) => new Response(`origin:${new URL(req.url).pathname}`),
              }),
            ),
            (server) => Effect.sync(() => void server.stop(true)),
          );
          const address = `127.0.0.1:${origin.port}`;

          const tunnel = yield* stack.deploy(BindingsTunnel);
          yield* tunnelConnector(accountId, tunnel.tunnelId, Redacted.value(tunnel.token));

          const { effectUrl, asyncUrl } = yield* stack.deploy(
            Effect.gen(function* () {
              const worker = yield* VpcBindingsWorker;
              // The async path: a tunnel in `env` is a `vpc_network` Fetcher.
              const asyncWorker = yield* Cloudflare.Worker("VpcNetworkAsyncWorker", {
                main: pathe.resolve(import.meta.dirname, "fixtures/vpc-local-worker.ts"),
                env: { NET: BindingsTunnel },
              });
              return {
                effectUrl: worker.url.as<string>(),
                asyncUrl: asyncWorker.url.as<string>(),
              };
            }),
          );

          // Tunnel.Network fetch: the address in the URL, through the tunnel.
          expect(
            yield* getThrough(
              `${effectUrl}/network?url=${encodeURIComponent(`http://${address}/via-fetch`)}`,
              "origin:/via-fetch",
            ),
          ).toBe("origin:/via-fetch");
          // Tunnel.Network connect: raw TCP to the same origin.
          expect(
            yield* getThrough(
              `${effectUrl}/tcp?address=${address}&path=/via-tcp`,
              "origin:/via-tcp",
            ),
          ).toContain("origin:/via-tcp");
          // The async binding.
          expect(
            yield* getThrough(
              `${asyncUrl}/proxy?binding=NET&url=${encodeURIComponent(`http://${address}/via-env`)}`,
              "origin:/via-env",
            ),
          ).toBe("origin:/via-env");
          // VpcService.Fetch: the service's host, whatever the URL names.
          expect(yield* getThrough(`${effectUrl}/service`, "Example Domain")).toContain(
            "Example Domain",
          );
        }),
      );

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:tunnel",
      "provider:cloudflare:vpcservice",
      "provider:cloudflare:worker",
      "live",
    ],
    timeout: 300_000,
  },
);
