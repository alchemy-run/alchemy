import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as d1 from "@distilled.cloud/cloudflare/d1";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";
import D1AccountTokenWorker, {
  OperatorStore,
  operatorTokenSecretName,
} from "./fixtures/account-token-worker.ts";
import D1AccountWorker from "./fixtures/account-worker.ts";

/**
 * Live tests for the account-level D1 bindings, `WriteD1` and
 * `ReadD1Metadata`: databases made, cloned, read and deleted at runtime, each
 * binding on a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:d1", "live"];

const Stack = Alchemy.Stack(
  "D1AccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* D1AccountWorker;
    const withToken = yield* D1AccountTokenWorker;
    const seed = yield* Cloudflare.D1.Database("D1AccountSeed", {
      migrations: pathe.resolve(import.meta.dirname, "fixtures/account-seed"),
    });
    return {
      url: worker.url.as<string>(),
      tokenUrl: withToken.url.as<string>(),
      stage: yield* Alchemy.Stage,
      seedId: seed.databaseId.as<string>(),
    };
  }),
);

/**
 * The operator's side, deployed first and destroyed last: a `D1 Write` token
 * kept in the account's Secrets Store, standing in for one made by hand.
 * {@link D1AccountTokenWorker} finds it with `Secret.lookup`.
 */
const OperatorStack = Alchemy.Stack(
  "D1AccountBindingsOperatorStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const token = yield* Cloudflare.ApiToken.AccountApiToken("OperatorD1WriteToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: ["D1 Write"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
      ],
    });
    yield* Cloudflare.SecretsStore.Secret("OperatorD1WriteTokenSecret", {
      store: yield* OperatorStore,
      name: yield* operatorTokenSecretName,
      value: token.value,
    });
    return {};
  }),
);

const stack = beforeAll(deploy(OperatorStack).pipe(Effect.andThen(deploy(Stack))), {
  timeout: 300_000,
});
afterAll.skipIf(!!process.env.NO_DESTROY)(
  destroy(Stack).pipe(Effect.andThen(destroy(OperatorStack))),
  { timeout: 300_000 },
);

/**
 * A database name unique to this test case and the stage running it, and the
 * same on every run: a short hash of the stage keeps it within D1's limits.
 */
const databaseName = (stage: string, name: string) =>
  Effect.sync(
    () => `d1acct-${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}-${name}`,
  );

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "D1AccountBindingsStack", stage };
    const state = yield* yield* State;
    const rows = yield* Effect.forEach(yield* state.list(where), (fqn) =>
      state.get({ ...where, fqn }),
    );
    const tokens = rows.filter(
      (row): row is ResourceState =>
        isResourceState(row) && row.resourceType === "Cloudflare.ApiToken.AccountApiToken",
    );
    const minted: Record<string, string[]> = {};
    for (const row of tokens) {
      const { accountId, tokenId } = row.attr as { accountId: string; tokenId: string };
      const live = yield* accounts.getToken({ accountId, tokenId });
      minted[row.logicalId] = (live.policies ?? [])
        .flatMap((policy) => policy.permissionGroups.map((group) => group.name ?? group.id))
        .sort();
    }
    return minted;
  }).pipe(Effect.provide(Cloudflare.state()));

// What each wait below retries was measured.
/** Cloudflare's HTML 404 page: a workers.dev URL that doesn't serve yet. */
const isNotServing = (res: { status: number; body: unknown }) =>
  res.status === 404 &&
  typeof res.body === "string" &&
  res.body.trimStart().startsWith("<!DOCTYPE");

/** Cloudflare's 404 page from a workers.dev URL not yet served everywhere. */
class NotServing extends Data.TaggedError("NotServing")<{ url: string }> {}

/**
 * A call's status and body, within 10 s (twice the longest answer measured, so
 * a request that never answers fails). For a while after a deploy any request
 * can meet Cloudflare's 404 page (over 20 s measured on a re-created URL), so
 * that page alone is retried, for up to 90 s, as upstream's
 * test/Cloudflare/Utils/Http.ts allows for it.
 */
const send = (method: "GET" | "POST" | "DELETE", url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const res = yield* client.execute(HttpClientRequest.make(method)(url));
    const text = yield* res.text;
    const body = yield* Effect.try(() => JSON.parse(text) as any).pipe(
      Effect.orElseSucceed(() => text),
    );
    return { status: res.status, body };
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.flatMap((res) =>
      isNotServing(res) ? Effect.fail(new NotServing({ url })) : Effect.succeed(res),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotServing",
      schedule: Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(30)]),
    }),
  );

/** An answer the call didn't expect. Nothing retries it but the waits below, each for what it met. */
class Unexpected extends Data.TaggedError("Unexpected")<{ status: number; body: unknown }> {
  override get message() {
    return `${this.status} ${JSON.stringify(this.body)?.slice(0, 400)}`;
  }
}

/** The body of a call that answered 200; any other answer fails, unretried. */
const ok = (method: "GET" | "POST" | "DELETE", url: string) =>
  send(method, url).pipe(
    Effect.flatMap((res) =>
      res.status === 200 ? Effect.succeed(res.body) : Effect.fail(new Unexpected(res)),
    ),
  );

/**
 * Delete, through the Worker, any database left under `name` by an
 * interrupted run, so each case starts from none.
 */
const deleteNamed = (url: string, name: string) =>
  Effect.gen(function* () {
    const found: { id: string; name: string }[] = yield* ok(
      "GET",
      `${url}/databases?name=${encodeURIComponent(name)}`,
    );
    for (const db of found.filter((db) => db.name === name)) {
      yield* ok("DELETE", `${url}/databases/${db.id}`);
    }
  });

describe.sequential("D1 account bindings", () => {
  test(
    "WriteD1 creates, gets, lists and deletes a database",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* databaseName(stage, "life");
      yield* deleteNamed(url, name);
      const made = yield* ok("POST", `${url}/databases/${name}`);
      expect(made.name).toBe(name);
      expect(made.id).toMatch(/^[0-9a-f-]{36}$/);
      expect((yield* ok("GET", `${url}/databases/${made.id}`)).name).toBe(name);
      expect(
        (yield* ok("GET", `${url}/databases?name=${name}`)).map((d: { id: string }) => d.id),
      ).toEqual([made.id]);
      yield* ok("DELETE", `${url}/databases/${made.id}`);
      expect(yield* ok("GET", `${url}/databases/${made.id}`)).toBeNull();
      // Deleting a missing database succeeds.
      yield* ok("DELETE", `${url}/databases/${made.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteD1 createDatabase of a taken name fails DatabaseAlreadyExists",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* databaseName(stage, "twice");
      yield* deleteNamed(url, name);
      const first = yield* ok("POST", `${url}/databases/${name}`);
      const again = yield* send("POST", `${url}/databases/${name}`);
      expect(again.status).toBe(500);
      expect(again.body._tag).toBe("DatabaseAlreadyExists");
      yield* ok("DELETE", `${url}/databases/${first.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "WriteD1 cloneDatabase copies another database's tables and rows",
    () =>
      Effect.gen(function* () {
        const { url, stage, seedId } = yield* stack;
        const { accountId } = yield* yield* CloudflareEnvironment;
        const name = yield* databaseName(stage, "cloned");
        yield* deleteNamed(url, name);
        const made = yield* ok("POST", `${url}/databases/${name}`);
        yield* ok("POST", `${url}/databases/${made.id}/clone?from=${seedId}`);
        const queryDb = yield* d1.queryD1;
        const rows = (yield* queryDb({
          accountId,
          databaseId: made.id,
          sql: "SELECT body FROM notes",
        })).result[0]?.results;
        expect(rows).toEqual([{ body: "seeded" }]);
        const parents = (yield* queryDb({
          accountId,
          databaseId: made.id,
          sql: "SELECT id FROM b_parent ORDER BY id",
        })).result[0]?.results;
        expect(parents).toEqual([{ id: "p1" }]);
        const children = (yield* queryDb({
          accountId,
          databaseId: made.id,
          sql: "SELECT id, parent_id FROM a_child ORDER BY id",
        })).result[0]?.results;
        expect(children).toEqual([{ id: "c1", parent_id: "p1" }]);
        yield* ok("DELETE", `${url}/databases/${made.id}`);
      }),
    { tags, timeout: 300_000 },
  );

  test(
    "WriteD1 cloneDatabase from a missing source fails DatabaseNotFound",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* databaseName(stage, "badclone");
      yield* deleteNamed(url, name);
      const made = yield* ok("POST", `${url}/databases/${name}`);
      const failed = yield* send(
        "POST",
        `${url}/databases/${made.id}/clone?from=00000000-0000-4000-8000-000000000000`,
      );
      expect(failed.status).toBe(500);
      expect(failed.body._tag).toBe("DatabaseNotFound");
      yield* ok("DELETE", `${url}/databases/${made.id}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteD1 createDatabase with a name Cloudflare refuses fails InvalidProperty",
    Effect.gen(function* () {
      const { url } = yield* stack;
      // D1 takes letters, digits, hyphens and underscores (measured).
      const refused = yield* send("POST", `${url}/databases/${"bad.name"}`);
      expect(refused.status).toBe(500);
      expect((refused.body as { _tag?: string })._tag).toBe("InvalidProperty");
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteD1 with a token from the Secrets Store creates and deletes a database",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const name = yield* databaseName(stage, "token");
      yield* deleteNamed(tokenUrl, name);
      const made = yield* ok("POST", `${tokenUrl}/databases/${name}`);
      expect((yield* ok("GET", `${tokenUrl}/databases/${made.id}`)).name).toBe(name);
      yield* ok("DELETE", `${tokenUrl}/databases/${made.id}`);
      expect(yield* ok("GET", `${tokenUrl}/databases/${made.id}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadD1Metadata lists and reads databases",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const name = yield* databaseName(stage, "meta");
      yield* deleteNamed(tokenUrl, name);
      const made = yield* ok("POST", `${tokenUrl}/databases/${name}`);
      expect(yield* ok("GET", `${tokenUrl}/metadata?name=${name}`)).toEqual([made]);
      expect(yield* ok("GET", `${tokenUrl}/metadata/${made.id}`)).toEqual(made);
      yield* ok("DELETE", `${tokenUrl}/databases/${made.id}`);
      expect(yield* ok("GET", `${tokenUrl}/metadata/${made.id}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        // The token Worker's WriteD1 reads its token from the Secrets Store,
        // so its minted token is for ReadD1Metadata alone.
        expect(yield* mintedTokens(stage)).toEqual({
          D1AccountWorkerToken: ["D1 Write"],
          D1AccountTokenWorkerToken: ["D1 Metadata Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
