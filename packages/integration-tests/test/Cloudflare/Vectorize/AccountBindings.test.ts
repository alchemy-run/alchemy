import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as vectorize from "@distilled.cloud/cloudflare/vectorize";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import VectorizeAccountTokenWorker, {
  OperatorStore,
  operatorTokenSecretName,
} from "./fixtures/account-token-worker.ts";
import VectorizeAccountWorker from "./fixtures/account-worker.ts";

/**
 * Live tests for the account-level Vectorize bindings, `WriteVectorize` and
 * `ReadVectorize`: indexes made, read and deleted at runtime, each binding on
 * a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:vectorize", "live"];

const Stack = Alchemy.Stack(
  "VectorizeAccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* VectorizeAccountWorker;
    const withToken = yield* VectorizeAccountTokenWorker;
    return {
      url: worker.url.as<string>(),
      tokenUrl: withToken.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

/**
 * The operator's side, deployed first and destroyed last: a `Vectorize Write` token
 * kept in the account's Secrets Store, standing in for one made by hand.
 * {@link VectorizeAccountTokenWorker} finds it with `Secret.lookup`.
 */
const OperatorStack = Alchemy.Stack(
  "VectorizeAccountBindingsOperatorStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const token = yield* Cloudflare.ApiToken.AccountApiToken("OperatorVectorizeWriteToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: ["Vectorize Write"],
          resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
        },
      ],
    });
    yield* Cloudflare.SecretsStore.Secret("OperatorVectorizeWriteTokenSecret", {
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
 * An index name unique to this test case and the stage running it, and the
 * same on every run: a short hash of the stage keeps it within Vectorize's
 * limits (lowercase letters, digits and hyphens, at most 64 characters).
 */
const indexName = (stage: string, name: string) =>
  Effect.sync(
    () => `vzacct-${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}-${name}`,
  );

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "VectorizeAccountBindingsStack", stage };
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

/**
 * A create right after a delete of the same name answers IndexAlreadyExists
 * for a few seconds (measured ~6 s): retry that only.
 */
const afterDelete = <A, R>(create: Effect.Effect<A, NotServing | Unexpected | Error, R>) =>
  create.pipe(
    Effect.retry({
      while: (e) =>
        e instanceof Unexpected &&
        (e.body as { _tag?: string } | null)?._tag === "IndexAlreadyExists",
      schedule: Schedule.max([Schedule.spaced("2 seconds"), Schedule.recurs(8)]),
    }),
  );

describe.sequential("Vectorize account bindings", () => {
  test(
    "WriteVectorize creates, gets, lists and deletes an index",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* indexName(stage, "life");
      yield* ok("DELETE", `${url}/indexes/${name}`);
      const made = yield* afterDelete(ok("POST", `${url}/indexes/${name}?dimensions=64`));
      expect(made.name).toBe(name);
      expect(made.dimensions).toBe(64);
      expect(made.metric).toBe("cosine");
      expect((yield* ok("GET", `${url}/indexes/${name}`)).name).toBe(name);
      expect((yield* ok("GET", `${url}/indexes`)).map((i: { name: string }) => i.name)).toContain(
        name,
      );
      yield* ok("DELETE", `${url}/indexes/${name}`);
      expect(yield* ok("GET", `${url}/indexes/${name}`)).toBeNull();
      // Deleting a missing index succeeds.
      yield* ok("DELETE", `${url}/indexes/${name}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteVectorize createIndex from a preset takes the preset's dimensions and metric",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* indexName(stage, "preset");
      yield* ok("DELETE", `${url}/indexes/${name}`);
      const made = yield* afterDelete(
        ok("POST", `${url}/indexes/${name}?preset=@cf/baai/bge-small-en-v1.5`),
      );
      expect(made.dimensions).toBe(384);
      expect(made.metric).toBe("cosine");
      yield* ok("DELETE", `${url}/indexes/${name}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteVectorize createIndex of a taken name fails IndexAlreadyExists",
    Effect.gen(function* () {
      const { url, stage } = yield* stack;
      const name = yield* indexName(stage, "twice");
      yield* ok("DELETE", `${url}/indexes/${name}`);
      yield* afterDelete(ok("POST", `${url}/indexes/${name}`));
      const again = yield* send("POST", `${url}/indexes/${name}`);
      expect(again.status).toBe(500);
      expect(again.body._tag).toBe("IndexAlreadyExists");
      yield* ok("DELETE", `${url}/indexes/${name}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteVectorize createIndex with a name Cloudflare refuses fails IndexInvalidName",
    Effect.gen(function* () {
      const { url } = yield* stack;
      // Vectorize takes lowercase letters, digits and hyphens (measured).
      const refused = yield* send("POST", `${url}/indexes/${"Bad_Name"}`);
      expect(refused.status).toBe(500);
      expect((refused.body as { _tag?: string })._tag).toBe("IndexInvalidName");
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteVectorize with a token from the Secrets Store creates and deletes an index",
    Effect.gen(function* () {
      const { tokenUrl, stage } = yield* stack;
      const name = yield* indexName(stage, "token");
      yield* ok("DELETE", `${tokenUrl}/indexes/${name}`);
      const made = yield* afterDelete(ok("POST", `${tokenUrl}/indexes/${name}`));
      expect((yield* ok("GET", `${tokenUrl}/indexes/${name}`)).name).toBe(made.name);
      yield* ok("DELETE", `${tokenUrl}/indexes/${name}`);
      expect(yield* ok("GET", `${tokenUrl}/indexes/${name}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "ReadVectorize lists and reads indexes",
    () =>
      Effect.gen(function* () {
        const { tokenUrl, stage } = yield* stack;
        const { accountId } = yield* yield* CloudflareEnvironment;
        const name = yield* indexName(stage, "meta");
        yield* vectorize
          .createIndex({ accountId, name, config: { dimensions: 32, metric: "cosine" } })
          .pipe(Effect.catchTag("IndexAlreadyExists", () => Effect.void));
        expect(
          (yield* ok("GET", `${tokenUrl}/metadata`)).map((i: { name: string }) => i.name),
        ).toContain(name);
        expect((yield* ok("GET", `${tokenUrl}/metadata/${name}`)).name).toBe(name);
        yield* vectorize.deleteIndex({ accountId, indexName: name });
        expect(yield* ok("GET", `${tokenUrl}/metadata/${name}`)).toBeNull();
      }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        // The token Worker's WriteVectorize reads its token from the Secrets
        // Store, so its minted token is for ReadVectorize alone.
        expect(yield* mintedTokens(stage)).toEqual({
          VectorizeAccountWorkerToken: ["Vectorize Write"],
          VectorizeAccountTokenWorkerToken: ["Vectorize Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
