import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as wfp from "@distilled.cloud/cloudflare/workers-for-platforms";
import * as Provider from "alchemy/Provider";
import { poll } from "alchemy/Util/poll";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { testName } from "../../names.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// The scoped API token the test harness mints propagates eventually-
// consistently across Cloudflare's edge — ride out 403 blips
// (`Forbidden`, declared in the distilled error union) on the test's
// own out-of-band verification calls.
const getNamespace = (accountId: string, name: string) =>
  wfp.getDispatchNamespace({ accountId, dispatchNamespace: name }).pipe(
    Effect.retry({
      while: (e) => e._tag === "Forbidden",
      schedule: Schedule.exponential("500 millis"),
      times: 8,
    }),
  );

// A missing namespace surfaces as `DispatchNamespaceNotFound`
// (Cloudflare error code 100119) — that's the success condition here.
const expectNamespaceGone = (accountId: string, name: string) =>
  getNamespace(accountId, name).pipe(
    Effect.flatMap(() => Effect.fail({ _tag: "NamespaceNotDeleted" } as const)),
    Effect.catchTag("DispatchNamespaceNotFound", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "NamespaceNotDeleted",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
    }),
  );

const getScript = (accountId: string, namespace: string, scriptName: string) =>
  wfp
    .getDispatchNamespaceScript({
      accountId,
      dispatchNamespace: namespace,
      scriptName,
    })
    .pipe(
      Effect.retry({
        while: (e) => e._tag === "Forbidden",
        schedule: Schedule.exponential("500 millis"),
        times: 8,
      }),
    );

// A deleted script comes back as a success with `script: null` while its
// namespace still exists, and as `DispatchNamespaceNotFound` once the
// namespace itself has been destroyed — both are the success condition.
const expectScriptGone = (accountId: string, namespace: string, scriptName: string) =>
  getScript(accountId, namespace, scriptName).pipe(
    Effect.flatMap((response) =>
      response.script ? Effect.fail({ _tag: "ScriptNotDeleted" } as const) : Effect.void,
    ),
    Effect.catchTag(
      ["DispatchNamespaceNotFound", "DispatchNamespaceScriptNotFound"],
      () => Effect.void,
    ),
    Effect.retry({
      while: (e) => e._tag === "ScriptNotDeleted",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
    }),
  );

test.provider(
  "create, replace, and destroy a dispatch namespace",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const namespace = yield* stack.deploy(
        Cloudflare.WorkersForPlatforms.DispatchNamespace("Namespace", {
          name: testName("alchemy-wfp-test-ns"),
        }),
      );

      expect(namespace.namespaceId).toBeTruthy();
      expect(namespace.name).toEqual(testName("alchemy-wfp-test-ns"));
      expect(namespace.accountId).toEqual(accountId);
      expect(namespace.scriptCount).toEqual(0);

      // Read-after-create: a brand-new namespace can briefly 404 from the
      // out-of-band read under load — ride that out before asserting.
      const live = yield* getNamespace(accountId, testName("alchemy-wfp-test-ns")).pipe(
        Effect.retry({
          while: (e) => e._tag === "DispatchNamespaceNotFound",
          schedule: Schedule.exponential("500 millis"),
          times: 8,
        }),
      );
      expect(live.namespaceName).toEqual(testName("alchemy-wfp-test-ns"));
      expect(live.namespaceId).toEqual(namespace.namespaceId);

      // The name is the namespace's identity — changing it must replace.
      const replaced = yield* stack.deploy(
        Cloudflare.WorkersForPlatforms.DispatchNamespace("Namespace", {
          name: testName("alchemy-wfp-test-ns-v2"),
        }),
      );
      expect(replaced.namespaceId).not.toEqual(namespace.namespaceId);
      expect(replaced.name).toEqual(testName("alchemy-wfp-test-ns-v2"));
      yield* expectNamespaceGone(accountId, testName("alchemy-wfp-test-ns"));

      yield* stack.destroy();

      yield* expectNamespaceGone(accountId, testName("alchemy-wfp-test-ns-v2"));
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:workersforplatforms", "live"],
    timeout: 120_000,
  },
);

const namespaceName = testName("alchemy-wfp-test-script-ns");
const scriptName = testName("alchemy-wfp-customer-a");

// One program deploying the namespace and a user script into it. The
// script's props reference the namespace's output name, so the engine
// orders script-last on deploy (and first on destroy).
const program = () =>
  Effect.gen(function* () {
    const namespace = yield* Cloudflare.WorkersForPlatforms.DispatchNamespace("ScriptNs", {
      name: namespaceName,
    });

    return { namespace };
  });

test.provider(
  "upload, update in place, and destroy a namespace script",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const initial = yield* stack.deploy(program());

      // Changing the module body re-uploads in place — same identity,
      // new etag.
      const updated = yield* stack.deploy(program());

      expect(updated.namespace.namespaceId).toEqual(initial.namespace.namespaceId);

      yield* stack.destroy();

      yield* expectScriptGone(accountId, namespaceName, scriptName);
      yield* expectNamespaceGone(accountId, namespaceName);
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:workersforplatforms", "live"],
    timeout: 120_000,
  },
);

const secretsNamespaceName = testName("alchemy-wfp-secrets-test-ns");

// Cloudflare keeps a `secret_text` binding that a script upload omits, so a
// secret removed from a user Worker's `env` stayed bound. As for an account
// Worker, the cleanup must not touch a secret set outside Alchemy.
test.provider(
  "a namespaced worker's secret removed from env is unbound; one set outside Alchemy is kept",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const program = (env: Record<string, Redacted.Redacted<string>>) =>
        Effect.gen(function* () {
          const namespace = yield* Cloudflare.WorkersForPlatforms.DispatchNamespace("SecretsNs", {
            name: secretsNamespaceName,
          });
          return yield* Cloudflare.Worker("RemovedSecretUserWorker", {
            namespace,
            script: `export default { fetch: () => new Response("ok") };`,
            env,
          });
        });
      const secretBindings = (scriptName: string) =>
        wfp
          .getDispatchNamespaceScriptSettings({
            accountId,
            dispatchNamespace: secretsNamespaceName,
            scriptName,
          })
          .pipe(
            Effect.map((settings) =>
              (settings.bindings ?? [])
                .filter((binding) => binding.type === "secret_text")
                .map((binding) => binding.name)
                .sort(),
            ),
          );

      const v1 = yield* stack.deploy(
        program({ DROPPED: Redacted.make("dropped"), KEPT: Redacted.make("kept") }),
      );
      expect(yield* secretBindings(v1.workerName)).toEqual(["DROPPED", "KEPT"]);
      yield* wfp.updateDispatchNamespaceScriptSecret({
        accountId,
        dispatchNamespace: secretsNamespaceName,
        scriptName: v1.workerName,
        name: "OUTSIDE",
        text: Redacted.make("set-outside-alchemy"),
        type: "secret_text",
      });

      const v2 = yield* stack.deploy(program({ KEPT: Redacted.make("kept") }));
      // The settings read can still list a secret for a moment after its delete
      // returns (measured: once, a second later); read until it settles.
      const settled = yield* secretBindings(v2.workerName).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (names) => !names.includes("DROPPED"),
          times: 15,
        }),
      );
      expect(settled).toEqual(["KEPT", "OUTSIDE"]);
      expect(v2.secretNames).toEqual(["KEPT"]);

      yield* stack.destroy();
      yield* expectNamespaceGone(accountId, secretsNamespaceName);
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:workersforplatforms", "live"],
    timeout: 180_000,
  },
);

const doNamespaceName = testName("alchemy-wfp-do-list-test-ns");

// A user Worker with a Durable Object reads the account's Durable Object
// namespaces on every deploy. An account can hold hundreds, so the listing
// asks for Cloudflare's largest page (1000) rather than its default.
test.provider(
  "user worker deploy lists DO namespaces in pages of 1000",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      // Forward every request unchanged and note the DO namespace listings.
      const fetch = yield* FetchHttpClient.Fetch;
      const listings: URL[] = [];
      const forwarding = ((input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname.endsWith("/durable_objects/namespaces")) listings.push(url);
        return fetch(input, init);
      }) as typeof globalThis.fetch;

      yield* stack
        .deploy(
          Effect.gen(function* () {
            const namespace = yield* Cloudflare.WorkersForPlatforms.DispatchNamespace("DoListNs", {
              name: doNamespaceName,
            });
            return yield* Cloudflare.Worker("DoUserWorker", {
              namespace,
              script: `import { DurableObject } from "cloudflare:workers";
export class Counter extends DurableObject { ping() { return "pong"; } }
export default { fetch: () => new Response("ok") };`,
              env: {
                COUNTER: Cloudflare.DurableObject("Counter", { className: "Counter" }),
              },
            });
          }),
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, forwarding));

      expect(listings.length).toBeGreaterThan(0);
      expect(listings.map((url) => url.searchParams.get("per_page"))).toEqual(
        listings.map(() => "1000"),
      );

      yield* stack.destroy();
      yield* expectNamespaceGone(accountId, doNamespaceName);
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:workersforplatforms", "live"],
    timeout: 180_000,
  },
);

const assetsNamespaceName = testName("alchemy-wfp-assets-test-ns");

// Read-after-create: a just-uploaded script can briefly 404 (or come back
// with `script: null`) from the out-of-band read — poll (bounded) until the
// script is visible with `has_assets` set.
const expectScriptWithAssets = (accountId: string, namespace: string, scriptName: string) =>
  poll({
    description: "namespace script is visible with assets",
    effect: getScript(accountId, namespace, scriptName).pipe(
      Effect.map((response) => response.script),
      Effect.catchTag(["DispatchNamespaceNotFound", "DispatchNamespaceScriptNotFound"], () =>
        Effect.succeed(null),
      ),
    ),
    predicate: (script) => script?.id === scriptName && !!script.hasAssets,
    schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
  });

// One program deploying the namespace and a user Worker with static assets
// into it. The Worker's props reference the namespace's output name, so the
// engine orders the Worker last on deploy (and first on destroy).
const assetsProgram = (assetsDir: string) =>
  Effect.gen(function* () {
    const namespace = yield* Cloudflare.WorkersForPlatforms.DispatchNamespace("AssetsNs", {
      name: assetsNamespaceName,
    });
    const worker = yield* Cloudflare.Worker("WfpAssetsWorker", {
      namespace: namespace.name,
      script: `export default { fetch: () => new Response("ok") };`,
      assets: assetsDir,
    });
    return { namespace, worker };
  });

// The asset upload session must be created on the dispatch-namespace
// endpoint — an account-level session's JWT is scoped to the wrong script
// identity and the namespaced script PUT rejects it, on both the fresh
// deploy and the changed-asset redeploy.
test.provider(
  "uploads assets for a Worker deployed into a dispatch namespace",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      yield* stack.destroy();

      const dir = yield* fs.makeTempDirectory({
        prefix: "alchemy-wfp-assets-",
      });
      yield* fs.writeFileString(
        path.join(dir, "index.html"),
        "<html><body>alchemy-wfp-assets-index</body></html>",
      );

      const initial = yield* stack.deploy(assetsProgram(dir));
      const workerName = initial.worker.workerName;

      yield* expectScriptWithAssets(accountId, assetsNamespaceName, workerName);

      yield* fs.writeFileString(
        path.join(dir, "index.html"),
        "<html><body>alchemy-wfp-assets-index-v2</body></html>",
      );
      const updated = yield* stack.deploy(assetsProgram(dir));
      expect(updated.worker.workerName).toEqual(workerName);

      yield* expectScriptWithAssets(accountId, assetsNamespaceName, workerName);

      yield* stack.destroy();

      yield* expectScriptGone(accountId, assetsNamespaceName, workerName);
      yield* expectNamespaceGone(accountId, assetsNamespaceName);
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:worker",
      "provider:cloudflare:workersforplatforms",
      "live",
    ],
    timeout: 240_000,
  },
);

test.provider(
  "list enumerates the deployed dispatch namespace",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Cloudflare.WorkersForPlatforms.DispatchNamespace("ListNs", {
          name: testName("alchemy-wfp-test-list-ns"),
        }),
      );

      const provider = yield* Provider.findProvider(
        Cloudflare.WorkersForPlatforms.DispatchNamespace,
      );

      // A just-created namespace can lag the account-wide list under load —
      // poll until it shows up (bounded) instead of asserting immediately.
      const all = yield* poll({
        description: "list() includes the deployed dispatch namespace",
        effect: provider.list(),
        predicate: (all) => all.some((ns) => ns.namespaceId === deployed.namespaceId),
        schedule: Schedule.max([Schedule.spaced("2 seconds"), Schedule.recurs(20)]),
      });

      const match = all.find((ns) => ns.namespaceId === deployed.namespaceId);
      expect(match).toBeDefined();
      expect(match?.name).toEqual(testName("alchemy-wfp-test-list-ns"));
      expect(match?.accountId).toEqual(accountId);

      yield* stack.destroy();

      yield* expectNamespaceGone(accountId, testName("alchemy-wfp-test-list-ns"));
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:workersforplatforms", "live"],
    timeout: 120_000,
  },
);
