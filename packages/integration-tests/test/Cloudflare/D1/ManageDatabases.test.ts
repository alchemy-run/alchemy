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
import ManageDatabasesTokenWorker, {
  OperatorStore,
  operatorTokenSecretName,
} from "./fixtures/manage-databases-token-worker.ts";
import ManageDatabasesWorker from "./fixtures/manage-databases-worker.ts";

/**
 * Live tests for `D1.ManageDatabases` and the `WriteD1` / `ReadD1Metadata` bindings under it: databases made at runtime, scoped by
 * name, and seeded from another with `clone`.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:d1", "live"];

const Stack = Alchemy.Stack(
  "D1ManageDatabasesStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* ManageDatabasesWorker;
    const withToken = yield* ManageDatabasesTokenWorker;
    const seed = yield* Cloudflare.D1.Database("ManageDatabasesSeed", {
      migrations: pathe.resolve(import.meta.dirname, "fixtures/manage-databases-seed"),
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
 * The operator's side, deployed first and destroyed last: a D1 token kept
 * in the account's Secrets Store, standing in for one made by hand.
 * {@link ManageDatabasesTokenWorker} finds it with `Secret.lookup`.
 */
const OperatorStack = Alchemy.Stack(
  "D1ManageDatabasesStackOperator",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const token = yield* Cloudflare.ApiToken.AccountApiToken("OperatorDatabasesToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: ["D1 Write"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
      ],
    });
    yield* Cloudflare.SecretsStore.Secret("OperatorDatabasesTokenSecret", {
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
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "D1ManageDatabasesStack", stage };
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

describe.sequential("D1.ManageDatabases", () => {
  test(
    "create, get, list and delete a database in the binding's scope",
    Effect.gen(function* () {
      const { url } = yield* stack;
      yield* ok("DELETE", `${url}/databases/life`);
      const made = yield* ok("POST", `${url}/databases/life`);
      expect(made.name).toBe("life");
      expect(made.databaseName.endsWith("-life")).toBe(true);
      expect(made.id).toMatch(/^[0-9a-f-]{36}$/);
      expect((yield* ok("GET", `${url}/databases/life`)).id).toBe(made.id);
      expect((yield* ok("GET", `${url}/databases`)).map((d: { name: string }) => d.name)).toContain(
        "life",
      );
      yield* ok("DELETE", `${url}/databases/life`);
      expect(yield* ok("GET", `${url}/databases/life`)).toBeNull();
      yield* ok("DELETE", `${url}/databases/life`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "create of an existing database fails DatabaseAlreadyExists, and get finds it",
    Effect.gen(function* () {
      const { url } = yield* stack;
      yield* ok("DELETE", `${url}/databases/twice`);
      const first = yield* ok("POST", `${url}/databases/twice`);
      const again = yield* send("POST", `${url}/databases/twice`);
      expect(again.status).toBe(500);
      expect(again.body._tag).toBe("DatabaseAlreadyExists");
      expect((yield* ok("GET", `${url}/databases/twice`)).id).toBe(first.id);
      yield* ok("DELETE", `${url}/databases/twice`);
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "a database outside the binding's scope is never listed or deleted",
    () =>
      Effect.gen(function* () {
        const { url } = yield* stack;
        const { accountId } = yield* yield* CloudflareEnvironment;
        yield* ok("DELETE", `${url}/databases/scope`);
        const inScope = yield* ok("POST", `${url}/databases/scope`);
        const outside = `x${inScope.databaseName}`;
        const made = yield* d1
          .createDatabase({ accountId, name: outside })
          .pipe(Effect.catchTag("DatabaseAlreadyExists", () => Effect.succeed(undefined)));
        const listed = (yield* ok("GET", `${url}/databases`)).map(
          (d: { databaseName: string }) => d.databaseName,
        );
        expect(listed).toContain(inScope.databaseName);
        expect(listed).not.toContain(outside);
        yield* ok("DELETE", `${url}/databases/scope`);
        // `get` finds only the scope's own name, never one that merely contains it.
        expect(yield* ok("GET", `${url}/databases/scope`)).toBeNull();
        const survivor = (yield* d1.listDatabases({ accountId, name: outside })).result.find(
          (d) => d.name === outside,
        );
        expect(survivor?.name).toBe(outside);
        yield* d1.deleteDatabase({ accountId, databaseId: survivor?.uuid ?? made?.uuid ?? "" });
      }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "create with clone seeds the database with a copy of another's tables and rows",
    () =>
      Effect.gen(function* () {
        const { url, seedId } = yield* stack;
        const { accountId } = yield* yield* CloudflareEnvironment;
        yield* ok("DELETE", `${url}/databases/cloned`);
        const made = yield* ok("POST", `${url}/databases/cloned?clone=${seedId}`);
        const queryDb = yield* d1.queryDatabase;
        const rows = (yield* queryDb({
          accountId,
          databaseId: made.id,
          sql: "SELECT body FROM notes",
        })).result[0]?.results;
        expect(rows).toEqual([{ body: "seeded" }]);
        yield* ok("DELETE", `${url}/databases/cloned`);
      }),
    { tags, timeout: 300_000 },
  );

  test(
    "a create whose clone fails leaves no database behind",
    Effect.gen(function* () {
      const { url } = yield* stack;
      yield* ok("DELETE", `${url}/databases/badclone`);
      // A source that doesn't exist: the clone fails after the database is made.
      const failed = yield* send(
        "POST",
        `${url}/databases/badclone?clone=00000000-0000-4000-8000-000000000000`,
      );
      expect(failed.status).toBe(500);
      expect(failed.body._tag).toBe("DatabaseNotFound");
      // A retried step would otherwise meet DatabaseAlreadyExists and take an unseeded database.
      expect(yield* ok("GET", `${url}/databases/badclone`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "create with a database name Cloudflare refuses fails InvalidProperty",
    Effect.gen(function* () {
      const { url } = yield* stack;
      // D1 takes letters, digits, hyphens and underscores (and keeps their case) (measured).
      const refused = yield* send("POST", `${url}/databases/${"bad.name"}`);
      expect(refused.status).toBe(500);
      expect((refused.body as { _tag?: string })._tag).toBe("InvalidProperty");
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "a token from the Secrets Store manages databases",
    Effect.gen(function* () {
      const { tokenUrl } = yield* stack;
      yield* ok("DELETE", `${tokenUrl}/databases/token`);
      const made = yield* ok("POST", `${tokenUrl}/databases/token`);
      expect(made.name).toBe("token");
      expect((yield* ok("GET", `${tokenUrl}/databases/token`)).id).toBe(made.id);
      yield* ok("DELETE", `${tokenUrl}/databases/token`);
      expect(yield* ok("GET", `${tokenUrl}/databases/token`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "ReadD1Metadata lists and reads databases with a D1 Metadata Read token",
    () =>
      Effect.gen(function* () {
        const { tokenUrl } = yield* stack;
        yield* ok("DELETE", `${tokenUrl}/databases/meta`);
        const made = yield* ok("POST", `${tokenUrl}/databases/meta`);
        const listed = yield* ok(
          "GET",
          `${tokenUrl}/metadata?name=${encodeURIComponent(made.databaseName)}`,
        );
        expect(listed).toEqual([
          { id: made.id, name: made.databaseName, createdOn: made.createdOn },
        ]);
        expect((yield* ok("GET", `${tokenUrl}/metadata/${made.id}`)).name).toBe(made.databaseName);
        yield* ok("DELETE", `${tokenUrl}/databases/meta`);
        expect(yield* ok("GET", `${tokenUrl}/metadata/${made.id}`)).toBeNull();
      }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        // `WriteD1` (under ManageDatabases) and `ReadD1Metadata` each grant one group; the
        // Worker whose `WriteD1` reads its token from the Secrets Store gets a token only
        // for its `ReadD1Metadata`.
        expect(yield* mintedTokens(stage)).toEqual({
          ManageDatabasesWorkerToken: ["D1 Write"],
          ManageDatabasesTokenWorkerToken: ["D1 Metadata Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
