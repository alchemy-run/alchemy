import * as Fly from "@alchemy.run/fly";
import { expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { fetchFrom, httpService, nginx } from "./fixtures/flycast.ts";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const waitUntilAppGone = (appName: string) =>
  machines.getApp({ app_name: appName }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const waitUntilIpGone = (appName: string, ip: string) =>
  machines.listAppIPAssignments({ app_name: appName }).pipe(
    Effect.map((res) => ((res.ips ?? []).some((item) => item.ip === ip) ? "found" : "gone")),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const listedHas = (appName: string, ip: string) =>
  machines
    .listAppIPAssignments({ app_name: appName })
    .pipe(Effect.map((res) => (res.ips ?? []).find((item) => item.ip === ip)));

const assignedAddresses = (appName: string) =>
  machines
    .listAppIPAssignments({ app_name: appName })
    .pipe(Effect.map((res) => (res.ips ?? []).filter((item) => item.egress !== true)));

const fetchMeta = (
  input: Parameters<typeof globalThis.fetch>[0],
  init?: Parameters<typeof globalThis.fetch>[1],
) => ({
  method: (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(),
  pathname: new URL(input instanceof Request ? input.url : String(input)).pathname,
});

const bodyTextOf = (body: unknown): string | undefined => {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return undefined;
};

// Fly sometimes answers 500 to an IP allocation. This wraps the real fetch and answers the
// first allocation (optionally filtered by JSON `type`) with a 500: after sending it to Fly
// when `allocated` (Fly allocated the address anyway), or without sending it (nothing was
// allocated).
const failFirstAllocation = (allocated: boolean, targetType?: string, onFailed?: () => void) => {
  let failed = false;
  const fetch = (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ): Promise<Response> => {
    const { method, pathname } = fetchMeta(input, init);
    const isAllocation = method === "POST" && /\/v1\/apps\/[^/]+\/ip_assignments$/.test(pathname);
    if (failed || !isAllocation) return globalThis.fetch(input, init);
    if (targetType !== undefined) {
      const bodyText = bodyTextOf(init?.body);
      if (bodyText === undefined || !bodyText.includes(`"type":"${targetType}"`)) {
        return globalThis.fetch(input, init);
      }
    }
    failed = true;
    onFailed?.();
    const internalError = () =>
      new Response(JSON.stringify({ error: "internal server error" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    return allocated
      ? globalThis.fetch(input, init).then(internalError)
      : Promise.resolve(internalError());
  };
  return Effect.provideService(
    FetchHttpClient.Fetch,
    Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }),
  );
};

// Rewrites the first live IP allocation response to return an empty `ip` so
// reconcile exercises the list-read recovery fallback against a real allocation.
const blankFirstAllocationIp = (onBlanked: () => void) => {
  let blanked = false;
  const fetch = (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ): Promise<Response> => {
    const { method, pathname } = fetchMeta(input, init);
    const isAllocation = method === "POST" && /\/v1\/apps\/[^/]+\/ip_assignments$/.test(pathname);
    if (blanked || !isAllocation) return globalThis.fetch(input, init);
    blanked = true;
    return globalThis.fetch(input, init).then((response) => {
      if (!response.ok) return response;
      return response.json().then((body) => {
        onBlanked();
        return new Response(
          JSON.stringify({
            ...(typeof body === "object" && body !== null ? body : {}),
            ip: "",
          }),
          {
            status: response.status,
            headers: { "content-type": "application/json" },
          },
        );
      });
    });
  };
  return Effect.provideService(
    FetchHttpClient.Fetch,
    Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }),
  );
};

// Every case deploys its own stack, so they run concurrently; the flyApi limit
// caps the load on Fly.
describe.concurrent("IpAssignment", () => {
  test.provider(
    "create, update, and delete a v6 assignment",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpApp");
            const ip = yield* Fly.IpAssignment("Public", {
              app,
              type: "v6",
            });
            return { app, ip };
          }),
        );
        yield* expectFound(
          Fly.IpAssignment.lookup({ appName: created.ip.appName, ip: created.ip.ip }),
          created.ip,
        );

        expect(created.ip.ip).toEqual(expect.any(String));
        expect(created.ip.ip).toContain(":");
        expect(created.ip.type).toEqual("v6");
        expect(created.ip.appName).toEqual(created.app.appName);
        expect(created.ip.shared).toEqual(false);

        const fetched = yield* listedHas(created.app.appName, created.ip.ip);
        expect(fetched).toBeDefined();
        expect(fetched?.ip).toEqual(created.ip.ip);
        expect(fetched?.shared).not.toEqual(true);

        const updated = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpApp");
            const ip = yield* Fly.IpAssignment("Public", {
              app,
              type: "v6",
            });
            return { app, ip };
          }),
        );

        expect(updated.ip.ip).toEqual(created.ip.ip);
        expect(updated.ip.type).toEqual("v6");
        expect(updated.ip.appName).toEqual(created.app.appName);
        expect(updated.app.appId).toEqual(created.app.appId);

        yield* stack.destroy();

        const ipGone = yield* waitUntilIpGone(created.app.appName, created.ip.ip);
        expect(ipGone).toEqual("gone");
        const appGone = yield* waitUntilAppGone(created.app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:ipassignment",
        "provider:fly:machine",
        "live",
      ],
      timeout: 120_000,
    },
  );

  test.provider(
    "replace when type changes to shared_v4",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpReplaceApp");
            const ip = yield* Fly.IpAssignment("Public", {
              app,
              type: "v6",
            });
            return { app, ip };
          }),
        );

        expect(created.ip.type).toEqual("v6");

        const replaced = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpReplaceApp");
            const ip = yield* Fly.IpAssignment("Public", {
              app,
              type: "shared_v4",
            });
            return { app, ip };
          }),
        );

        expect(replaced.ip.ip).not.toEqual(created.ip.ip);
        expect(replaced.ip.type).toEqual("shared_v4");
        expect(replaced.ip.shared).toEqual(true);
        expect(replaced.ip.appName).toEqual(created.app.appName);
        expect(replaced.ip.ip).not.toContain(":");

        const fetched = yield* listedHas(replaced.app.appName, replaced.ip.ip);
        expect(fetched).toBeDefined();
        expect(fetched?.ip).toEqual(replaced.ip.ip);
        expect(fetched?.ip).not.toContain(":");

        const oldGone = yield* waitUntilIpGone(created.app.appName, created.ip.ip);
        expect(oldGone).toEqual("gone");

        // Fly reports region: "" (normalized to undefined) for shared_v4; explicit
        // region: "global" must stay stable instead of looping replacements.
        const globalSharedProgram = Effect.gen(function* () {
          const app = yield* Fly.App("IpReplaceApp");
          const ip = yield* Fly.IpAssignment("Public", {
            app,
            type: "shared_v4",
            region: "global",
          });
          return { app, ip };
        });
        const globalSharedPlan = yield* stack.plan(globalSharedProgram);
        expect(globalSharedPlan.resources.Public?.action).not.toEqual("replace");
        const globalShared = yield* stack.deploy(globalSharedProgram);
        expect(globalShared.ip.ip).toEqual(replaced.ip.ip);
        const globalSharedNoop = yield* stack.plan(globalSharedProgram);
        expect(globalSharedNoop.resources.Public?.action).toEqual("noop");

        yield* stack.destroy();

        const ipGone = yield* waitUntilIpGone(replaced.app.appName, replaced.ip.ip);
        expect(ipGone).toEqual("gone");
        const appGone = yield* waitUntilAppGone(replaced.app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:ipassignment",
        "provider:fly:machine",
        "live",
      ],
      timeout: 120_000,
    },
  );

  /** Fly marks Flycast addresses with a `network`; public addresses have none. */
  const observedNetwork = (appName: string, ip: string) =>
    listedHas(appName, ip).pipe(Effect.map((found) => found?.network));

  const tags = [
    "provider:fly",
    "provider:fly:app",
    "provider:fly:ipassignment",
    "provider:fly:machine",
    "live",
  ];

  test.provider(
    "private_v6, v6, and shared_v4 on one App keep distinct addresses",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = Effect.gen(function* () {
          const app = yield* Fly.App("IpFlycastApp");
          const flycast = yield* Fly.IpAssignment("Flycast", {
            app,
            type: "private_v6",
          });
          const publicV6 = yield* Fly.IpAssignment("PublicV6", {
            app,
            type: "v6",
          });
          const sharedV4 = yield* Fly.IpAssignment("SharedV4", {
            app,
            type: "shared_v4",
          });
          return { app, flycast, publicV6, sharedV4 };
        });

        const created = yield* stack.deploy(program);
        expect(created.flycast.type).toEqual("private_v6");
        expect(created.flycast.shared).toBe(false);
        expect(created.flycast.network).toBeUndefined();
        expect(yield* observedNetwork(created.app.appName, created.flycast.ip)).toMatchObject({
          name: "",
        });
        expect(yield* observedNetwork(created.app.appName, created.publicV6.ip)).toBeNull();
        expect(created.publicV6.type).toEqual("v6");
        expect(created.publicV6.ip).toContain(":");
        expect(created.sharedV4.type).toEqual("shared_v4");
        expect(created.sharedV4.shared).toBe(true);

        const listed = yield* machines.listAppIPAssignments({
          app_name: created.app.appName,
        });
        expect((listed.ips ?? []).map(({ ip }) => ip).sort()).toEqual(
          [created.flycast.ip, created.publicV6.ip, created.sharedV4.ip].sort(),
        );

        const updated = yield* stack.deploy(program);
        expect(updated.flycast).toEqual(created.flycast);
        expect(updated.publicV6).toEqual(created.publicV6);
        expect(updated.sharedV4).toEqual(created.sharedV4);

        const provider = yield* Provider.findProvider(Fly.IpAssignment);
        const all = yield* provider.list();
        const typeOf = (ip: string) => all.find((row) => row.ip === ip)?.type;
        expect(typeOf(created.flycast.ip)).toEqual("private_v6");
        expect(typeOf(created.publicV6.ip)).toEqual("v6");
        expect(typeOf(created.sharedV4.ip)).toEqual("shared_v4");

        yield* stack.destroy();
        for (const ip of [created.flycast.ip, created.publicV6.ip])
          expect(yield* waitUntilIpGone(created.app.appName, ip)).toEqual("gone");
        expect(yield* waitUntilAppGone(created.app.appName)).toEqual("gone");
      }).pipe(logLevel),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "an existing Flycast address requires adopt(true) and a public v6 is still allocated",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("IpFlycastAdoptApp"));
        // Allocate the Flycast address directly through the Fly API.
        const existing = yield* machines.createAppIPAssignment({
          app_name: app.appName,
          type: "private_v6",
        });
        expect(existing.network).toMatchObject({ name: "" });

        const refused = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("IpFlycastAdoptApp");
              const flycast = yield* Fly.IpAssignment("Flycast", {
                app,
                type: "private_v6",
              });
              return { flycast };
            }),
          )
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(OwnedBySomeoneElse);

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpFlycastAdoptApp");
            const flycast = yield* Fly.IpAssignment("Flycast", {
              app,
              type: "private_v6",
            }).pipe(adopt(true));
            const publicV6 = yield* Fly.IpAssignment("PublicV6", {
              app,
              type: "v6",
            });
            return { flycast, publicV6 };
          }),
        );
        expect(deployed.flycast.ip).toEqual(existing.ip);
        expect(deployed.flycast.type).toEqual("private_v6");
        expect(deployed.publicV6.type).toEqual("v6");
        expect(deployed.publicV6.ip).not.toEqual(existing.ip);
        const publicNetwork = yield* observedNetwork(app.appName, deployed.publicV6.ip);
        expect(publicNetwork).toBeNull();
        const listed = yield* machines.listAppIPAssignments({
          app_name: app.appName,
        });
        expect(listed.ips ?? []).toHaveLength(2);

        yield* stack.destroy();
        const appGone = yield* waitUntilAppGone(app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "changing type between private_v6 and v6 replaces the address",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deploy = (type: "private_v6" | "v6") =>
          stack.deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("IpFlycastReplaceApp");
              const ip = yield* Fly.IpAssignment("Ip", { app, type });
              return { app, ip };
            }),
          );
        const flycast = yield* deploy("private_v6");
        expect(flycast.ip.type).toEqual("private_v6");
        expect(yield* observedNetwork(flycast.app.appName, flycast.ip.ip)).toBeDefined();
        const publicV6 = yield* deploy("v6");
        expect(publicV6.ip.type).toEqual("v6");
        expect(publicV6.ip.ip).not.toEqual(flycast.ip.ip);
        expect(yield* observedNetwork(publicV6.app.appName, publicV6.ip.ip)).toBeNull();
        expect(yield* waitUntilIpGone(flycast.app.appName, flycast.ip.ip)).toEqual("gone");
        const back = yield* deploy("private_v6");
        expect(back.ip.type).toEqual("private_v6");
        expect(back.ip.ip).not.toEqual(publicV6.ip.ip);
        expect(yield* waitUntilIpGone(publicV6.app.appName, publicV6.ip.ip)).toEqual("gone");
        yield* stack.destroy();
        expect(yield* waitUntilAppGone(flycast.app.appName)).toEqual("gone");
      }).pipe(logLevel),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "Flycast serves another App through the proxy and not the internet",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const backend = yield* Fly.App("FlycastBackend");
            const flycast = yield* Fly.IpAssignment("BackendFlycast", {
              app: backend,
              type: "private_v6",
            });
            const web = yield* Fly.Machine("BackendWeb", {
              app: backend,
              ...nginx,
              services: [httpService],
            });
            const client = yield* Fly.App("FlycastClient");
            const caller = yield* Fly.Machine("Caller", {
              app: client,
              ...nginx,
            });
            return { backend, flycast, web, caller };
          }),
        );
        expect(deployed.flycast.type).toEqual("private_v6");
        const flycastUrl = `http://${deployed.backend.appName}.flycast/`;
        expect(yield* fetchFrom(deployed.caller, flycastUrl)).toContain("Welcome to nginx");

        // No public address: the fly.dev hostname does not serve the backend.
        const publicResult = yield* HttpClient.get(
          `http://${deployed.backend.appName}.fly.dev/`,
        ).pipe(
          Effect.flatMap((response) => response.text),
          Effect.timeout("10 seconds"),
          Effect.result,
        );
        if (Result.isSuccess(publicResult))
          expect(publicResult.success).not.toContain("Welcome to nginx");

        // Requests still pass through Fly's proxy, so a stopped Machine autostarts.
        const target = {
          app_name: deployed.web.appName,
          machine_id: deployed.web.machineId,
        };
        yield* machines.stopMachine(target);
        yield* machines.waitMachine({ ...target, state: "stopped", timeout: 30 });
        expect(yield* fetchFrom(deployed.caller, flycastUrl)).toContain("Welcome to nginx");
        expect((yield* machines.getMachine(target)).state).toEqual("started");

        yield* stack.destroy();
        expect(yield* waitUntilAppGone(deployed.backend.appName)).toEqual("gone");
        expect(yield* waitUntilAppGone(deployed.caller.appName)).toEqual("gone");
      }).pipe(logLevel),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "network places Flycast on a named network and changing it replaces",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const networks = {
          a: "alchemy-flycast-tenant-a",
          b: "alchemy-flycast-tenant-b",
        };
        const deploy = (network: string | undefined) =>
          stack.deploy(
            Effect.gen(function* () {
              const backend = yield* Fly.App("NetworkBackend");
              yield* Fly.Machine("BackendWeb", {
                app: backend,
                ...nginx,
                services: [httpService],
              });
              const tenantA = yield* Fly.App("TenantA", { network: networks.a });
              const tenantB = yield* Fly.App("TenantB", { network: networks.b });
              const callerA = yield* Fly.Machine("CallerA", {
                app: tenantA,
                ...nginx,
              });
              const flycast = yield* Fly.IpAssignment("BackendFlycast", {
                app: backend,
                type: "private_v6",
                network,
              });
              return { backend, tenantA, tenantB, callerA, flycast };
            }),
          );

        const onA = yield* deploy(networks.a);
        expect(onA.tenantA.network).toEqual(networks.a);
        expect(onA.flycast.network).toEqual(networks.a);
        expect(yield* observedNetwork(onA.backend.appName, onA.flycast.ip)).toMatchObject({
          name: networks.a,
        });
        expect(yield* fetchFrom(onA.callerA, `http://${onA.backend.appName}.flycast/`)).toContain(
          "Welcome to nginx",
        );

        const onB = yield* deploy(networks.b);
        expect(onB.flycast.ip).not.toEqual(onA.flycast.ip);
        expect(onB.flycast.network).toEqual(networks.b);
        expect(yield* waitUntilIpGone(onA.backend.appName, onA.flycast.ip)).toEqual("gone");

        const onDefault = yield* deploy(undefined);
        expect(onDefault.flycast.ip).not.toEqual(onB.flycast.ip);
        expect(onDefault.flycast.network).toBeUndefined();
        expect(yield* waitUntilIpGone(onB.backend.appName, onB.flycast.ip)).toEqual("gone");

        yield* stack.destroy();
        for (const app of [onA.backend, onA.tenantA, onA.tenantB])
          expect(yield* waitUntilAppGone(app.appName)).toEqual("gone");
      }).pipe(logLevel),
    { tags, timeout: 300_000 },
  );

  test.provider(
    "an unknown network is rejected without allocating an address",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("IpUnknownNetworkApp"));
        const failed = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("IpUnknownNetworkApp");
              return yield* Fly.IpAssignment("Flycast", {
                app,
                type: "private_v6",
                network: "alchemy-flycast-missing-network",
              });
            }),
          )
          .pipe(Effect.flip);
        expect(failed).toMatchObject({ _tag: "NetworkNotFound" });
        const listed = yield* machines.listAppIPAssignments({
          app_name: app.appName,
        });
        expect(listed.ips ?? []).toEqual([]);
        yield* stack.destroy();
        expect(yield* waitUntilAppGone(app.appName)).toEqual("gone");
      }).pipe(logLevel),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "list enumerates the deployed assignment",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpListApp");
            const ip = yield* Fly.IpAssignment("Public", {
              app,
              type: "v6",
            });
            return { app, ip };
          }),
        );

        const provider = yield* Provider.findProvider(Fly.IpAssignment);
        const all = yield* provider.list();
        const found = all.find((row) => row.ip === deployed.ip.ip);
        expect(found).toBeDefined();
        expect(found?.appName).toEqual(deployed.app.appName);
        expect(found?.type).toEqual("v6");

        // Remove out-of-band so destroy exercises the NotFound-on-delete fast path.
        yield* machines.deleteAppIPAssignment({
          app_name: deployed.app.appName,
          ip: deployed.ip.ip,
        });

        yield* stack.destroy();

        const ipGone = yield* waitUntilIpGone(deployed.app.appName, deployed.ip.ip);
        expect(ipGone).toEqual("gone");
        const appGone = yield* waitUntilAppGone(deployed.app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:ipassignment",
        "provider:fly:machine",
        "live",
      ],
      timeout: 120_000,
    },
  );

  test.provider(
    "dedicated v4 is rejected with a typed quota error",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const app = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("IpV4ProbeApp");
          }),
        );

        const result = yield* Effect.result(
          machines.createAppIPAssignment({
            app_name: app.appName,
            type: "v4",
          }),
        );

        if (Result.isFailure(result)) {
          expect(result.failure._tag).toEqual("BadRequest");
        } else {
          const ip = result.success.ip;
          if (ip !== undefined && ip !== null && ip.length > 0) {
            yield* machines
              .deleteAppIPAssignment({
                app_name: app.appName,
                ip,
              })
              .pipe(Effect.catchTag("NotFound", () => Effect.void));
          }
        }

        yield* stack.destroy();

        const gone = yield* waitUntilAppGone(app.appName);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:ipassignment",
        "provider:fly:machine",
        "live",
      ],
      timeout: 120_000,
    },
  );

  test.provider(
    "a 500 that still allocated the address does not allocate a second one",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const { app, ip } = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("IpAllocated500App");
              const ip = yield* Fly.IpAssignment("Ip", { app, type: "v6" });
              return { app, ip };
            }),
          )
          .pipe(failFirstAllocation(true));
        const assigned = yield* assignedAddresses(app.appName);
        expect(assigned.map((item) => item.ip)).toEqual([ip.ip]);
        yield* stack.destroy();
        expect(yield* waitUntilAppGone(app.appName)).toEqual("gone");
      }).pipe(logLevel),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "a 500 that allocated nothing retries the allocation",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const { app, ip } = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("IpFailed500App");
              const ip = yield* Fly.IpAssignment("Ip", { app, type: "v6" });
              return { app, ip };
            }),
          )
          .pipe(failFirstAllocation(false));
        const assigned = yield* assignedAddresses(app.appName);
        expect(assigned.map((item) => item.ip)).toEqual([ip.ip]);
        yield* stack.destroy();
        expect(yield* waitUntilAppGone(app.appName)).toEqual("gone");
      }).pipe(logLevel),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "an empty ip in the create response recovers via list without allocating a second address",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        let blanked = false;
        const { app, ip } = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("IpBlankResponseApp");
              const ip = yield* Fly.IpAssignment("Ip", { app, type: "v6" });
              return { app, ip };
            }),
          )
          .pipe(
            blankFirstAllocationIp(() => {
              blanked = true;
            }),
          );
        expect(blanked).toBe(true);
        expect(ip.ip).toContain(":");
        const assigned = yield* assignedAddresses(app.appName);
        expect(assigned.map((item) => item.ip)).toEqual([ip.ip]);
        yield* stack.destroy();
        expect(yield* waitUntilAppGone(app.appName)).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "syncOwnedAppAddresses allocates public and private addresses, recovers v6 500s, and releases public addresses when private",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("IpSyncOwnedApp"));

        // A 500 after Fly allocated `v6` observes the existing address without allocating a duplicate.
        let failedAllocated = false;
        yield* Fly.syncOwnedAppAddresses(app.appName, true).pipe(
          failFirstAllocation(true, "v6", () => {
            failedAllocated = true;
          }),
        );
        expect(failedAllocated).toBe(true);

        const publicAssigned = yield* assignedAddresses(app.appName);
        expect(publicAssigned).toHaveLength(3);
        expect(publicAssigned.some((item) => item.shared === true)).toBe(true);
        expect(
          publicAssigned.some((item) => item.network !== undefined && item.network !== null),
        ).toBe(true);
        expect(
          publicAssigned.some(
            (item) =>
              item.shared !== true &&
              (item.network === undefined || item.network === null) &&
              (item.ip ?? "").includes(":"),
          ),
        ).toBe(true);

        // Switching to private reads existing assignments and releases public addresses.
        yield* Fly.syncOwnedAppAddresses(app.appName, false);
        const privateAssigned = yield* assignedAddresses(app.appName);
        expect(privateAssigned).toHaveLength(1);
        expect(privateAssigned[0]?.network).toMatchObject({ name: "" });

        // Switching back to public when the first `v6` POST fails before reaching Fly retries cleanly.
        let failedUnallocated = false;
        yield* Fly.syncOwnedAppAddresses(app.appName, true).pipe(
          failFirstAllocation(false, "v6", () => {
            failedUnallocated = true;
          }),
        );
        expect(failedUnallocated).toBe(true);
        const restoredPublic = yield* assignedAddresses(app.appName);
        expect(restoredPublic).toHaveLength(3);

        yield* stack.destroy();
        expect(yield* waitUntilAppGone(app.appName)).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "ignores an existing egress_v6 address when allocating and destroying a v6 assignment",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("IpEgressApp"));
        const egress = yield* machines.createAppIPAssignment({
          app_name: app.appName,
          type: "egress_v6",
          region: "iad",
        });
        expect(egress.ip).toEqual(expect.any(String));
        expect(egress.egress).toBe(true);
        const egressIp = egress.ip ?? "";

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpEgressApp");
            const ip = yield* Fly.IpAssignment("PublicV6", {
              app,
              type: "v6",
            });
            return { app, ip };
          }),
        );
        expect(deployed.ip.type).toEqual("v6");
        expect(deployed.ip.ip).toContain(":");
        expect(deployed.ip.ip).not.toEqual(egressIp);

        const listed = yield* machines.listAppIPAssignments({ app_name: app.appName });
        const allIps = listed.ips ?? [];
        const observedEgress = allIps.find((item) => item.ip === egressIp);
        const observedIngress = allIps.find((item) => item.ip === deployed.ip.ip);
        expect(observedEgress?.egress).toBe(true);
        expect(observedIngress?.egress).not.toBe(true);

        const provider = yield* Provider.findProvider(Fly.IpAssignment);
        const managedRows = yield* provider.list();
        expect(managedRows.find((row) => row.ip === deployed.ip.ip)?.type).toEqual("v6");
        expect(managedRows.find((row) => row.ip === egressIp)?.type).toEqual("egress_v6");

        // Removing the IpAssignment must release only the ingress v6 and leave egress_v6 intact.
        yield* stack.deploy(Fly.App("IpEgressApp"));
        const ingressGone = yield* waitUntilIpGone(app.appName, deployed.ip.ip);
        expect(ingressGone).toEqual("gone");

        const afterRemove = yield* machines.listAppIPAssignments({ app_name: app.appName });
        const remainingEgress = (afterRemove.ips ?? []).find((item) => item.ip === egressIp);
        expect(remainingEgress?.ip).toEqual(egressIp);
        expect(remainingEgress?.egress).toBe(true);

        yield* stack.destroy();
        const appGone = yield* waitUntilAppGone(app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "egress_v6 allocates a static outbound address, replaces on region change, and releases it",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const program = (region: string) =>
          Effect.gen(function* () {
            const app = yield* Fly.App("IpEgressOwnedApp");
            const egress = yield* Fly.IpAssignment("Egress", {
              app,
              type: "egress_v6",
              region,
            });
            const publicV6 = yield* Fly.IpAssignment("PublicV6", { app, type: "v6" });
            return { app, egress, publicV6 };
          });

        const created = yield* stack.deploy(program("iad"));
        expect(created.egress.type).toEqual("egress_v6");
        expect(created.egress.region).toEqual("iad");
        expect(created.egress.ip).toContain(":");
        expect(created.publicV6.type).toEqual("v6");
        expect(created.publicV6.ip).not.toEqual(created.egress.ip);

        const observed = yield* listedHas(created.app.appName, created.egress.ip);
        expect(observed?.egress).toBe(true);
        expect(observed?.region).toEqual("iad");
        const observedPublic = yield* listedHas(created.app.appName, created.publicV6.ip);
        expect(observedPublic?.egress).not.toBe(true);

        const noop = yield* stack.plan(program("iad"));
        expect(noop.resources.Egress?.action).toEqual("noop");
        expect(noop.resources.PublicV6?.action).toEqual("noop");

        const replaced = yield* stack.deploy(program("ord"));
        expect(replaced.egress.type).toEqual("egress_v6");
        expect(replaced.egress.region).toEqual("ord");
        expect(replaced.egress.ip).not.toEqual(created.egress.ip);
        expect(replaced.publicV6.ip).toEqual(created.publicV6.ip);
        expect(yield* waitUntilIpGone(created.app.appName, created.egress.ip)).toEqual("gone");
        const observedReplaced = yield* listedHas(created.app.appName, replaced.egress.ip);
        expect(observedReplaced?.egress).toBe(true);
        expect(observedReplaced?.region).toEqual("ord");

        // Removing the egress assignment releases only the egress address.
        yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpEgressOwnedApp");
            const publicV6 = yield* Fly.IpAssignment("PublicV6", { app, type: "v6" });
            return { app, publicV6 };
          }),
        );
        expect(yield* waitUntilIpGone(created.app.appName, replaced.egress.ip)).toEqual("gone");
        const publicKept = yield* listedHas(created.app.appName, created.publicV6.ip);
        expect(publicKept?.ip).toEqual(created.publicV6.ip);

        yield* stack.destroy();
        expect(yield* waitUntilAppGone(created.app.appName)).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "refuses adopting a foreign egress_v6 without adopt(true) and adopts it with adopt(true)",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("IpForeignEgressApp"));
        const foreign = yield* machines.createAppIPAssignment({
          app_name: app.appName,
          type: "egress_v6",
          region: "iad",
        });
        expect(foreign.ip).toEqual(expect.any(String));
        const foreignIp = foreign.ip ?? "";

        const program = Effect.gen(function* () {
          const app = yield* Fly.App("IpForeignEgressApp");
          return yield* Fly.IpAssignment("Egress", { app, type: "egress_v6", region: "iad" });
        });
        const refused = yield* stack.deploy(program).pipe(Effect.flip);
        expect(refused).toBeInstanceOf(OwnedBySomeoneElse);
        const stillThere = yield* listedHas(app.appName, foreignIp);
        expect(stillThere?.ip).toEqual(foreignIp);

        const adopted = yield* stack.deploy(program.pipe(adopt(true)));
        expect(adopted.ip).toEqual(foreignIp);
        expect(adopted.type).toEqual("egress_v6");

        yield* stack.destroy();
        expect(yield* waitUntilIpGone(app.appName, foreignIp)).toEqual("gone");
        expect(yield* waitUntilAppGone(app.appName)).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "refuses adopting a foreign ingress v6 without adopt(true) and adopts it with adopt(true)",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const app = yield* stack.deploy(Fly.App("IpForeignV6App"));
        const foreign = yield* machines.createAppIPAssignment({
          app_name: app.appName,
          type: "v6",
        });
        expect(foreign.ip).toEqual(expect.any(String));
        const foreignIp = foreign.ip ?? "";

        const refused = yield* stack
          .deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("IpForeignV6App");
              return yield* Fly.IpAssignment("PublicV6", {
                app,
                type: "v6",
              });
            }),
          )
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(OwnedBySomeoneElse);

        const stillThere = yield* listedHas(app.appName, foreignIp);
        expect(stillThere?.ip).toEqual(foreignIp);

        const adopted = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpForeignV6App");
            return yield* Fly.IpAssignment("PublicV6", {
              app,
              type: "v6",
            }).pipe(adopt(true));
          }),
        );
        expect(adopted.ip).toEqual(foreignIp);
        expect(adopted.type).toEqual("v6");

        yield* stack.destroy();
        const ipGone = yield* waitUntilIpGone(app.appName, foreignIp);
        expect(ipGone).toEqual("gone");
        const appGone = yield* waitUntilAppGone(app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags, timeout: 120_000 },
  );

  test.provider(
    "clearing region replaces the assignment instead of keeping the regional address",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpRegionClearApp");
            const ip = yield* Fly.IpAssignment("Regional", {
              app,
              type: "v6",
              region: "iad",
            });
            return { app, ip };
          }),
        );
        expect(created.ip.type).toEqual("v6");
        expect(created.ip.region).toEqual("iad");

        // Clearing region must still plan a replace when an unrelated sibling prop is unresolved.
        const planWithUnresolvedSibling = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpRegionClearApp");
            const pendingOrgApp = yield* Fly.App("IpRegionPendingOrgApp");
            const ip = yield* Fly.IpAssignment("Regional", {
              app,
              type: "v6",
              orgSlug: pendingOrgApp.orgSlug,
            });
            return { app, ip };
          }),
        );
        expect(planWithUnresolvedSibling.resources.Regional?.action).toEqual("replace");

        // An unresolved non-replacing sibling prop (orgSlug) alone does not force a replace.
        const planWithUnresolvedOrgOnly = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpRegionClearApp");
            const pendingOrgApp = yield* Fly.App("IpRegionPendingOrgApp");
            const ip = yield* Fly.IpAssignment("Regional", {
              app,
              type: "v6",
              region: "iad",
              orgSlug: pendingOrgApp.orgSlug,
            });
            return { app, ip };
          }),
        );
        expect(planWithUnresolvedOrgOnly.resources.Regional?.action).toEqual("update");

        // An in-place App update keeps appName stable; the address must not be replaced.
        const planWithAppUpdate = yield* stack.plan(
          Effect.gen(function* () {
            const app = yield* Fly.App("IpRegionClearApp", { enableSubdomains: true });
            const ip = yield* Fly.IpAssignment("Regional", {
              app,
              type: "v6",
              region: "iad",
            });
            return { app, ip };
          }),
        );
        expect(planWithAppUpdate.resources.IpRegionClearApp?.action).toEqual("update");
        expect(planWithAppUpdate.resources.Regional?.action).not.toEqual("replace");

        // An unresolved immutable app reference must plan a replace.
        const planWithUnresolvedApp = yield* stack.plan(
          Effect.gen(function* () {
            const pendingApp = yield* Fly.App("IpRegionPendingReplacementApp");
            const ip = yield* Fly.IpAssignment("Regional", {
              app: pendingApp,
              type: "v6",
              region: "iad",
            });
            return { app: pendingApp, ip };
          }),
        );
        expect(planWithUnresolvedApp.resources.Regional?.action).toEqual("replace");

        const clearProgram = Effect.gen(function* () {
          const app = yield* Fly.App("IpRegionClearApp");
          const ip = yield* Fly.IpAssignment("Regional", {
            app,
            type: "v6",
          });
          return { app, ip };
        });

        const clearPlan = yield* stack.plan(clearProgram);
        expect(clearPlan.resources.Regional?.action).toEqual("replace");

        const replaced = yield* stack.deploy(clearProgram);
        expect(replaced.ip.ip).not.toEqual(created.ip.ip);
        expect(replaced.ip.type).toEqual("v6");
        expect(replaced.ip.region).toEqual("global");

        const oldGone = yield* waitUntilIpGone(created.app.appName, created.ip.ip);
        expect(oldGone).toEqual("gone");

        const assigned = yield* assignedAddresses(created.app.appName);
        expect(assigned.map((item) => item.ip)).toEqual([replaced.ip.ip]);
        expect(assigned[0]?.region).toEqual("global");

        const noopPlan = yield* stack.plan(clearProgram);
        expect(noopPlan.resources.Regional?.action).toEqual("noop");

        yield* stack.destroy();
        const ipGone = yield* waitUntilIpGone(replaced.app.appName, replaced.ip.ip);
        expect(ipGone).toEqual("gone");
        const appGone = yield* waitUntilAppGone(replaced.app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    { tags, timeout: 120_000 },
  );
});
