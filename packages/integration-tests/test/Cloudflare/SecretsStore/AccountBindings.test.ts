import * as crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as Alchemy from "alchemy";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import SecretsStoreReadWorker from "./fixtures/account-read-worker.ts";
import SecretsStoreWriteWorker from "./fixtures/account-write-worker.ts";

/**
 * Live tests for the account-level Secrets Store bindings, `WriteSecretsStore`
 * and `ReadSecretsStore`: secrets made, read, changed and deleted at runtime,
 * each binding on a token with exactly its one permission group.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:secrets-store", "live"];

const Stack = Alchemy.Stack(
  "SecretsStoreAccountBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    // The account's one Secrets Store: the resource adopts it, and destroying
    // it is a no-op.
    const store = yield* Cloudflare.SecretsStore.Store("SecretsStoreAccountStore");
    const write = yield* SecretsStoreWriteWorker;
    const read = yield* SecretsStoreReadWorker;
    return {
      storeId: store.storeId,
      writeUrl: write.url.as<string>(),
      readUrl: read.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

/** A secret name unique to this test case and the stage running it, and the same on every run. */
const secretName = (stage: string, name: string) =>
  Effect.sync(
    () => `SSACCT_${crypto.createHash("sha256").update(stage).digest("hex").slice(0, 12)}_${name}`,
  );

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "SecretsStoreAccountBindingsStack", stage };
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

/** Cloudflare's 404 page from a workers.dev URL not yet served everywhere. */
class NotServing extends Data.TaggedError("NotServing")<{ url: string }> {}

/**
 * A call's status and body, within 10 s. For a while after a deploy any
 * request can meet Cloudflare's HTML 404 page, so that page alone is retried,
 * for up to 90 s.
 */
const send = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string) =>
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
      res.status === 404 && typeof res.body === "string" && res.body.trimStart().startsWith("<")
        ? Effect.fail(new NotServing({ url }))
        : Effect.succeed(res),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotServing",
      schedule: Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(30)]),
    }),
  );

/** An answer the call didn't expect. */
class Unexpected extends Data.TaggedError("Unexpected")<{ status: number; body: unknown }> {
  override get message() {
    return `${this.status} ${JSON.stringify(this.body)?.slice(0, 400)}`;
  }
}

/** The body of a call that answered 200; any other answer fails, unretried. */
const ok = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string) =>
  send(method, url).pipe(
    Effect.flatMap((res) =>
      res.status === 200 ? Effect.succeed(res.body) : Effect.fail(new Unexpected(res)),
    ),
  );

/** Delete any secret left under `name` by an interrupted run, so each case starts from none. */
const deleteNamed = (url: string, storeId: string, name: string) =>
  Effect.gen(function* () {
    const found: { id: string; name: string }[] = yield* ok(
      "GET",
      `${url}/secrets?store=${storeId}&search=${name}`,
    );
    for (const secret of found.filter((secret) => secret.name === name)) {
      yield* ok("DELETE", `${url}/secrets/${secret.id}?store=${storeId}`);
    }
  });

describe.sequential("Secrets Store account bindings", () => {
  test(
    "WriteSecretsStore creates, reads, updates and deletes a secret",
    Effect.gen(function* () {
      const { writeUrl: url, storeId, stage } = yield* stack;
      const name = yield* secretName(stage, "LIFE");
      yield* deleteNamed(url, storeId, name);
      const made = yield* ok("POST", `${url}/secrets/${name}?store=${storeId}&value=v1`);
      expect(made.name).toBe(name);
      expect(made.storeId).toBe(storeId);
      expect((yield* ok("GET", `${url}/secrets/${made.id}?store=${storeId}`)).name).toBe(name);
      expect(
        (yield* ok("GET", `${url}/secrets?store=${storeId}&search=${name}`)).map(
          (secret: { id: string }) => secret.id,
        ),
      ).toEqual([made.id]);
      const updated = yield* ok(
        "PATCH",
        `${url}/secrets/${made.id}?store=${storeId}&comment=rotated`,
      );
      expect(updated.comment).toBe("rotated");
      yield* ok("DELETE", `${url}/secrets/${made.id}?store=${storeId}`);
      expect(yield* ok("GET", `${url}/secrets/${made.id}?store=${storeId}`)).toBeNull();
      // Deleting a missing secret succeeds.
      yield* ok("DELETE", `${url}/secrets/${made.id}?store=${storeId}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "WriteSecretsStore createSecret of a taken name fails SecretNameAlreadyExists",
    Effect.gen(function* () {
      const { writeUrl: url, storeId, stage } = yield* stack;
      const name = yield* secretName(stage, "TWICE");
      yield* deleteNamed(url, storeId, name);
      const first = yield* ok("POST", `${url}/secrets/${name}?store=${storeId}&value=v1`);
      const again = yield* send("POST", `${url}/secrets/${name}?store=${storeId}&value=v2`);
      expect(again.status).toBe(500);
      expect(again.body._tag).toBe("SecretNameAlreadyExists");
      yield* ok("DELETE", `${url}/secrets/${first.id}?store=${storeId}`);
    }),
    { tags, timeout: 180_000 },
  );

  test(
    "ReadSecretsStore lists stores and reads secrets' metadata",
    Effect.gen(function* () {
      const { writeUrl, readUrl, storeId, stage } = yield* stack;
      const name = yield* secretName(stage, "META");
      yield* deleteNamed(writeUrl, storeId, name);
      const made = yield* ok("POST", `${writeUrl}/secrets/${name}?store=${storeId}&value=v1`);
      expect(
        (yield* ok("GET", `${readUrl}/stores`)).map((store: { id: string }) => store.id),
      ).toContain(storeId);
      expect(
        (yield* ok("GET", `${readUrl}/secrets?store=${storeId}&search=${name}`)).map(
          (secret: { id: string }) => secret.id,
        ),
      ).toEqual([made.id]);
      expect((yield* ok("GET", `${readUrl}/secrets/${made.id}?store=${storeId}`)).name).toBe(name);
      // ReadSecretsStore has no write routes: its token can't change a secret.
      expect((yield* send("DELETE", `${readUrl}/secrets/${made.id}?store=${storeId}`)).status).toBe(
        404,
      );
      yield* ok("DELETE", `${writeUrl}/secrets/${made.id}?store=${storeId}`);
      expect(yield* ok("GET", `${readUrl}/secrets/${made.id}?store=${storeId}`)).toBeNull();
    }),
    { tags, timeout: 180_000 },
  );

  test.provider(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        expect(yield* mintedTokens(stage)).toEqual({
          SecretsStoreWriteWorkerToken: ["Secrets Store Write"],
          SecretsStoreReadWorkerToken: ["Secrets Store Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
