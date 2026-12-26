import * as Fly from "@alchemy.run/fly";
import { expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Fly as FlyGraphQL } from "@distilled.cloud/fly-io/GraphQL";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { testName } from "../names.ts";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import { expectGeneratedAppName, longAppName } from "./names.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const appExists = (appName: string) =>
  Query.fn(() => FlyGraphQL.app({ name: appName }).pipe(Query.map((app) => app.id)))().pipe(
    Effect.catchTag("FlyNotFound", () => Effect.undefined),
    Effect.map((id) => Boolean(id)),
  );

const waitUntilAppGone = (appName: string) =>
  appExists(appName).pipe(
    Effect.map((exists) => (exists ? ("found" as const) : ("gone" as const))),
    Effect.repeat({
      schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const countFetchRequests = <A, E, R>(
  matches: (method: string, pathname: string) => boolean,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    let count = 0;
    const spy = (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (matches(method, new URL(url).pathname)) {
        count += 1;
      }
      return globalThis.fetch(input, init);
    };
    const value = yield* effect.pipe(
      Effect.provideService(
        FetchHttpClient.Fetch,
        Object.assign(spy, { preconnect: globalThis.fetch.preconnect }),
      ),
    );
    return { value, count };
  });

// Every case deploys its own stack, so they run concurrently; the flyApi limit
// caps the load on Fly.
describe.concurrent("App", () => {
  test.provider(
    "create, update, and delete an app",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("Site", {
              enableSubdomains: true,
            });
          }),
        );
        yield* expectFound(Fly.App.lookup({ name: created.appName }), created);

        expect(created.appId).toEqual(expect.any(String));
        expect(created.appName).toEqual(expect.any(String));
        expectGeneratedAppName(stack, "Site", created.appName);
        expect(created.url).toEqual(`https://${created.appName}.fly.dev`);
        expect(created.orgSlug).toEqual(expect.any(String));

        const fetched = yield* machines.getApp({
          app_name: created.appName,
        });
        expect(fetched.name).toEqual(created.appName);
        expect(fetched.id).toEqual(created.appId);

        const updated = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("Site", {
              enableSubdomains: false,
            });
          }),
        );

        expect(updated.appId).toEqual(created.appId);
        expect(updated.appName).toEqual(created.appName);
        expect(updated.url).toEqual(created.url);

        yield* stack.destroy();

        const gone = yield* waitUntilAppGone(created.appName);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "replace when name changes",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("ReplaceSite");
          }),
        );

        const nextName = created.appName.slice(0, -1) + (created.appName.endsWith("z") ? "y" : "z");

        const replaced = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("ReplaceSite", {
              name: nextName,
            });
          }),
        );

        expect(replaced.appName).toEqual(nextName);
        expect(replaced.appName).not.toEqual(created.appName);
        expect(replaced.url).toEqual(`https://${nextName}.fly.dev`);

        const fetched = yield* machines.getApp({
          app_name: replaced.appName,
        });
        expect(fetched.name).toEqual(replaced.appName);

        const oldGone = yield* waitUntilAppGone(created.appName);
        expect(oldGone).toEqual("gone");

        yield* stack.destroy();

        const gone = yield* waitUntilAppGone(replaced.appName);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "keep an explicit name longer than 30 characters",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const name = longAppName(stack.stage, "fly-long-name");

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("LongNameSite", { name });
          }),
        );

        expect(created.appName).toEqual(name);
        expect(created.url).toEqual(`https://${name}.fly.dev`);
        const fetched = yield* machines.getApp({ app_name: name });
        expect(fetched.name).toEqual(name);

        const redeployed = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("LongNameSite", { name });
          }),
        );
        expect(redeployed.appId).toEqual(created.appId);

        yield* stack.destroy();

        const gone = yield* waitUntilAppGone(name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "an explicit org and network redeploy in place",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const network = `alchemy-app-${stack.stage}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
        // Fly reports the "personal" org under its real slug.
        const app = Fly.App("NetworkSite", { orgSlug: "personal", network });

        const created = yield* stack.deploy(app);
        expect(created.orgSlug).not.toEqual("personal");
        expect(created.network).toEqual(network);

        // An unchanged redeploy plans no replacement.
        const plan = yield* stack.plan(app);
        expect(plan.resources.NetworkSite?.action).toEqual("noop");

        const redeployed = yield* stack.deploy(app);
        expect(redeployed.appId).toEqual(created.appId);

        // Switching between "personal" and the slug it resolves to keeps the App.
        const bySlug = Fly.App("NetworkSite", { orgSlug: created.orgSlug, network });
        const toSlug = yield* stack.plan(bySlug);
        expect(toSlug.resources.NetworkSite?.action).not.toEqual("replace");
        const pinned = yield* stack.deploy(bySlug);
        expect(pinned.appId).toEqual(created.appId);
        const toPersonal = yield* stack.plan(app);
        expect(toPersonal.resources.NetworkSite?.action).not.toEqual("replace");

        yield* stack.destroy();

        const gone = yield* waitUntilAppGone(created.appName);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "destroy deletes an app with a running machine alchemy doesn't track",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("ForeignMachineSite");
          }),
        );

        // A Machine started outside the stack, as `fly deploy` would.
        const foreign = yield* machines.createMachine({
          app_name: deployed.appName,
          name: "foreign-running",
          region: "iad",
          config: {
            image: "nginx:alpine",
            guest: { cpu_kind: "shared", cpus: 1, memory_mb: 256 },
          },
        });
        yield* machines.waitMachine({
          app_name: deployed.appName,
          machine_id: foreign.id!,
          state: "started",
          timeout: 60,
        });

        yield* stack.destroy();

        const gone = yield* waitUntilAppGone(deployed.appName);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "list enumerates the deployed app",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.App("ListSite");
          }),
        );

        const provider = yield* Provider.findProvider(Fly.App);
        const all = yield* provider.list();
        const found = all.find((app) => app.appName === deployed.appName);
        expect(found).toBeDefined();
        expect(found?.appId).toEqual(deployed.appId);
        expect(found?.url).toEqual(deployed.url);

        // `resolveOrgSlug` reuses a provided `FlyEnvironment` instead of
        // re-hitting `/v1/tokens/current` on every call.
        const {
          value: [slug1, slug2],
          count: tokenCurrentRequests,
        } = yield* countFetchRequests(
          (_method, pathname) => pathname === "/v1/tokens/current",
          Effect.all([Fly.resolveOrgSlug(), Fly.resolveOrgSlug()]).pipe(
            Effect.provide(Fly.fromCredentials()),
          ),
        );
        expect(slug1).toEqual(deployed.orgSlug);
        expect(slug2).toEqual(slug1);
        expect(tokenCurrentRequests).toEqual(1);

        yield* stack.destroy();

        const gone = yield* waitUntilAppGone(deployed.appName);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "pinning orgSlug to the observed slug keeps the App in place, and replacing an explicit-name App succeeds",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const name = testName("fly-app-orgpin");
        const created = yield* stack.deploy(Fly.App("OrgPinSite", { name }));
        expect(created.appName).toEqual(name);
        expect(created.orgSlug).toEqual(expect.any(String));

        // Pinning orgSlug to the observed slug after omitting it must not plan a replace.
        const pinPlan = yield* stack.plan(
          Fly.App("OrgPinSite", { name, orgSlug: created.orgSlug }),
        );
        expect(pinPlan.resources.OrgPinSite?.action).not.toEqual("replace");

        const pinned = yield* stack.deploy(
          Fly.App("OrgPinSite", { name, orgSlug: created.orgSlug }),
        );
        expect(pinned.appId).toEqual(created.appId);
        expect(pinned.appName).toEqual(name);

        // Replacing an explicit-name App in place (deleteFirst: true) recognizes the previous generation.
        const network = testName("fly-app-orgpin-net");
        const replacePlan = yield* stack.plan(
          Fly.App("OrgPinSite", { name, orgSlug: created.orgSlug, network }),
        );
        expect(replacePlan.resources.OrgPinSite?.action).toEqual("replace");

        const replaced = yield* stack.deploy(
          Fly.App("OrgPinSite", { name, orgSlug: created.orgSlug, network }),
        );
        expect(replaced.appName).toEqual(name);
        expect(replaced.appId).not.toEqual(pinned.appId);
        expect(replaced.internalNumericId).not.toEqual(pinned.internalNumericId);
        expect(replaced.network).toEqual(network);

        yield* stack.destroy();

        const gone = yield* waitUntilAppGone(name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:machine", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "fails fast on permanent 422 validation error",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        // Fly rejects app names containing reserved anti-phishing words like "verify" with 422.
        const name = testName("alchemy-verify-fast-fail-422");
        const isCreateApp = (method: string, pathname: string) =>
          method === "POST" && pathname === "/v1/apps";

        const invalid = yield* countFetchRequests(
          isCreateApp,
          stack
            .deploy(
              Effect.gen(function* () {
                return yield* Fly.App("InvalidName", { name });
              }),
            )
            .pipe(Effect.result),
        );
        expect(Result.isFailure(invalid.value)).toEqual(true);
        if (Result.isFailure(invalid.value)) {
          expect(invalid.value.failure).toMatchObject({ _tag: "UnprocessableEntity" });
        }
        expect(invalid.count).toEqual(1);
        expect(yield* appExists(name)).toEqual(false);

        // Permanent 422 validation errors and foreign AppNameTaken collisions
        // must also fail in a single request when a custom network is specified.
        const customNetInvalid = yield* countFetchRequests(
          isCreateApp,
          stack
            .deploy(
              Effect.gen(function* () {
                return yield* Fly.App("InvalidNameCustomNet", {
                  name,
                  network: testName("alc-net"),
                });
              }),
            )
            .pipe(Effect.result),
        );
        expect(Result.isFailure(customNetInvalid.value)).toEqual(true);
        if (Result.isFailure(customNetInvalid.value)) {
          expect(customNetInvalid.value.failure).toMatchObject({ _tag: "UnprocessableEntity" });
        }
        expect(customNetInvalid.count).toEqual(1);

        const takenCustomNet = yield* countFetchRequests(
          isCreateApp,
          stack
            .deploy(
              Effect.gen(function* () {
                return yield* Fly.App("TakenNameCustomNet", {
                  name: "fly",
                  network: testName("alc-net"),
                });
              }),
            )
            .pipe(Effect.result),
        );
        expect(Result.isFailure(takenCustomNet.value)).toEqual(true);
        if (Result.isFailure(takenCustomNet.value)) {
          expect(takenCustomNet.value.failure).toMatchObject({ _tag: "AppNameTaken" });
        }
        expect(takenCustomNet.count).toEqual(1);

        yield* stack.destroy();
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "live"],
      timeout: 30_000,
    },
  );

  test.provider(
    "explicit-name app is idempotent across redeploys and allows immediate recreate after destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const name = testName("fly-app-ensure-status");
        const first = yield* stack.deploy(Fly.App("LifecycleSite", { name }));
        expect(first.appName).toEqual(name);

        const redeployed = yield* stack.deploy(
          Fly.App("LifecycleSite", { name, enableSubdomains: false }),
        );
        expect(redeployed.appId).toEqual(first.appId);
        expect(redeployed.appName).toEqual(name);

        yield* stack.destroy();
        expect(yield* waitUntilAppGone(name)).toEqual("gone");

        const recreated = yield* stack.deploy(Fly.App("LifecycleSite", { name }));
        expect(recreated.appName).toEqual(name);
        expect(recreated.appId).not.toEqual(first.appId);
        expect(recreated.internalNumericId).not.toEqual(first.internalNumericId);
        expect(recreated.network).toEqual("default");
        expect(recreated.status).toEqual(first.status);
        expect(recreated.orgSlug).toEqual(first.orgSlug);

        yield* stack.destroy();
        expect(yield* waitUntilAppGone(name)).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    {
      tags: ["provider:fly", "provider:fly:app", "live"],
      timeout: 120_000,
    },
  );

  test.provider(
    "concurrent apps on a brand-new custom network deploy cleanly",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const network = testName("fly-app-conc-net");
        const { a, b } = yield* stack.deploy(
          Effect.gen(function* () {
            const [a, b] = yield* Effect.all(
              [Fly.App("NetAppA", { network }), Fly.App("NetAppB", { network })],
              { concurrency: "unbounded" },
            );
            return { a, b };
          }),
        );
        expect(a.network).toEqual(network);
        expect(b.network).toEqual(network);
        expect(a.appId).not.toEqual(b.appId);

        yield* stack.destroy();
        expect(yield* waitUntilAppGone(a.appName)).toEqual("gone");
        expect(yield* waitUntilAppGone(b.appName)).toEqual("gone");
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? stack.destroy().pipe(Effect.ignore) : Effect.void,
        ),
        logLevel,
      ),
    {
      tags: ["provider:fly", "provider:fly:app", "live"],
      timeout: 120_000,
    },
  );
});
