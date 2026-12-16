import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as apiKeys from "@distilled.cloud/daytona/v2/api_keys";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as secrets from "@distilled.cloud/daytona/v2/secrets";
import * as Alchemy from "alchemy";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import ExternalHostWorker, {
  sandboxName,
  secretName,
  WorkerId,
} from "./fixtures/external/worker.ts";

const providers = Layer.mergeAll(Daytona.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "DaytonaExternalHostStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* ExternalHostWorker;
    return { url: worker.url.as<string>() };
  }),
);

const stage = Test.resolveStage({});

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; error?: string };

// A fresh workers.dev URL takes a few seconds to serve the Worker: retry the
// index route until it answers, then call each behavior route once, so a
// create is never replayed.
const ready = Effect.gen(function* () {
  const { url } = yield* stack;
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
  yield* client.get(url).pipe(
    Effect.timeout("10 seconds"),
    Effect.flatMap((response) => response.text),
    Effect.flatMap((text) => (text === "ok" ? Effect.void : Effect.fail(text))),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 15 }),
  );
});

const call = (route: string) =>
  Effect.gen(function* () {
    yield* ready;
    const { url } = yield* stack;
    const response = yield* HttpClient.get(`${url}${route}`).pipe(Effect.timeout("90 seconds"));
    return (yield* response.json) as Body;
  });

const expectOk = (body: Body) => expect({ ok: body.ok, error: body.error }).toEqual({ ok: true });

/** A sandbox that is not deleted, read out of band. */
const findSandbox = (sandboxId: string) =>
  sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.map((s) =>
      s.status === "deleted" || s.status === "deleting" || s.status === "lost" ? undefined : s,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const findSecret = (name: string) =>
  secrets.getSecret({ name }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

interface KeyRow {
  readonly fqn: string;
  readonly keyId: string;
  readonly projectId: string;
}

/** The project keys the Worker's bindings minted, from the stack's state. */
const workerKeys = Effect.gen(function* () {
  const state = yield* yield* State.State;
  const at = { stack: "DaytonaExternalHostStack", stage };
  const keys: KeyRow[] = [];
  for (const fqn of yield* state.list(at)) {
    const row = yield* state.get({ ...at, fqn });
    if (
      State.isResourceState(row) &&
      row.resourceType === "Daytona.ApiKeys.ProjectApiKey" &&
      row.attr
    ) {
      // ProjectApiKey attributes carry `keyId` and `projectId`.
      const attr = row.attr as { keyId: string; projectId: string };
      keys.push({ fqn, keyId: attr.keyId, projectId: attr.projectId });
    }
  }
  return keys;
}).pipe(Effect.provide(Alchemy.localState()));

/** Ids of `keys` still live (unrevoked) in Daytona, read out of band. */
const liveKeyIds = (keys: ReadonlyArray<KeyRow>) =>
  keys.length === 0
    ? Effect.succeed([] as string[])
    : Daytona.withControlPlaneAuth("Daytona.ExternalHost.test")(
        apiKeys.listProjectApiKeys.items({ project_id: keys[0]!.projectId }).pipe(
          Stream.filter((k) => keys.some((key) => key.keyId === k.id) && !k.revoked_at),
          Stream.runCollect,
          Effect.map((all) => Array.from(all, (k) => k.id)),
        ),
      );

// Key revocation on destroy is covered by Bindings.test.ts's redeploy case.
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

describe(
  "Daytona bindings on a Cloudflare Worker",
  { tags: ["provider:daytona", "provider:cloudflare", "live"] },
  () => {
    // `test.provider` supplies the Daytona credentials for the out-of-band reads.
    test.provider(
      "each binding mints its own project key for the Worker",
      (_stack) =>
        Effect.gen(function* () {
          yield* stack;
          const keys = yield* workerKeys;
          const logicalIds = ["ReadUsage", "Sandboxes", "Secrets"].map(
            (purpose) => `${WorkerId}${purpose}ApiKey`,
          );
          expect(logicalIds.map((id) => keys.filter((k) => k.fqn.endsWith(id)).length)).toEqual([
            1, 1, 1,
          ]);
          expect(keys).toHaveLength(3);
          expect((yield* liveKeyIds(keys)).sort()).toEqual(keys.map((k) => k.keyId).sort());
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "CreateSandbox creates a sandbox, runs a command in it, and deletes it",
      (_stack) =>
        Effect.gen(function* () {
          const created = yield* call("/sandbox/create");
          expectOk(created);
          const sandboxId: string = created.result.sandboxId;
          yield* Effect.gen(function* () {
            expect(created.result.name).toBe(sandboxName(stage));
            expect(created.result.stdout).toBe("from-worker");

            const observed = yield* findSandbox(sandboxId);
            expect(observed?.name).toBe(sandboxName(stage));
            expect(observed?.labels?.["alchemy.id"]).toBe(WorkerId);

            const deleted = yield* call(`/sandbox/delete?id=${sandboxId}`);
            expectOk(deleted);
            expect(yield* findSandbox(sandboxId)).toBeUndefined();
          }).pipe(
            // A sandbox created at runtime isn't in the stack: delete it if an assertion fails.
            Effect.ensuring(sandboxes.deleteSandbox({ sandbox_id: sandboxId }).pipe(Effect.ignore)),
          );
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "CreateSecret sets and deletes a project secret",
      (_stack) =>
        Effect.gen(function* () {
          yield* Effect.gen(function* () {
            const set = yield* call("/secret/set");
            expectOk(set);
            expect(set.result.name).toBe(secretName(stage));
            const observed = yield* findSecret(secretName(stage));
            expect(observed?.allowed_domains).toEqual(["example.com"]);

            const deleted = yield* call("/secret/delete");
            expectOk(deleted);
            expect(yield* findSecret(secretName(stage))).toBeUndefined();
          }).pipe(
            // A secret set at runtime isn't in the stack: delete it if an assertion fails.
            Effect.ensuring(secrets.deleteSecret({ name: secretName(stage) }).pipe(Effect.ignore)),
          );
        }),
      { timeout: 120_000 },
    );

    test(
      "ReadUsage reads the project's org limits",
      Effect.gen(function* () {
        const body = yield* call("/usage");
        expectOk(body);
        expect(body.result.projectId).toBe(
          (yield* workerKeys).find((k) => k.fqn.endsWith(`${WorkerId}ReadUsageApiKey`))?.projectId,
        );
        expect(body.result.hasLimits).toBe(true);
      }),
      { timeout: 120_000 },
    );
  },
);
