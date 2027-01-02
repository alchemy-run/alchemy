import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as apiKeys from "@distilled.cloud/daytona/v2/api_keys";
import * as State from "alchemy/State";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ExistingKeyHost from "./fixtures/bindings/existingKeyHost.ts";
import BindingsHost from "./fixtures/bindings/host.ts";
import { RedeployHostV1, RedeployHostV2 } from "./fixtures/bindings/redeployHost.ts";
import { fxName, fxSecretName, Target } from "./fixtures/bindings/resources.ts";

const { test } = Test.make({ providers: Daytona.providers() });

/** Wait for a fresh preview URL to serve its index route; only this wait is retried. */
const waitServing = (url: string) =>
  Effect.gen(function* () {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    yield* client
      .get(url)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }));
  });

/**
 * GET a behavior route once. Routes create and delete deterministically named
 * objects, so they are never retried.
 */
const getJson = (url: string) =>
  Effect.gen(function* () {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    return (yield* client.get(url).pipe(Effect.flatMap((r) => r.json))) as Record<string, unknown>;
  });

/**
 * Run a host job: start it once (a 409 means a previous attempt's run is still
 * going, which is then polled instead of starting a second), then poll its result.
 */
const runJob = (base: string, name: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const at = (path: string) => new URL(path, base).toString();
    const start = yield* client.get(at(`/start/${name}`));
    if (start.status !== 202 && start.status !== 409) {
      return yield* Effect.die(
        new Error(`starting ${name} answered ${start.status}: ${yield* start.text}`),
      );
    }
    const job = (yield* HttpClient.filterStatusOk(client)
      .get(at(`/result/${name}`))
      .pipe(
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

interface KeyRow {
  readonly keyId: string;
  readonly projectId: string;
  readonly name: string;
}

/** The project keys the stack's bindings minted, from the stack's state. */
const stateKeys = (stack: {
  readonly name: string;
  readonly stage: string;
  readonly state: Layer.Layer<State.State>;
}) =>
  Effect.gen(function* () {
    const state = yield* yield* State.State;
    const at = { stack: stack.name, stage: stack.stage };
    const keys: KeyRow[] = [];
    for (const fqn of yield* state.list(at)) {
      const row = yield* state.get({ ...at, fqn });
      if (State.isResourceState(row) && row.resourceType === "Daytona.ApiKeys.ApiKey" && row.attr) {
        keys.push(row.attr as KeyRow);
      }
    }
    return keys.sort((a, b) => a.keyId.localeCompare(b.keyId));
  }).pipe(Effect.provide(stack.state));

const cpAuth = Daytona.withControlPlaneAuth("Daytona.Bindings.test");

/** Live (unrevoked) keys in `projectId` with one of `names`, read out of band. */
const liveKeys = (projectId: string, names: ReadonlyArray<string>) =>
  cpAuth(
    apiKeys.listProjectApiKeys.items({ project_id: projectId }).pipe(
      Stream.filter((k) => names.includes(k.name) && !k.revoked_at),
      Stream.runCollect,
      Effect.map((all) => Array.from(all, (k) => k.id).sort((a, b) => a.localeCompare(b))),
    ),
  );

// Each binding mints a least-privilege ApiKey at deploy, which needs a
// user session (a signed-in profile).
test.provider(
  "a deployed host uses CreateSecret, CreateSandbox, ConnectSandbox, CreateImage, CreateSnapshot, ReadUsage and ReadOrganization",
  (stack) =>
    Effect.gen(function* () {
      const stage = stack.stage;
      yield* stack.destroy();

      const { host, target } = yield* stack.deploy(
        Effect.gen(function* () {
          const target = yield* Target;
          const host = yield* BindingsHost;
          return { host, target };
        }),
      );
      expect(host.url).toBeTypeOf("string");
      yield* waitServing(host.url!);

      expect(yield* getJson(`${host.url}/secret`)).toEqual({
        stored: fxSecretName(stage),
        domains: ["example.com"],
        listed: true,
        gone: true,
      });
      expect(yield* getJson(`${host.url}/sandbox`)).toEqual({
        name: fxName(stage, "probe"),
        stdout: "created",
      });
      expect(yield* getJson(`${host.url}/connect`)).toEqual({ stdout: "connected" });
      expect(yield* runJob(host.url!, "image")).toEqual({
        name: fxName(stage, "image"),
        builds: ["succeeded"],
        listed: true,
        gone: true,
      });
      expect(yield* getJson(`${host.url}/snapshot`)).toEqual({
        name: fxName(stage, "snap"),
        source: true,
      });
      const usage = yield* getJson(`${host.url}/usage`);
      expect(usage.projectId).toBeTypeOf("string");
      expect(usage.hasLimits).toBe(true);
      expect((yield* getJson(`${host.url}/org`)).roles).toContain("admin");
      expect((yield* getJson(`${host.url}/audit`)).targets).toContain("sandbox");
      expect((yield* getJson(`${host.url}/v0`)).sandboxesImported).toBeTypeOf("number");
      expect(target.sandboxId).toBeTypeOf("string");

      yield* stack.destroy();
    }),
  { tags: ["provider:daytona", "live"], timeout: 240_000 },
);

// The project permissions CreateSandbox's own key would hold.
const existingKeyPermissions = [
  "read:sandboxes",
  "write:sandboxes",
  "delete:sandboxes",
  "read:secrets",
];

/** A project key minted out of band for the test, revoked when its scope closes. */
const mintExistingKey = (projectId: string, name: string) =>
  Effect.acquireRelease(
    cpAuth(
      apiKeys.createProjectApiKey({
        project_id: projectId,
        name,
        project_permissions: existingKeyPermissions,
        sync_to_v0: false,
      }),
    ),
    (key) =>
      cpAuth(apiKeys.revokeProjectApiKey({ project_id: projectId, key_id: key.id })).pipe(
        Effect.ignore,
      ),
  );

// With an existing key the binding mints nothing, so it needs no user session
// at deploy. The test mints the key out of band and hands it to the host's
// init as DAYTONA_API_KEY, which the host reads with Config.Redacted.
test.provider(
  "CreateSandbox with an existing apiKey mints no key and runs with the given one, and can return before the sandbox runs",
  (stack) =>
    Effect.gen(function* () {
      const stage = stack.stage;
      yield* stack.destroy();

      // The testing profile is a signed-in user, whose session names the project.
      const { projectId } = yield* yield* Daytona.AuthContext;
      if (projectId === undefined) return yield* Effect.die("the profile names no project");
      const keyName = fxName(stage, "existing-api-key");

      yield* Effect.scoped(
        Effect.gen(function* () {
          const key = yield* mintExistingKey(projectId, keyName);
          const token = Redacted.value(key.token);
          const host = yield* stack.deploy(ExistingKeyHost).pipe(
            Effect.provide(
              ConfigProvider.layerAdd(ConfigProvider.fromUnknown({ DAYTONA_API_KEY: token }), {
                asPrimary: true,
              }),
            ),
          );
          // The binding used the given key, so the deploy minted none.
          expect(yield* stateKeys(stack)).toEqual([]);
          expect(yield* liveKeys(projectId, [keyName])).toEqual([key.id]);
          yield* waitServing(host.url!);

          expect(yield* getJson(`${host.url}/sandbox`)).toEqual({
            name: fxName(stage, "existing-key"),
            stdout: "created",
          });
          // `wait: false` returns the accepted create before the sandbox runs,
          // still named, labeled and fetchable through the binding.
          expect(yield* getJson(`${host.url}/accept`)).toEqual({
            name: fxName(stage, "accepted"),
            status: "pending",
            listed: true,
            owned: true,
            handle: true,
          });

          yield* stack.destroy();
        }),
      );
      // Closing the scope revoked the key.
      expect(yield* liveKeys(projectId, [keyName])).toEqual([]);
    }),
  { tags: ["provider:daytona", "live"], timeout: 180_000 },
);

// Redeploying the host keeps each binding's key: same key ids, no second key
// under the same name, and the bindings still work with the bound tokens.
test.provider(
  "redeploying a binding host keeps its keys and its bindings working, and destroy revokes them",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deploy = (version: string) =>
        stack.deploy(
          Effect.gen(function* () {
            yield* Target;
            return yield* version === "v1" ? RedeployHostV1 : RedeployHostV2;
          }),
        );
      const exercise = (url: string, version: string) =>
        Effect.gen(function* () {
          yield* waitServing(url);
          expect(yield* getJson(`${url}/version`)).toEqual({ version });
          expect(yield* getJson(`${url}/connect`)).toEqual({ stdout: "connected" });
          expect(yield* getJson(`${url}/secret`)).toEqual({ stored: true });
        });

      const first = yield* deploy("v1");
      yield* exercise(first.url!, "v1");
      const minted = yield* stateKeys(stack);
      // ConnectSandbox(Target) and CreateSecret each mint one key.
      expect(minted).toHaveLength(2);
      const projectId = minted[0]!.projectId;
      const names = minted.map((k) => k.name);
      const ids = minted.map((k) => k.keyId);
      expect(yield* liveKeys(projectId, names)).toEqual(ids);

      const second = yield* deploy("v2");
      // The same host, with its program restarted on the new env.
      expect(second.sandboxId).toBe(first.sandboxId);
      expect(second.program?.envHash).not.toBe(first.program?.envHash);
      yield* exercise(second.url!, "v2");
      expect((yield* stateKeys(stack)).map((k) => k.keyId)).toEqual(ids);
      expect(yield* liveKeys(projectId, names)).toEqual(ids);

      yield* stack.destroy();
      expect(yield* liveKeys(projectId, names)).toEqual([]);
    }),
  { tags: ["provider:daytona", "live"], timeout: 120_000 },
);
