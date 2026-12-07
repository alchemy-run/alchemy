import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as apiKeys from "@distilled.cloud/daytona/v2/api_keys";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ExistingKeyHost from "./fixtures/bindings/existingKeyHost.ts";
import BindingsHost from "./fixtures/bindings/host.ts";
import { RedeployHostV1, RedeployHostV2 } from "./fixtures/bindings/redeployHost.ts";
import { fxName, fxSecretName, Target } from "./fixtures/bindings/resources.ts";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const getJson = (url: string) =>
  Effect.gen(function* () {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    return (yield* client.get(url).pipe(
      Effect.flatMap((r) => r.json),
      // A fresh preview URL can take a few seconds to start serving.
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }),
    )) as Record<string, unknown>;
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
      if (
        State.isResourceState(row) &&
        row.resourceType === "DaytonaV2.ProjectApiKey" &&
        row.attr
      ) {
        keys.push(row.attr as KeyRow);
      }
    }
    return keys.sort((a, b) => a.keyId.localeCompare(b.keyId));
  }).pipe(Effect.provide(stack.state));

/** Live (unrevoked) keys in `projectId` with one of `names`, read out of band. */
const liveKeys = (projectId: string, names: ReadonlyArray<string>) =>
  DaytonaV2.withControlPlaneAuth("DaytonaV2.Bindings.test")(
    apiKeys.listProjectApiKeys.items({ project_id: projectId }).pipe(
      Stream.filter((k) => names.includes(k.name) && !k.revoked_at),
      Stream.runCollect,
      Effect.map((all) => Array.from(all, (k) => k.id).sort((a, b) => a.localeCompare(b))),
    ),
  );

// Each binding mints a least-privilege ProjectApiKey at deploy, which needs a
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

      expect(yield* getJson(`${host.url}/secret`)).toEqual({
        stored: fxSecretName(stage),
        domains: ["example.com"],
        gone: true,
      });
      expect(yield* getJson(`${host.url}/sandbox`)).toEqual({
        name: fxName(stage, "probe"),
        stdout: "created",
      });
      expect(yield* getJson(`${host.url}/connect`)).toEqual({ stdout: "connected" });
      expect(yield* getJson(`${host.url}/image`)).toEqual({
        name: fxName(stage, "image"),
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
      expect(target.sandboxId).toBeTypeOf("string");

      yield* stack.destroy();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

// With an existing key nothing is minted, so an API key deploys it.
test.provider.skipIf(!process.env.DAYTONA_V2_API_KEY)(
  "CreateSandbox with an existing apiKey deploys and runs without a user session, and can return before the sandbox runs",
  (stack) =>
    Effect.gen(function* () {
      const stage = stack.stage;
      yield* stack.destroy();

      const host = yield* stack.deploy(ExistingKeyHost);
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
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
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
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
